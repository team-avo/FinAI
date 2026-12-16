import { eq, inArray, like } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A forwarded vendor invoice end to end, against a real Postgres: the email
 * picks the company, the WhatsApp alert goes out, and YES records the bill in
 * Zoho (NO discards it). Resend, Claude, WhatsApp and Zoho are mocked;
 * everything FinAI stores is real. Skipped without DATABASE_URL.
 *
 * Numbers are from +44 7700 900300–399 (a range reserved for fiction; the
 * WhatsApp integration tests use 000–299).
 */

const mail = vi.hoisted(() => ({
  getReceivedEmail: vi.fn(),
  listReceivedAttachments: vi.fn(),
  downloadAttachment: vi.fn(),
}));
const readPurchaseInvoice = vi.hoisted(() => vi.fn());
const wa = vi.hoisted(() => ({
  sendTextMessage: vi.fn(),
  sendTemplateMessage: vi.fn(),
  sendApprovalButtons: vi.fn(),
  sendDocument: vi.fn(),
  uploadMedia: vi.fn(),
  downloadMedia: vi.fn(),
  showTyping: vi.fn(),
}));
const zoho = vi.hoisted(() => ({
  findConnectionForUserOrg: vi.fn(),
  searchZohoVendors: vi.fn(),
  createZohoVendor: vi.fn(),
  findZohoBill: vi.fn(),
  createZohoBill: vi.fn(),
  attachToZohoBill: vi.fn(),
  listZohoAccounts: vi.fn(),
  listZohoTaxes: vi.fn(),
  getZohoOrganisationState: vi.fn(),
}));
const runWhatsAppAgent = vi.hoisted(() => vi.fn());

vi.mock("@/lib/email/inbound", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/email/inbound")>()),
  ...mail,
}));
vi.mock("./read-invoice", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./read-invoice")>()),
  readPurchaseInvoice,
}));
vi.mock("@/lib/whatsapp/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/whatsapp/client")>()),
  ...wa,
}));
vi.mock("@/lib/whatsapp/transcribe", () => ({ transcribeAudio: vi.fn() }));
vi.mock("@/lib/whatsapp/agent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/whatsapp/agent")>()),
  runWhatsAppAgent,
}));
vi.mock("@/lib/zoho/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/zoho/auth")>()),
  findConnectionForUserOrg: zoho.findConnectionForUserOrg,
}));
vi.mock("@/lib/zoho/bills", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/zoho/bills")>()),
  searchZohoVendors: zoho.searchZohoVendors,
  createZohoVendor: zoho.createZohoVendor,
  findZohoBill: zoho.findZohoBill,
  createZohoBill: zoho.createZohoBill,
  attachToZohoBill: zoho.attachToZohoBill,
  listZohoAccounts: zoho.listZohoAccounts,
}));
vi.mock("@/lib/zoho/invoices", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/zoho/invoices")>()),
  listZohoTaxes: zoho.listZohoTaxes,
  getZohoOrganisationState: zoho.getZohoOrganisationState,
}));

import { db } from "@/lib/db/client";
import {
  approvalQueue,
  billInboxes,
  billInboxSenders,
  inboundBillEmails,
  memberships,
  organizations,
  users,
  whatsappInboundMessages,
  whatsappLinks,
} from "@/lib/db/schema";
import type { ReceivedAttachment, ReceivedEmail } from "@/lib/email/inbound";
import { handleWhatsAppMessage, type WhatsAppInbound } from "@/lib/whatsapp/handle-message";
import { handleInboundBillEmail } from "./inbound";
import type { PurchaseInvoice } from "./invoice";
import type { BillPayload } from "./payload";

const PREFIX = "test_bills_";
const ORG = `${PREFIX}org`;
const OWNER = `${PREFIX}owner`;
const OWNER_EMAIL = "test-bills-owner@finai-test.example";
const DOMAIN = "bills.finai.test";
const INBOX = `test-bills-k7m2@${DOMAIN}`;
const OWNER_PHONE = "447700900301"; // full access
const TEAMMATE_PHONE = "447700900302"; // expenses only: never asked about bills
const PDF = Buffer.from("%PDF-1.7 a vendor invoice");

/** Claim the email as the webhook does, and have the mocked Resend serve it. */
let seq = 0;
async function receive(
  email: Partial<ReceivedEmail>,
  attachments: (Partial<ReceivedAttachment> & { data?: Buffer })[] = [],
): Promise<string> {
  const id = `${PREFIX}email_${++seq}`;
  const full: ReceivedEmail = {
    id,
    from: OWNER_EMAIL,
    to: [INBOX],
    cc: [],
    bcc: [],
    subject: "Fwd: Invoice",
    text: null,
    html: null,
    headers: {},
    ...email,
  };
  await db.insert(inboundBillEmails).values({ id, fromAddress: full.from, subject: full.subject });
  mail.getReceivedEmail.mockImplementation(async (wanted: string) => {
    expect(wanted).toBe(id);
    return full;
  });
  const list = attachments.map((a, i) => ({
    id: `att_${i}`,
    filename: "invoice.pdf",
    contentType: "application/pdf",
    size: PDF.length,
    disposition: "attachment",
    downloadUrl: `https://resend.test/att_${i}`,
    ...a,
  }));
  mail.listReceivedAttachments.mockResolvedValue(list);
  mail.downloadAttachment.mockImplementation(
    async (a: ReceivedAttachment) =>
      attachments[list.indexOf(a as (typeof list)[number])]?.data ?? PDF,
  );
  await handleInboundBillEmail({
    email_id: id,
    from: full.from,
    to: full.to,
    subject: full.subject,
  });
  return id;
}

const inbound = async (id: string) =>
  (await db.select().from(inboundBillEmails).where(eq(inboundBillEmails.id, id)))[0];
const approval = async (id: string) =>
  (await db.select().from(approvalQueue).where(eq(approvalQueue.id, id)))[0];

let wamid = 0;
async function reply(from: string, m: Partial<WhatsAppInbound>): Promise<string | undefined> {
  const id = `wamid.${PREFIX}${++wamid}`;
  await db.insert(whatsappInboundMessages).values({ id, fromNumber: from });
  wa.sendTextMessage.mockClear();
  await handleWhatsAppMessage({ id, from, type: "text", ...m } as WhatsAppInbound);
  return wa.sendTextMessage.mock.calls.at(-1)?.[0]?.text;
}

/** ₹10,000 of paper + 18% GST from a Maharashtra vendor, as Claude would read it. */
const acmeInvoice = (over: Partial<PurchaseInvoice> = {}): PurchaseInvoice => ({
  isInvoice: true,
  vendorName: "Acme Supplies Pvt Ltd",
  vendorGstin: "27AAPFU0939F1ZV",
  vendorEmail: null,
  buyerName: "AdvertOut Media",
  buyerGstin: "27AABCA1234B1ZH",
  invoiceNumber: "INV-221",
  invoiceDate: "2026-12-14",
  dueDate: "2026-12-29",
  currency: "INR",
  lines: [{ description: "Printer paper", taxableAmount: 10000, gstRate: 18 }],
  subtotal: 10000,
  cgst: 900,
  sgst: 900,
  igst: 0,
  cess: 0,
  roundOff: 0,
  total: 11800,
  expenseAccount: "Office Supplies",
  ...over,
});

const GMAIL_FORWARD = [
  "Please add this one.",
  "",
  "---------- Forwarded message ---------",
  "From: Acme Supplies <billing@acme.in>",
  "Date: Mon, 14 Dec 2026 at 10:02",
  "Subject: Invoice INV-221",
  `To: <${OWNER_EMAIL}>`,
].join("\n");

async function cleanup() {
  await db.delete(organizations).where(eq(organizations.id, ORG)); // cascades
  await db.delete(users).where(eq(users.id, OWNER));
  await db.delete(inboundBillEmails).where(like(inboundBillEmails.id, `${PREFIX}%`));
  await db
    .delete(whatsappInboundMessages)
    .where(inArray(whatsappInboundMessages.fromNumber, [OWNER_PHONE, TEAMMATE_PHONE]));
}

describe.skipIf(!process.env.DATABASE_URL)("a forwarded invoice, from email to Zoho", () => {
  beforeAll(async () => {
    await cleanup();
    await db.insert(organizations).values({
      id: ORG,
      name: "AdvertOut Media",
      gstin: "27AABCA1234B1ZH",
      stateCode: "27",
    });
    await db.insert(users).values({ id: OWNER, name: "Owner", email: OWNER_EMAIL });
    await db.insert(memberships).values({ orgId: ORG, userId: OWNER, role: "owner" });
    await db.insert(billInboxes).values({ orgId: ORG, localPart: "test-bills-k7m2" });
    await db.insert(billInboxSenders).values({ orgId: ORG, pattern: "@acme-accounts.in" });
    await db.insert(whatsappLinks).values([
      { phone: `+${OWNER_PHONE}`, orgId: ORG, userId: OWNER, canInvoice: true, linkedBy: "test" },
      { phone: `+${TEAMMATE_PHONE}`, orgId: ORG, canInvoice: false, linkedBy: "test" },
    ]);
    // The owner messaged FinAI recently, so free-form alerts go through.
    await db
      .insert(whatsappInboundMessages)
      .values({ id: `wamid.${PREFIX}recent`, fromNumber: OWNER_PHONE });
  });
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubEnv("BILL_INBOX_DOMAIN", DOMAIN);
    vi.stubEnv("WHATSAPP_BILL_TEMPLATE", "");
    for (const fn of Object.values(wa)) fn.mockResolvedValue({});
    wa.uploadMedia.mockResolvedValue("media_1");
    zoho.findConnectionForUserOrg.mockResolvedValue({ id: "conn_1", orgId: ORG });
    zoho.listZohoAccounts.mockResolvedValue([
      { account_id: "acc_sales", account_name: "Sales", account_type: "income" },
      { account_id: "acc_office", account_name: "Office Supplies", account_type: "expense" },
      { account_id: "acc_other", account_name: "Other Expenses", account_type: "expense" },
    ]);
    zoho.listZohoTaxes.mockResolvedValue([
      { tax_id: "tax_gst18", tax_name: "GST18", tax_percentage: 18, tax_type: "tax_group" },
      {
        tax_id: "tax_igst18",
        tax_name: "IGST18",
        tax_percentage: 18,
        tax_type: "tax",
        tax_specific_type: "igst",
      },
    ]);
    zoho.getZohoOrganisationState.mockResolvedValue("Maharashtra");
    zoho.searchZohoVendors.mockResolvedValue([]);
    zoho.findZohoBill.mockResolvedValue(null);
  });
  afterEach(() => vi.unstubAllEnvs());
  afterAll(cleanup);

  it("ignores mail to an address no company has", async () => {
    const id = await receive({ to: [`someone-else@${DOMAIN}`] }, [{}]);
    expect(await inbound(id)).toMatchObject({ status: "unknown_inbox", orgId: null });
    expect(readPurchaseInvoice).not.toHaveBeenCalled();
  });

  it("refuses a forward from someone the company hasn't allowed", async () => {
    const id = await receive({ from: "Stranger <stranger@gmail.com>", text: GMAIL_FORWARD }, [{}]);
    expect(await inbound(id)).toMatchObject({ status: "sender_not_allowed", orgId: ORG });
    expect(readPurchaseInvoice).not.toHaveBeenCalled();
    expect(wa.sendApprovalButtons).not.toHaveBeenCalled();
  });

  let firstApprovalId = "";

  it("asks the owner on WhatsApp about a forwarded invoice, with the PDF", async () => {
    readPurchaseInvoice.mockResolvedValueOnce(acmeInvoice());
    const id = await receive({ from: `Owner <${OWNER_EMAIL}>`, text: GMAIL_FORWARD }, [
      { filename: "logo.png", contentType: "image/png", disposition: "inline", size: 4000 },
      { filename: "INV-221.pdf", data: PDF },
    ]);

    // Claude read the PDF, not the logo, and could pick from Zoho's expense accounts.
    expect(readPurchaseInvoice).toHaveBeenCalledTimes(1);
    expect(readPurchaseInvoice.mock.calls[0][0]).toMatchObject({
      file: { data: PDF, type: "application/pdf" },
      emailContext: expect.stringContaining("Original sender: Acme Supplies <billing@acme.in>"),
      expenseAccounts: ["Office Supplies", "Other Expenses"],
    });

    const row = await inbound(id);
    expect(row).toMatchObject({
      status: "alerted",
      orgId: ORG,
      fileName: "INV-221.pdf",
      fileType: "application/pdf",
    });
    expect(Buffer.from(row.fileData as Buffer).equals(PDF)).toBe(true);

    const queued = await approval(row.approvalId as string);
    expect(queued).toMatchObject({
      orgId: ORG,
      type: "bill_record",
      sourceChannel: "email",
      status: "pending",
      confidence: 90,
    });
    expect(queued.payload).toMatchObject({
      inboundEmailId: id,
      forwardedBy: OWNER_EMAIL,
      vendorEmail: "billing@acme.in",
      notifiedNumbers: [`+${OWNER_PHONE}`],
      warnings: [],
      interState: false,
    } satisfies Partial<BillPayload>);
    firstApprovalId = queued.id;

    // Only the full-access number is asked: the PDF, then YES / NO.
    expect(wa.sendDocument).toHaveBeenCalledWith(
      expect.objectContaining({ to: OWNER_PHONE, mediaId: "media_1", filename: "INV-221.pdf" }),
    );
    expect(wa.sendApprovalButtons).toHaveBeenCalledTimes(1);
    expect(wa.sendApprovalButtons.mock.calls[0][0]).toMatchObject({
      to: OWNER_PHONE,
      body: expect.stringContaining("From: Acme Supplies Pvt Ltd (billing@acme.in)"),
      buttons: [
        { id: `bill_approve:${queued.id}`, title: "Yes, add it" },
        { id: `bill_reject:${queued.id}`, title: "No" },
      ],
    });
  });

  it("skips the same invoice forwarded twice", async () => {
    readPurchaseInvoice.mockResolvedValueOnce(acmeInvoice({ invoiceNumber: "inv 221" }));
    const id = await receive({ from: OWNER_EMAIL, text: GMAIL_FORWARD }, [{}]);
    expect(await inbound(id)).toMatchObject({
      status: "duplicate",
      detail: `Same as approval ${firstApprovalId}`,
    });
    expect(wa.sendApprovalButtons).not.toHaveBeenCalled();
    expect(wa.sendTextMessage.mock.calls[0][0]).toMatchObject({
      to: OWNER_PHONE,
      text: expect.stringMatching(/already have Acme Supplies Pvt Ltd \(invoice INV-221\)/),
    });
  });

  it("adds the bill to Zoho Books when the owner says YES, with the PDF attached", async () => {
    zoho.createZohoVendor.mockResolvedValue({
      contact_id: "vendor_acme",
      contact_name: "Acme Supplies Pvt Ltd",
      gst_no: "27AAPFU0939F1ZV",
    });
    zoho.createZohoBill.mockResolvedValue({
      bill_id: "bill_1",
      bill_number: "INV-221",
      total: 11800,
    });

    const text = await reply(OWNER_PHONE, { text: { body: "Yes" } });

    expect(zoho.createZohoVendor.mock.calls[0][1]).toMatchObject({
      contact_name: "Acme Supplies Pvt Ltd",
      contact_type: "vendor",
      gst_treatment: "business_gst",
      gst_no: "27AAPFU0939F1ZV",
      place_of_contact: "MH",
      contact_persons: [{ email: "billing@acme.in", is_primary_contact: true }],
    });
    expect(zoho.createZohoBill.mock.calls[0][1]).toEqual({
      vendor_id: "vendor_acme",
      bill_number: "INV-221",
      date: "2026-12-14",
      due_date: "2026-12-29",
      gst_treatment: "business_gst",
      gst_no: "27AAPFU0939F1ZV",
      source_of_supply: "MH",
      destination_of_supply: "MH",
      is_inclusive_tax: false,
      notes: `Forwarded to FinAI by ${OWNER_EMAIL}.`,
      line_items: [
        {
          account_id: "acc_office",
          description: "Printer paper",
          rate: 10000,
          quantity: 1,
          tax_id: "tax_gst18",
        },
      ],
    });
    const attached = zoho.attachToZohoBill.mock.calls[0];
    expect(attached[1]).toBe("bill_1");
    expect(attached[2]).toMatchObject({ name: "INV-221.pdf", type: "application/pdf" });
    expect(Buffer.from(attached[2].data).equals(PDF)).toBe(true);

    expect(text).toBe(
      "✅ Added bill INV-221 from Acme Supplies Pvt Ltd for ₹11,800.00 to Zoho Books, under Office Supplies. The invoice is attached.",
    );
    expect(await approval(firstApprovalId)).toMatchObject({ status: "approved" });
    const recorded = (await approval(firstApprovalId)).payload as BillPayload;
    const row = await inbound(recorded.inboundEmailId);
    expect(row).toMatchObject({ status: "recorded", detail: "Zoho bill bill_1", fileData: null });

    // A second YES finds nothing pending and goes to the assistant instead.
    runWhatsAppAgent.mockResolvedValue("Anything else?");
    await reply(OWNER_PHONE, { text: { body: "yes" } });
    expect(zoho.createZohoBill).toHaveBeenCalledTimes(1);
  });

  it("asks with the template outside the 24 hours, and discards the bill on NO", async () => {
    await db
      .delete(whatsappInboundMessages)
      .where(eq(whatsappInboundMessages.fromNumber, OWNER_PHONE));
    vi.stubEnv("WHATSAPP_BILL_TEMPLATE", "bill_received");

    // A Gmail auto-forward: the vendor is still the sender.
    readPurchaseInvoice.mockResolvedValueOnce(
      acmeInvoice({
        vendorName: "Beta Stationers",
        vendorGstin: "29ABCDE1234F1ZW",
        invoiceNumber: "B-77",
        cgst: 0,
        sgst: 0,
        igst: 1800,
      }),
    );
    const id = await receive(
      {
        from: "Beta Stationers <accounts@beta.in>",
        to: [OWNER_EMAIL],
        subject: "Invoice B-77",
        headers: {
          "X-Forwarded-For": `${OWNER_EMAIL} ${INBOX}`,
          "X-Forwarded-To": INBOX,
          From: "Beta Stationers <accounts@beta.in>",
        },
      },
      [{ filename: "B-77.pdf" }],
    );
    const row = await inbound(id);
    expect(row.status).toBe("alerted");
    const queued = await approval(row.approvalId as string);
    expect(queued.payload).toMatchObject({
      forwardedBy: OWNER_EMAIL,
      vendorEmail: "accounts@beta.in",
      interState: true,
    });

    expect(wa.sendApprovalButtons).not.toHaveBeenCalled();
    expect(wa.sendTemplateMessage.mock.calls[0][0]).toEqual({
      to: OWNER_PHONE,
      template: "bill_received",
      language: "en",
      components: [
        {
          type: "body",
          parameters: [
            { type: "text", text: "Beta Stationers" },
            { type: "text", text: "accounts@beta.in" },
            { type: "text", text: "₹11,800.00 (₹10,000.00 + GST ₹1,800.00)" },
          ],
        },
        {
          type: "button",
          sub_type: "quick_reply",
          index: "0",
          parameters: [{ type: "payload", payload: `bill_approve:${queued.id}` }],
        },
        {
          type: "button",
          sub_type: "quick_reply",
          index: "1",
          parameters: [{ type: "payload", payload: `bill_reject:${queued.id}` }],
        },
      ],
    });

    // The teammate can't answer it, even with the button id.
    const refused = await reply(TEAMMATE_PHONE, {
      type: "button",
      button: { payload: `bill_reject:${queued.id}`, text: "NO" },
    });
    expect(refused).toMatch(/not set up to add bills/);
    expect((await approval(queued.id)).status).toBe("pending");

    const text = await reply(OWNER_PHONE, {
      type: "button",
      button: { payload: `bill_reject:${queued.id}`, text: "NO" },
    });
    expect(text).toBe(
      "❌ Discarded the invoice from Beta Stationers. Nothing was added to your books.",
    );
    expect((await approval(queued.id)).status).toBe("rejected");
    expect(await inbound(id)).toMatchObject({ status: "discarded", fileData: null });
    expect(zoho.createZohoBill).not.toHaveBeenCalled();
  });

  it("won't add a foreign-currency invoice by itself", async () => {
    readPurchaseInvoice.mockResolvedValueOnce(
      acmeInvoice({ invoiceNumber: "US-1", currency: "USD" }),
    );
    const id = await receive({ from: OWNER_EMAIL, text: GMAIL_FORWARD }, [{}]);
    expect(await inbound(id)).toMatchObject({ status: "needs_manual" });
    const queued = await db.select().from(approvalQueue).where(eq(approvalQueue.orgId, ORG));
    expect(queued.map((q) => (q.payload as BillPayload).invoice.invoiceNumber)).not.toContain(
      "US-1",
    );
  });

  it("accepts a forward from an allowed vendor domain, and notes an email with no invoice", async () => {
    readPurchaseInvoice.mockResolvedValueOnce({ ...acmeInvoice(), isInvoice: false });
    const id = await receive(
      { from: "Acme Accounts <ar@acme-accounts.in>", subject: "Statement" },
      [{ filename: "statement.pdf" }],
    );
    expect(await inbound(id)).toMatchObject({
      status: "no_invoice",
      detail: "no invoice in the attachments or text",
    });
  });

  it("shows the Gmail forwarding code when a member sets up auto-forwarding", async () => {
    const id = await receive({
      from: "Gmail Team <forwarding-noreply@google.com>",
      subject: `(#418293746) Gmail Forwarding Confirmation - Receive Mail from ${OWNER_EMAIL}`,
      text: `${OWNER_EMAIL} has requested to automatically forward mail to your email address ${INBOX}.`,
    });
    expect(await inbound(id)).toMatchObject({
      status: "forwarding_code",
      detail: `Gmail forwarding from ${OWNER_EMAIL}: code 418293746`,
    });
    expect(readPurchaseInvoice).not.toHaveBeenCalled();
  });

  it("says so in Settings when WhatsApp refuses the alert, and keeps the bill for Approvals", async () => {
    readPurchaseInvoice.mockResolvedValueOnce(acmeInvoice({ invoiceNumber: "INV-300" }));
    wa.sendApprovalButtons.mockRejectedValueOnce(new Error("WhatsApp: outside the 24 hours"));
    const id = await receive({ from: OWNER_EMAIL, text: GMAIL_FORWARD }, [{}]);
    const row = await inbound(id);
    expect(row).toMatchObject({
      status: "alerted",
      detail: "WhatsApp didn't take the alert; see Approvals",
    });
    expect((await approval(row.approvalId as string)).status).toBe("pending");
  });
});
