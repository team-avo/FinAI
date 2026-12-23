import { tool } from "ai";
import { endOfMonth, startOfMonth } from "date-fns";
import { and, desc, eq, ilike, or } from "drizzle-orm";
import { z } from "zod";
import {
  calculateLineGST,
  isInterstateSale,
  normalizeExpenseGst,
  summariseInvoiceTax,
} from "@/lib/accounting/gst";
import { getAccountByCode, postExpense, postInvoice } from "@/lib/accounting/journal";
import {
  getExpenseBreakdown,
  getOutstandingReceivables,
} from "@/lib/accounting/reports/outstanding";
import { getPnLReport } from "@/lib/accounting/reports/pnl";
import { enqueueApproval } from "@/lib/approvals/enqueue";
import { db } from "@/lib/db/client";
import {
  contacts,
  expenses,
  invoiceLines,
  invoices,
  organizations,
  vendorCategories,
} from "@/lib/db/schema";
import { createId } from "@/lib/db/utils";
import {
  type PaidThrough,
  PurchaseRecordError,
  recordPurchaseInZoho,
  resolvePaidThrough,
} from "@/lib/expenses/zoho";
import { getApprovalLimit, needsApproval, rupees } from "@/lib/settings/approval-limit";
import { logActivity } from "@/lib/trpc/routers/activity";
import { formatINR } from "@/lib/utils";
import { findConnectionForUserOrg } from "@/lib/zoho/auth";

const getPnLParams = z.object({
  from: z.string().describe("Start date in YYYY-MM-DD format"),
  to: z.string().describe("End date in YYYY-MM-DD format"),
});

const getExpenseBreakdownParams = z.object({
  from: z.string().optional().describe("Start date YYYY-MM-DD, defaults to start of month"),
  to: z.string().optional().describe("End date YYYY-MM-DD, defaults to today"),
});

const findContactParams = z.object({
  query: z.string().describe("Name or email to search"),
});

const createInvoiceParams = z.object({
  contactName: z.string().describe("Customer name"),
  contactGstin: z.string().optional(),
  issueDate: z.string().describe("Issue date in YYYY-MM-DD format, defaults to today"),
  dueDate: z.string().optional().describe("Due date in YYYY-MM-DD format"),
  lines: z
    .array(
      z.object({
        description: z.string(),
        quantity: z.string().describe("Quantity (default 1)"),
        rate: z.string().describe("Rate in INR"),
        taxRate: z.string().describe("GST rate percentage (default 18)"),
      }),
    )
    .min(1),
});

const recordExpenseParams = z.object({
  date: z.string().optional().describe("Date in YYYY-MM-DD format, defaults to today"),
  vendorName: z.string().optional().describe("Vendor or merchant name"),
  categoryDescription: z
    .string()
    .describe(
      "Description of the expense category (e.g. 'food', 'travel', 'software subscription')",
    ),
  amount: z.number().positive().describe("Base amount before tax in INR"),
  cgst: z.number().min(0).describe("CGST amount"),
  sgst: z.number().min(0).describe("SGST amount"),
  igst: z.number().min(0).describe("IGST amount"),
  vendorGstin: z
    .string()
    .optional()
    .describe(
      "The vendor's 15-character GSTIN from the bill, if visible. Needed to reconcile the input tax credit against GSTR-2B — always include it when you can read it.",
    ),
  vendorInvoiceNumber: z
    .string()
    .optional()
    .describe("The vendor's invoice/bill number, if visible on the bill."),
  invoiceDate: z
    .string()
    .optional()
    .describe("The bill/invoice date in YYYY-MM-DD, if visible (used for GST period matching)."),
  notes: z.string().optional(),
  paidThrough: z
    .string()
    .optional()
    .describe(
      "The account the money was paid from, in the user's words: a bank account's name (e.g. 'HDFC'), 'cash', 'credit card', 'UPI'. Leave it out if the user didn't say: the tool then lists the accounts to ask about.",
    ),
  confidence: z
    .enum(["high", "medium", "low"])
    .optional()
    .describe(
      "How sure you are about the extracted fields. Use 'low' when the bill/voice was unclear or you guessed — low-confidence items are routed to human review.",
    ),
});

const getRecentInvoicesParams = z.object({
  limit: z.number().describe("Number of invoices to return"),
  status: z.string().optional(),
});

type RecordExpenseInput = z.infer<typeof recordExpenseParams>;

function confidenceScore(c?: "high" | "medium" | "low"): number {
  return c === "high" ? 90 : c === "medium" ? 60 : c === "low" ? 30 : 80;
}

/**
 * FinAI's own books: writes the expense + balanced journal entry. For a company
 * whose books aren't in Zoho Books yet.
 */
async function postExpenseToFinAiLedger(
  input: RecordExpenseInput,
  orgId: string,
  actor = "ai_web",
) {
  const accountId = await resolveExpenseAccount(input.categoryDescription, orgId);
  if (!accountId) {
    return "Could not determine expense category. Please create the expense manually.";
  }

  // Never post the model's raw tax split — recompute it deterministically.
  const gst = normalizeExpenseGst({
    amount: input.amount,
    cgst: input.cgst,
    sgst: input.sgst,
    igst: input.igst,
  });
  const totalAmount = Math.round((input.amount + gst.taxAmount) * 100) / 100;

  const [expense] = await db
    .insert(expenses)
    .values({
      orgId: orgId,
      date: input.date ? new Date(input.date) : new Date(),
      vendorName: input.vendorName,
      accountId,
      amount: String(input.amount),
      taxAmount: String(gst.taxAmount),
      totalAmount: String(totalAmount),
      // Deterministic split + purchase-register fields for GSTR-2B matching.
      cgst: String(gst.cgst),
      sgst: String(gst.sgst),
      igst: String(gst.igst),
      vendorGstin: input.vendorGstin?.trim() || null,
      vendorInvoiceNumber: input.vendorInvoiceNumber?.trim() || null,
      invoiceDate: input.invoiceDate
        ? new Date(input.invoiceDate)
        : input.date
          ? new Date(input.date)
          : new Date(),
      notes: input.notes,
      source: "whatsapp",
      aiCategorized: true,
    })
    .returning();

  const bankId = await getAccountByCode(orgId, "1120");
  if (bankId) {
    await postExpense({
      orgId: orgId,
      expenseId: expense.id,
      date: expense.date,
      amount: input.amount,
      cgst: gst.cgst,
      sgst: gst.sgst,
      igst: gst.igst,
      total: totalAmount,
      expenseAccountId: accountId,
      description: input.vendorName ?? input.notes ?? "Expense",
      bankAccountId: bankId,
    });
  }

  logActivity({
    orgId: orgId,
    actor,
    action: "tool:recordExpense",
    entityType: "expense",
    entityRef: expense.id,
    input: {
      vendorName: input.vendorName,
      amount: input.amount,
      category: input.categoryDescription,
    },
    output: { expenseId: expense.id, total: totalAmount },
  }).catch(() => {});

  return {
    expenseId: expense.id,
    vendorName: input.vendorName,
    amount: formatINR(totalAmount),
    message: `Expense of ${formatINR(totalAmount)} recorded${input.vendorName ? ` for ${input.vendorName}` : ""}`,
  };
}

/**
 * Post-only expense primitive, with no routing: used when a purchase posts
 * straight away and by the approval executor (so approving a queued item never
 * re-queues it). With Zoho Books connected the purchase goes to Zoho as an
 * expense paid from `paidThroughAccountId`; otherwise into FinAI's own books.
 */
export async function postExpenseRecord(
  input: RecordExpenseInput & { paidThroughAccountId?: string; paidThroughName?: string },
  orgId: string,
  actor = "ai_web",
) {
  const conn = await findConnectionForUserOrg(null, orgId);
  if (!conn) return postExpenseToFinAiLedger(input, orgId, actor);

  let paidThrough: PaidThrough | null =
    input.paidThroughAccountId && input.paidThroughName
      ? { accountId: input.paidThroughAccountId, name: input.paidThroughName }
      : null;
  if (!paidThrough) {
    const resolved = await resolvePaidThrough(conn, input.paidThrough);
    if ("ask" in resolved) {
      // Queued before FinAI asked where the money came from.
      throw new PurchaseRecordError(
        "FinAI doesn't know which account paid for this purchase. Reject it and send it again on WhatsApp, saying which account paid (a bank, cash or a card).",
      );
    }
    paidThrough = resolved.paidThrough;
  }

  const channel = actor === "ai_whatsapp" ? "whatsapp" : "web";
  const result = await recordPurchaseInZoho(conn, input, paidThrough, channel);
  logActivity({
    orgId,
    actor,
    action: "tool:recordExpense:zoho",
    entityType: "zoho_expense",
    entityRef: result.expenseId,
    input: {
      vendorName: input.vendorName,
      amount: input.amount,
      category: input.categoryDescription,
    },
    output: { zohoExpenseId: result.expenseId, total: result.total, paidThrough: paidThrough.name },
  }).catch(() => {});
  return result;
}

/**
 * Routing wrapper used as the recordExpense tool. Captures at or above the
 * company's approval limit (src/lib/settings/approval-limit.ts; ₹5,000 until
 * it picks one, every capture when it's 0) or low-confidence ones are queued
 * for human review; everything else posts immediately. Applies on both web chat and WhatsApp (the channel is recorded
 * on the approval). GST is validated up front and throws on an unreconcilable
 * split either way.
 */
export function buildRecordExpense(channel: "web" | "whatsapp", orgId: string) {
  const actor = channel === "whatsapp" ? "ai_whatsapp" : "ai_web";
  return tool({
    description:
      "Record a bill or purchase the business has paid. With Zoho Books connected it's added to Zoho as an expense paid from the account in paidThrough (the tool lists the accounts to ask about when that's missing). Amounts at or above the company's approval limit, or low-confidence captures, wait on the Approvals page first; smaller ones are recorded straight away. Relay the tool's message as it is.",
    inputSchema: recordExpenseParams,
    execute: async (input: RecordExpenseInput) => {
      const gst = normalizeExpenseGst({
        amount: input.amount,
        cgst: input.cgst,
        sgst: input.sgst,
        igst: input.igst,
      });
      const totalAmount = Math.round((input.amount + gst.taxAmount) * 100) / 100;

      // Books in Zoho: the purchase becomes a Zoho expense, which needs the
      // account the money left from. Ask before anything is saved.
      const conn = await findConnectionForUserOrg(null, orgId);
      let paidThrough: PaidThrough | null = null;
      if (conn) {
        const resolved = await resolvePaidThrough(conn, input.paidThrough);
        if ("ask" in resolved) {
          return {
            status: "needs_paid_through",
            accounts: resolved.ask,
            message: `Nothing is saved yet. Ask the user which account paid the ${formatINR(totalAmount)}${
              input.paidThrough ? ` ("${input.paidThrough}" didn't match one account)` : ""
            }${resolved.ask.length ? `: ${resolved.ask.join(", ")}` : ""}. Then call recordExpense again with paidThrough set to their answer.`,
          };
        }
        paidThrough = resolved.paidThrough;
      }

      const lowConfidence = input.confidence === "low";
      const limit = await getApprovalLimit(orgId);
      const overLimit = needsApproval(totalAmount, limit);
      if (overLimit || lowConfidence) {
        const approval = await enqueueApproval({
          orgId: orgId,
          type: "expense_record",
          payload: {
            date: input.date,
            vendorName: input.vendorName,
            categoryDescription: input.categoryDescription,
            amount: input.amount,
            cgst: gst.cgst,
            sgst: gst.sgst,
            igst: gst.igst,
            vendorGstin: input.vendorGstin,
            vendorInvoiceNumber: input.vendorInvoiceNumber,
            invoiceDate: input.invoiceDate,
            notes: input.notes,
            totalAmount,
            paidThroughAccountId: paidThrough?.accountId,
            paidThroughName: paidThrough?.name,
          },
          confidence: confidenceScore(input.confidence),
          sourceChannel: channel,
        });

        logActivity({
          orgId: orgId,
          actor,
          action: "tool:recordExpense:queued",
          entityType: "approval",
          entityRef: approval.id,
          input: { vendorName: input.vendorName, amount: input.amount, total: totalAmount },
          output: { approvalId: approval.id },
        }).catch(() => {});

        const reason = !overLimit
          ? "it needs a quick check"
          : limit <= 0
            ? "every expense needs a yes"
            : `it's ${rupees(limit)} or more, your approval limit`;
        return `Expense of ${formatINR(totalAmount)}${input.vendorName ? ` from ${input.vendorName}` : ""} queued for review (${reason}). It's waiting on the Approvals page in FinAI${conn ? ", and approving it adds it to Zoho Books" : ""}. Nothing is recorded until then.`;
      }

      if (!conn) return postExpenseRecord(input, orgId, actor);
      try {
        return await postExpenseRecord(
          {
            ...input,
            paidThroughAccountId: paidThrough?.accountId,
            paidThroughName: paidThrough?.name,
          },
          orgId,
          actor,
        );
      } catch (err) {
        if (err instanceof PurchaseRecordError) {
          return { status: "failed", message: `${err.message} Nothing was recorded.` };
        }
        throw err;
      }
    },
  });
}

export function buildAgentTools(orgId: string) {
  return {
    getPnL: tool({
      description: "Get the Profit & Loss report for a date range",
      inputSchema: getPnLParams,
      execute: async (input: z.infer<typeof getPnLParams>) => {
        const report = await getPnLReport(orgId, new Date(input.from), new Date(input.to));
        return {
          totalRevenue: formatINR(report.totalRevenue),
          totalExpenses: formatINR(report.totalExpenses),
          netProfit: formatINR(report.netProfit),
          revenueBreakdown: report.revenue.map((r) => ({
            account: r.accountName,
            amount: formatINR(r.amount),
          })),
          expenseBreakdown: report.expenses.map((e) => ({
            account: e.accountName,
            amount: formatINR(e.amount),
          })),
        };
      },
    }),

    getThisMonthPnL: tool({
      description: "Get P&L for the current month",
      inputSchema: z.preprocess((v) => v ?? {}, z.object({})),
      execute: async () => {
        const now = new Date();
        const report = await getPnLReport(orgId, startOfMonth(now), endOfMonth(now));
        return {
          period: `${startOfMonth(now).toLocaleDateString("en-IN")} — ${endOfMonth(now).toLocaleDateString("en-IN")}`,
          revenue: formatINR(report.totalRevenue),
          expenses: formatINR(report.totalExpenses),
          netProfit: formatINR(report.netProfit),
        };
      },
    }),

    getOutstandingInvoices: tool({
      description: "Get all unpaid/outstanding invoices",
      inputSchema: z.preprocess((v) => v ?? {}, z.object({})),
      execute: async () => {
        const summary = await getOutstandingReceivables(orgId);
        return {
          totalOutstanding: formatINR(summary.totalOutstanding),
          overdueCount: summary.overdueCount,
          totalOverdue: formatINR(summary.totalOverdue),
          invoices: summary.items.slice(0, 10).map((inv) => ({
            number: inv.number,
            customer: inv.contactName,
            amountDue: formatINR(inv.amountDue),
            daysOverdue: inv.daysOverdue > 0 ? `${inv.daysOverdue} days overdue` : "Not overdue",
          })),
        };
      },
    }),

    getExpenseBreakdown: tool({
      description: "Get expense breakdown by category for a period",
      inputSchema: getExpenseBreakdownParams,
      execute: async (input: z.infer<typeof getExpenseBreakdownParams>) => {
        const now = new Date();
        const breakdown = await getExpenseBreakdown(
          orgId,
          input.from ? new Date(input.from) : startOfMonth(now),
          input.to ? new Date(input.to) : now,
        );
        return breakdown.slice(0, 10).map((b) => ({
          category: b.accountName ?? "Uncategorized",
          total: formatINR(b.total),
          count: b.count,
        }));
      },
    }),

    findContact: tool({
      description: "Find a contact by name or email",
      inputSchema: findContactParams,
      execute: async (input: z.infer<typeof findContactParams>) => {
        const term = `%${input.query}%`;
        const results = await db
          .select({
            id: contacts.id,
            name: contacts.name,
            email: contacts.email,
            gstin: contacts.gstin,
            type: contacts.type,
          })
          .from(contacts)
          .where(
            and(
              eq(contacts.orgId, orgId),
              or(ilike(contacts.name, term), ilike(contacts.email, term)),
            ),
          )
          .limit(5);

        return results.length > 0 ? results : "No contacts found matching that query.";
      },
    }),

    createInvoice: tool({
      description: "Create an invoice for a customer",
      inputSchema: createInvoiceParams,
      execute: async (input: z.infer<typeof createInvoiceParams>) => {
        const [org] = await db
          .select({ gstin: organizations.gstin })
          .from(organizations)
          .where(eq(organizations.id, orgId))
          .limit(1);
        const interstate = isInterstateSale(org?.gstin, input.contactGstin);

        const taxLines = input.lines.map((l) => ({
          quantity: parseFloat(l.quantity),
          rate: parseFloat(l.rate),
          gstRate: parseFloat(l.taxRate),
        }));

        const summary = summariseInvoiceTax(taxLines, interstate);

        const [{ count }] = await db
          .select({ count: db.$count(invoices, eq(invoices.orgId, orgId)) })
          .from(invoices);
        const nextNum = Number(count) + 1;
        const invoiceNumber = `INV-${String(nextNum).padStart(4, "0")}`;

        const issueDate = input.issueDate ? new Date(input.issueDate) : new Date();

        const [invoice] = await db
          .insert(invoices)
          .values({
            orgId: orgId,
            number: invoiceNumber,
            contactName: input.contactName,
            contactGstin: input.contactGstin,
            issueDate,
            dueDate: input.dueDate ? new Date(input.dueDate) : null,
            status: "draft",
            subtotal: String(summary.subtotal),
            cgstAmount: String(summary.cgst),
            sgstAmount: String(summary.sgst),
            igstAmount: String(summary.igst),
            totalTax: String(summary.totalTax),
            total: String(summary.total),
            amountPaid: "0",
            amountDue: String(summary.total),
            isInterstate: interstate ? 1 : 0,
          })
          .returning();

        const lineInserts = input.lines.map((line, i: number) => {
          const gst = calculateLineGST(
            parseFloat(line.quantity),
            parseFloat(line.rate),
            parseFloat(line.taxRate),
            interstate,
          );
          return {
            id: createId(),
            invoiceId: invoice.id,
            description: line.description,
            quantity: line.quantity,
            rate: line.rate,
            taxRate: line.taxRate,
            cgstRate: String(gst.cgstRate),
            sgstRate: String(gst.sgstRate),
            igstRate: String(gst.igstRate),
            taxAmount: String(gst.taxAmount),
            amount: String(gst.lineTotal),
            sortOrder: i,
          };
        });

        await db.insert(invoiceLines).values(lineInserts);

        const incomeAccountId = await getAccountByCode(orgId, "4100");
        if (incomeAccountId) {
          await postInvoice({
            orgId: orgId,
            invoiceId: invoice.id,
            date: issueDate,
            subtotal: summary.subtotal,
            cgst: summary.cgst,
            sgst: summary.sgst,
            igst: summary.igst,
            total: summary.total,
            contactName: input.contactName,
            incomeAccountId,
          });
        }

        const result = {
          invoiceId: invoice.id,
          invoiceNumber,
          total: formatINR(summary.total),
          status: "draft",
          message: `Invoice ${invoiceNumber} created for ${input.contactName} — ${formatINR(summary.total)}`,
        };

        logActivity({
          orgId: orgId,
          actor: "ai_web",
          action: "tool:createInvoice",
          entityType: "invoice",
          entityRef: invoiceNumber,
          input: { contactName: input.contactName, lineCount: input.lines.length },
          output: { invoiceId: invoice.id, total: summary.total },
        }).catch(() => {});

        return result;
      },
    }),

    recordExpense: buildRecordExpense("web", orgId),

    learnVendorCategory: tool({
      description:
        "Save a vendor→category mapping so future expenses from this vendor are auto-categorized. Use this when the user corrects a category or explicitly tells you what a vendor should map to.",
      inputSchema: z.object({
        vendorPattern: z.string().describe("Vendor name or pattern, e.g. 'Swiggy', 'AWS'"),
        accountCode: z.string().describe("Chart of accounts code, e.g. '6540' for Meals & Food"),
      }),
      execute: async (input) => {
        const accountId = await getAccountByCode(orgId, input.accountCode);
        if (!accountId) return `Account code ${input.accountCode} not found`;

        await db
          .insert(vendorCategories)
          .values({ orgId: orgId, vendorPattern: input.vendorPattern, accountId })
          .onConflictDoNothing();

        logActivity({
          orgId: orgId,
          actor: "ai_web",
          action: "tool:learnVendorCategory",
          entityType: "vendor_category",
          entityRef: input.vendorPattern,
          input: { vendorPattern: input.vendorPattern, accountCode: input.accountCode },
          output: { accountId },
        }).catch(() => {});

        return `Learned: ${input.vendorPattern} → account ${input.accountCode}`;
      },
    }),

    getRecentInvoices: tool({
      description: "Get list of recent invoices",
      inputSchema: getRecentInvoicesParams,
      execute: async (input: z.infer<typeof getRecentInvoicesParams>) => {
        const conditions = [eq(invoices.orgId, orgId)];
        const results = await db
          .select({
            number: invoices.number,
            contactName: invoices.contactName,
            status: invoices.status,
            total: invoices.total,
            amountDue: invoices.amountDue,
            issueDate: invoices.issueDate,
          })
          .from(invoices)
          .where(and(...conditions))
          .orderBy(desc(invoices.issueDate))
          .limit(input.limit);

        return results.map((inv) => ({
          number: inv.number,
          customer: inv.contactName,
          status: inv.status,
          total: formatINR(parseFloat(inv.total)),
          due: parseFloat(inv.amountDue) > 0 ? formatINR(parseFloat(inv.amountDue)) : "Paid",
          date: inv.issueDate.toLocaleDateString("en-IN"),
        }));
      },
    }),
  };
}

async function resolveExpenseAccount(
  categoryDescription: string,
  orgId: string,
): Promise<string | null> {
  const lower = categoryDescription.toLowerCase();

  // 1. Check DB vendor→category rules first (user-taught mappings take priority)
  const dbRules = await db
    .select({ accountId: vendorCategories.accountId })
    .from(vendorCategories)
    .where(
      and(eq(vendorCategories.orgId, orgId), ilike(vendorCategories.vendorPattern, `%${lower}%`)),
    )
    .limit(1);

  if (dbRules[0]?.accountId) return dbRules[0].accountId;

  // 2. Fall back to hardcoded keyword matching
  const keywords = [
    { pattern: ["food", "meal", "swiggy", "zomato", "lunch", "dinner", "breakfast"], code: "6540" },
    { pattern: ["cab", "uber", "ola", "taxi", "transport", "rapido", "auto"], code: "6520" },
    {
      pattern: ["flight", "train", "travel", "hotel", "accommodation", "oyo", "airbnb"],
      code: "6510",
    },
    { pattern: ["aws", "cloud", "hosting", "server", "gcp", "azure"], code: "6310" },
    {
      pattern: ["saas", "software", "subscription", "notion", "slack", "figma", "github", "zoom"],
      code: "6320",
    },
    { pattern: ["internet", "airtel", "jio", "broadband", "telecom", "mobile"], code: "6340" },
    { pattern: ["salary", "payroll", "wage"], code: "6110" },
    { pattern: ["rent", "office"], code: "6210" },
    { pattern: ["marketing", "advertising", "ads"], code: "6410" },
    { pattern: ["legal", "compliance", "ca", "accountant", "lawyer"], code: "6620" },
    { pattern: ["miscellaneous", "other", "misc"], code: "6920" },
  ];

  for (const { pattern, code } of keywords) {
    if (pattern.some((p) => lower.includes(p))) {
      return getAccountByCode(orgId, code);
    }
  }

  return getAccountByCode(orgId, "6920");
}
