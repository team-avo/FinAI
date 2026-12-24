import { eq } from "drizzle-orm";
import { getBooksSystem, zohoBooks } from "@/lib/books";
import { db } from "@/lib/db/client";
import { type approvalQueue, inboundBillEmails, type ZohoConnection } from "@/lib/db/schema";
import {
  attachToZohoBill,
  type CreateZohoBillBody,
  createZohoBill,
  createZohoVendor,
  findZohoBill,
  listZohoAccounts,
  searchZohoVendors,
} from "@/lib/zoho/bills";
import { ZohoApiError } from "@/lib/zoho/client";
import { GST_STATES } from "@/lib/zoho/client-details";
import { getZohoOrganisationState, listZohoTaxes } from "@/lib/zoho/invoices";
import type { ZohoContact } from "@/lib/zoho/types";
import { recordBillInFinAiBooks } from "./finai-books";
import { chooseExpenseAccount, gstStateNumber, pickPurchaseTax, validGstin } from "./invoice";
import { type BillPayload, billPayloadSchema } from "./payload";

/**
 * Record an approved forwarded invoice in Zoho Books as a bill, with the
 * vendor's file attached. Runs on YES, from WhatsApp or the Approvals page
 * (src/lib/approvals/execute.ts), after the approval has been claimed.
 */

type ApprovalRow = typeof approvalQueue.$inferSelect;

/** A reason the bill can't be recorded, worded for the person who said YES. */
export class BillRecordError extends Error {
  override name = "BillRecordError";
}

export interface BillRecordResult {
  billId: string;
  billNumber: string;
  vendorName: string;
  total: number;
  accountName: string | null;
  attached: boolean;
  /** Zoho already had this vendor's bill with this number; nothing new was made. */
  alreadyExisted: boolean;
  /** Where it was booked when not in Zoho: FinAI's books, for TallyPrime or FinAI only. */
  books?: "tally" | "finai";
}

export function parseBillPayload(row: ApprovalRow): BillPayload {
  return billPayloadSchema.parse(row.payload);
}

/** Drop the stored invoice file and note what happened to the email. */
export async function closeInboundEmail(inboundEmailId: string, status: string, detail?: string) {
  await db
    .update(inboundBillEmails)
    .set({ status, detail: detail ?? null, fileData: null })
    .where(eq(inboundBillEmails.id, inboundEmailId));
}

const nameKey = (s: string) =>
  s
    .toLowerCase()
    .replace(/\b(private|pvt|limited|ltd|llp)\b\.?/g, "")
    .replace(/[^a-z0-9]/g, "");

/** The vendor in Zoho by GSTIN, email or name, or a new one from the invoice. */
function findOrCreateVendor(conn: ZohoConnection, p: BillPayload): Promise<ZohoContact> {
  const name = p.invoice.vendorName?.trim();
  if (!name)
    throw new BillRecordError("The vendor's name isn't on the invoice, so I can't add it.");
  return findOrCreateZohoVendor(conn, {
    name,
    gstin: p.invoice.vendorGstin,
    email: p.vendorEmail,
  });
}

/**
 * The vendor in Zoho by GSTIN, email or name, or a new vendor with what's
 * known. Used for forwarded bills and for purchases recorded from chat.
 */
export async function findOrCreateZohoVendor(
  conn: ZohoConnection,
  v: { name: string; gstin?: string | null; email?: string | null },
): Promise<ZohoContact> {
  const name = v.name.trim();
  const gstin = v.gstin?.trim().toUpperCase() || null;
  const firstWord = name.split(/\s+/)[0];
  const [byName, byEmail] = await Promise.all([
    searchZohoVendors(conn, { name: firstWord }),
    v.email ? searchZohoVendors(conn, { email: v.email }) : Promise.resolve([]),
  ]);
  const found = [...byName, ...byEmail];
  if (gstin) {
    const sameGstin = found.find((c) => c.gst_no?.toUpperCase() === gstin);
    if (sameGstin) return sameGstin;
  }
  const sameName = found.find(
    (c) => nameKey(c.contact_name) === nameKey(name) && (!gstin || !c.gst_no),
  );
  if (sameName) return sameName;
  if (byEmail.length === 1 && (!gstin || !byEmail[0].gst_no)) return byEmail[0];

  const registered = Boolean(gstin && validGstin(gstin));
  const state = gstin ? GST_STATES[gstin.slice(0, 2)] : undefined;
  return createZohoVendor(conn, {
    contact_name: name,
    company_name: name,
    contact_type: "vendor",
    gst_treatment: registered ? "business_gst" : "business_none",
    gst_no: registered ? (gstin ?? undefined) : undefined,
    place_of_contact: state?.code,
    contact_persons: v.email ? [{ email: v.email, is_primary_contact: true }] : undefined,
  });
}

/** The invoice number, or a stand-in when it has none (Zoho needs one). */
export function billNumberFor(p: BillPayload): string {
  // A Gmail id is gmail:<connection>:<message>; the message id tells bills apart.
  if (!p.invoice.invoiceNumber && p.inboundEmailId.startsWith("gmail:")) {
    return `GM-${(p.inboundEmailId.split(":").pop() ?? "").slice(-8).toUpperCase()}`;
  }
  return (
    p.invoice.invoiceNumber ||
    `FWD-${p.inboundEmailId
      .replace(/[^a-zA-Z0-9]/g, "")
      .slice(0, 8)
      .toUpperCase()}`
  );
}

export async function recordApprovedBill(row: ApprovalRow): Promise<BillRecordResult> {
  const p = parseBillPayload(row);
  const inv = p.invoice;
  const conn = await zohoBooks(null, row.orgId);
  if (!conn) {
    // A company that keeps its books in TallyPrime or FinAI books it in FinAI.
    const system = await getBooksSystem(row.orgId);
    if (system === "tally" || system === "finai") {
      const billNumber = billNumberFor(p);
      const booked = await recordBillInFinAiBooks({
        orgId: row.orgId,
        approvalId: row.id,
        payload: p,
        billNumber,
      });
      await closeInboundEmail(p.inboundEmailId, "recorded", "Booked in pency.ai's books");
      return {
        billId: booked.entryId,
        billNumber,
        vendorName: inv.vendorName?.trim() || "the vendor",
        total: booked.total,
        accountName: booked.accountName || null,
        attached: false,
        alreadyExisted: booked.alreadyExisted,
        books: system,
      };
    }
    throw new BillRecordError(
      "Zoho Books isn't connected for this company yet. Connect it in FinAI under Settings → Integrations, then answer YES again.",
    );
  }

  try {
    const vendor = await findOrCreateVendor(conn, p);
    const billNumber = billNumberFor(p);
    const existing = await findZohoBill(conn, vendor.contact_id, billNumber);
    if (existing) {
      await closeInboundEmail(
        p.inboundEmailId,
        "recorded",
        `Already in Zoho as ${existing.bill_id}`,
      );
      return {
        billId: existing.bill_id,
        billNumber,
        vendorName: vendor.contact_name,
        total: existing.total,
        accountName: null,
        attached: false,
        alreadyExisted: true,
      };
    }

    const [accounts, taxes, businessStateName] = await Promise.all([
      listZohoAccounts(conn),
      listZohoTaxes(conn),
      getZohoOrganisationState(conn),
    ]);
    const account = chooseExpenseAccount(accounts, inv.expenseAccount);
    if (!account) {
      throw new BillRecordError("Zoho Books has no expense account to put this bill in.");
    }

    const vendorState = inv.vendorGstin ? gstStateNumber(inv.vendorGstin) : null;
    const businessState = gstStateNumber(businessStateName);
    const interState = vendorState && businessState ? vendorState !== businessState : inv.igst > 0;
    const registered = Boolean(inv.vendorGstin && validGstin(inv.vendorGstin));

    const lines = inv.lines.map((l) => {
      if (l.gstRate === 0) {
        return {
          account_id: account.account_id,
          description: l.description,
          rate: l.taxableAmount,
          quantity: 1,
        };
      }
      if (!registered) {
        // GST from an unregistered vendor can't be claimed: book it in the cost.
        const gross = Math.round(l.taxableAmount * (100 + l.gstRate)) / 100;
        return {
          account_id: account.account_id,
          description: l.description,
          rate: gross,
          quantity: 1,
        };
      }
      const tax = pickPurchaseTax(taxes, l.gstRate, interState);
      if (!tax) {
        throw new BillRecordError(
          `Zoho Books has no ${l.gstRate}% ${interState ? "IGST" : "GST"} rate set up (Settings → Taxes), so I couldn't add the bill.`,
        );
      }
      return {
        account_id: account.account_id,
        description: l.description,
        rate: l.taxableAmount,
        quantity: 1,
        tax_id: tax.tax_id,
      };
    });

    const body: CreateZohoBillBody = {
      vendor_id: vendor.contact_id,
      bill_number: billNumber,
      date: inv.invoiceDate ?? undefined,
      due_date: inv.dueDate ?? undefined,
      gst_treatment: registered ? "business_gst" : "business_none",
      gst_no: registered ? (inv.vendorGstin ?? undefined) : undefined,
      source_of_supply: vendorState ? GST_STATES[vendorState].code : undefined,
      destination_of_supply: businessState ? GST_STATES[businessState].code : undefined,
      is_inclusive_tax: false,
      notes:
        p.source === "gmail"
          ? `Found by FinAI in ${p.forwardedBy}'s Gmail.`
          : `Forwarded to FinAI by ${p.forwardedBy}.`,
      line_items: lines,
      ...(inv.roundOff ? { adjustment: inv.roundOff, adjustment_description: "Round off" } : {}),
    };
    const bill = await createZohoBill(conn, body);

    let attached = false;
    const [stored] = await db
      .select({
        data: inboundBillEmails.fileData,
        name: inboundBillEmails.fileName,
        type: inboundBillEmails.fileType,
      })
      .from(inboundBillEmails)
      .where(eq(inboundBillEmails.id, p.inboundEmailId))
      .limit(1);
    if (stored?.data && stored.name && stored.type) {
      try {
        await attachToZohoBill(conn, bill.bill_id, {
          data: stored.data,
          name: stored.name,
          type: stored.type,
        });
        attached = true;
      } catch (err) {
        // The bill stands; the file can be attached by hand.
        console.error("[bills] couldn't attach the invoice to the Zoho bill:", err);
      }
    }

    await closeInboundEmail(p.inboundEmailId, "recorded", `Zoho bill ${bill.bill_id}`);
    return {
      billId: bill.bill_id,
      billNumber: bill.bill_number,
      vendorName: vendor.contact_name,
      total: bill.total,
      accountName: account.account_name,
      attached,
      alreadyExisted: false,
    };
  } catch (err) {
    if (err instanceof ZohoApiError && err.reason) {
      throw new BillRecordError(`Zoho Books didn't accept the bill: ${err.reason}`);
    }
    throw err;
  }
}
