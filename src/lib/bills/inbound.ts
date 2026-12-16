import { and, eq, inArray } from "drizzle-orm";
import { enqueueApproval } from "@/lib/approvals/enqueue";
import { db } from "@/lib/db/client";
import {
  approvalQueue,
  billInboxes,
  billInboxSenders,
  inboundBillEmails,
  memberships,
  organizations,
  users,
} from "@/lib/db/schema";
import {
  downloadAttachment,
  getReceivedEmail,
  listReceivedAttachments,
  type ReceivedAttachment,
  type ReceivedEmailEvent,
} from "@/lib/email/inbound";
import { logActivity } from "@/lib/trpc/routers/activity";
import { findConnectionForUserOrg } from "@/lib/zoho/auth";
import { listZohoAccounts } from "@/lib/zoho/bills";
import {
  forwarderCandidates,
  gmailForwardingConfirmation,
  htmlToText,
  inboxDomain,
  inboxLocalParts,
  lowerHeaders,
  originalSender,
  parseAddress,
  recipientCandidates,
  senderAllowed,
} from "./email";
import { checkPurchaseInvoice, normaliseInvoice, type PurchaseInvoice } from "./invoice";
import { billRecipients, sendBillAlert, sendBillNote } from "./notify";
import { amountLabel, type BillPayload, vendorLabel } from "./payload";
import { isReadableInvoiceFile, readPurchaseInvoice } from "./read-invoice";

/**
 * A vendor invoice forwarded to a company's bills address:
 *
 *   1. the address (To, or where an auto-forward was delivered) picks the company;
 *   2. the forwarder must be a member or an allowed sender of that company;
 *   3. the vendor is the forwarded message's sender (or the sender itself on
 *      an auto-forward);
 *   4. Claude reads the attached PDF or photo (or the email text), and the GST
 *      maths is checked in code;
 *   5. it's queued as a `bill_record` approval and the company's WhatsApp gets a
 *      YES / NO. On YES it's recorded in Zoho as a bill (./record).
 *
 * The webhook has already claimed the email's id in inbound_bill_emails, so a
 * delivery Resend repeats is never handled twice.
 */

/** Zoho takes attachments up to 10 MB; Claude reads PDFs up to 32 MB. */
const MAX_FILE_BYTES = 10 * 1024 * 1024;
/** Small inline images are logos and signatures, not invoices. */
const MIN_IMAGE_BYTES = 20 * 1024;
/** How many attachments to try before deciding there's no invoice. */
const MAX_TRIES = 3;

async function setStatus(id: string, status: string, detail?: string, orgId?: string) {
  await db
    .update(inboundBillEmails)
    .set({ status, detail: detail ?? null, ...(orgId ? { orgId } : {}) })
    .where(eq(inboundBillEmails.id, id));
}

function fileType(a: ReceivedAttachment): string {
  const type = a.contentType.split(";")[0].trim().toLowerCase();
  if (type === "application/octet-stream" && a.filename?.toLowerCase().endsWith(".pdf")) {
    return "application/pdf";
  }
  return type;
}

/** Attachments that could be the invoice: PDFs first, then real photos. */
export function invoiceCandidates(attachments: ReceivedAttachment[]): ReceivedAttachment[] {
  const usable = attachments.filter((a) => isReadableInvoiceFile(fileType(a)));
  const pdfs = usable.filter((a) => fileType(a) === "application/pdf");
  const images = usable.filter(
    (a) =>
      fileType(a) !== "application/pdf" && a.disposition !== "inline" && a.size >= MIN_IMAGE_BYTES,
  );
  return [...pdfs, ...images];
}

/** Members' login emails and the extra allowed senders, as sender rules. */
async function allowedSenders(orgId: string) {
  const [members, rules] = await Promise.all([
    db
      .select({ userId: users.id, email: users.email })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(eq(memberships.orgId, orgId)),
    db
      .select({ pattern: billInboxSenders.pattern })
      .from(billInboxSenders)
      .where(eq(billInboxSenders.orgId, orgId)),
  ]);
  return {
    members: members.map((m) => ({ userId: m.userId, email: m.email.toLowerCase() })),
    patterns: [...members.map((m) => m.email.toLowerCase()), ...rules.map((r) => r.pattern)],
  };
}

const invoiceKey = (s: string | null) => (s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** An earlier forward of the same invoice that wasn't discarded, if any. */
async function findDuplicate(orgId: string, inv: PurchaseInvoice) {
  if (!inv.invoiceNumber) return null;
  const rows = await db
    .select()
    .from(approvalQueue)
    .where(
      and(
        eq(approvalQueue.orgId, orgId),
        eq(approvalQueue.type, "bill_record"),
        inArray(approvalQueue.status, ["pending", "approved", "edited"]),
      ),
    );
  return (
    rows.find((r) => {
      const prior = (r.payload as Partial<BillPayload>).invoice;
      if (!prior || invoiceKey(prior.invoiceNumber) !== invoiceKey(inv.invoiceNumber)) return false;
      return inv.vendorGstin && prior.vendorGstin
        ? prior.vendorGstin === inv.vendorGstin
        : invoiceKey(prior.vendorName) === invoiceKey(inv.vendorName);
    }) ?? null
  );
}

export async function handleInboundBillEmail(event: ReceivedEmailEvent): Promise<void> {
  try {
    await handle(event);
  } catch (err) {
    console.error("[bills] couldn't handle a forwarded email:", err);
    await setStatus(
      event.email_id,
      "failed",
      err instanceof Error ? err.message : String(err),
    ).catch(() => {});
  }
}

async function handle(event: ReceivedEmailEvent): Promise<void> {
  const domain = inboxDomain();
  if (!domain) {
    await setStatus(event.email_id, "unknown_inbox", "BILL_INBOX_DOMAIN isn't set");
    return;
  }

  const email = await getReceivedEmail(event.email_id);
  const headers = lowerHeaders(email.headers);
  const addressedTo = recipientCandidates(
    [event.to, event.cc, event.bcc, event.received_for, email.to, email.cc, email.bcc],
    headers,
  );
  const localParts = inboxLocalParts(addressedTo, domain);
  const [inbox] = localParts.length
    ? await db
        .select({ orgId: billInboxes.orgId })
        .from(billInboxes)
        .where(inArray(billInboxes.localPart, localParts))
        .limit(1)
    : [];
  if (!inbox) {
    await setStatus(email.id, "unknown_inbox", `Sent to ${addressedTo.join(", ") || "no address"}`);
    return;
  }
  const { orgId } = inbox;
  const text = email.text ?? (email.html ? htmlToText(email.html) : "");
  const allowed = await allowedSenders(orgId);

  // Gmail checks a new forwarding address with a code; show it to the company.
  const confirmation = gmailForwardingConfirmation(email.from, email.subject, text);
  if (confirmation) {
    if (!confirmation.requester || !senderAllowed(confirmation.requester, allowed.patterns)) {
      await setStatus(
        email.id,
        "sender_not_allowed",
        `Gmail forwarding request from ${confirmation.requester ?? "an unknown account"}`,
        orgId,
      );
      return;
    }
    await setStatus(
      email.id,
      "forwarding_code",
      `Gmail forwarding from ${confirmation.requester}: code ${confirmation.code}`,
      orgId,
    );
    for (const to of await billRecipients(orgId, null)) {
      await sendBillNote(
        to,
        `Gmail asks to confirm forwarding from ${confirmation.requester} to your FinAI bills address. Confirmation code: ${confirmation.code}\nEnter it in Gmail → Settings → Forwarding and POP/IMAP.`,
      );
    }
    return;
  }

  const forwardedBy = forwarderCandidates(email.from, headers).find((e) =>
    senderAllowed(e, allowed.patterns),
  );
  if (!forwardedBy) {
    await setStatus(email.id, "sender_not_allowed", `From ${email.from}`, orgId);
    return;
  }
  const forwarderUserId = allowed.members.find((m) => m.email === forwardedBy)?.userId ?? null;
  const recipients = await billRecipients(orgId, forwarderUserId);

  // An auto-forward keeps the vendor as the sender; a manual one quotes them.
  // A sender who isn't a member (an allowed vendor domain) is the vendor.
  const autoForwarded = parseAddress(email.from)?.email !== forwardedBy;
  const vendor = autoForwarded
    ? (parseAddress(headers.from) ?? parseAddress(email.from))
    : (originalSender(text) ??
      (forwarderUserId ? null : (parseAddress(headers.from) ?? parseAddress(email.from))));
  const emailContext = [
    `Subject: ${email.subject}`,
    vendor
      ? `Original sender: ${vendor.name ? `${vendor.name} <${vendor.email}>` : vendor.email}`
      : "",
  ]
    .filter(Boolean)
    .join("\n");

  // Let Claude pick from the company's real expense accounts, when Zoho is connected.
  let expenseAccounts: string[] | undefined;
  const conn = await findConnectionForUserOrg(forwarderUserId, orgId);
  if (conn) {
    expenseAccounts = await listZohoAccounts(conn)
      .then((accounts) =>
        accounts
          .filter((a) =>
            ["expense", "cost_of_goods_sold", "other_expense"].includes(a.account_type),
          )
          .map((a) => a.account_name),
      )
      .catch(() => undefined);
  }

  let invoice: PurchaseInvoice | null = null;
  let file: { data: Buffer; name: string; type: string } | null = null;
  const tooBig: string[] = [];
  const candidates = invoiceCandidates(await listReceivedAttachments(email.id));
  for (const a of candidates.slice(0, MAX_TRIES)) {
    if (a.size > MAX_FILE_BYTES) {
      tooBig.push(a.filename ?? "an attachment");
      continue;
    }
    const data = await downloadAttachment(a);
    const type = fileType(a);
    const read = await readPurchaseInvoice({ file: { data, type }, emailContext, expenseAccounts });
    if (read.isInvoice) {
      invoice = read;
      file = {
        data,
        type,
        name: a.filename ?? (type === "application/pdf" ? "invoice.pdf" : "invoice"),
      };
      break;
    }
  }
  if (!invoice && candidates.length === 0 && text.trim().length > 80) {
    const read = await readPurchaseInvoice({
      emailContext: `${emailContext}\n\n${text}`,
      expenseAccounts,
    });
    if (read.isInvoice) invoice = read;
  }

  if (!invoice) {
    const why = tooBig.length
      ? `${tooBig.join(", ")} is over 10 MB`
      : "no invoice in the attachments or text";
    await setStatus(email.id, "no_invoice", why, orgId);
    const note = tooBig.length
      ? `I got "${email.subject}" from ${forwardedBy}, but ${why}, so I couldn't read it.`
      : `I got "${email.subject}" from ${forwardedBy}, but couldn't find an invoice in it. Forward the email with the invoice PDF attached.`;
    for (const to of recipients) await sendBillNote(to, note);
    return;
  }

  invoice = normaliseInvoice(invoice);
  const [org] = await db
    .select({
      gstin: organizations.gstin,
      stateCode: organizations.stateCode,
      state: organizations.state,
    })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .limit(1);
  const check = checkPurchaseInvoice(invoice, {
    gstin: org?.gstin,
    state: org?.stateCode ?? org?.state,
  });
  const vendorEmail = vendor?.email ?? invoice.vendorEmail?.toLowerCase() ?? null;
  const label = `${vendorLabel(invoice)}${invoice.invoiceNumber ? ` (invoice ${invoice.invoiceNumber})` : ""}`;

  const duplicate = await findDuplicate(orgId, invoice);
  if (duplicate) {
    await setStatus(email.id, "duplicate", `Same as approval ${duplicate.id}`, orgId);
    // Name it as first read: that's what the earlier alert showed.
    const prior = (duplicate.payload as BillPayload).invoice;
    const priorLabel = `${vendorLabel(prior)} (invoice ${prior.invoiceNumber})`;
    for (const to of recipients) {
      await sendBillNote(
        to,
        `I already have ${priorLabel}, so I skipped the copy ${forwardedBy} just forwarded.`,
      );
    }
    return;
  }

  if (check.blocking.length) {
    await setStatus(email.id, "needs_manual", check.blocking.join(" "), orgId);
    for (const to of recipients) {
      await sendBillNote(
        to,
        `🧾 Invoice from ${label} for ${amountLabel(invoice)}, forwarded by ${forwardedBy}. I can't add it by myself: ${check.blocking.join(" ")}`,
      );
    }
    return;
  }

  const payload: BillPayload = {
    inboundEmailId: email.id,
    forwardedBy,
    vendorEmail,
    notifiedNumbers: recipients,
    fileName: file?.name ?? null,
    invoice,
    warnings: check.warnings,
    interState: check.interState,
  };
  const approval = await enqueueApproval({
    orgId,
    type: "bill_record",
    sourceChannel: "email",
    payload,
    confidence: check.warnings.length ? 60 : 90,
  });
  await db
    .update(inboundBillEmails)
    .set({
      orgId,
      status: "alerted",
      approvalId: approval.id,
      detail: recipients.length ? null : "No WhatsApp number with full access; see Approvals",
      fileName: file?.name ?? null,
      fileType: file?.type ?? null,
      fileData: file?.data ?? null,
    })
    .where(eq(inboundBillEmails.id, email.id));

  const sent: string[] = [];
  for (const to of recipients) {
    try {
      sent.push(await sendBillAlert({ to, approvalId: approval.id, payload, file }));
    } catch (err) {
      console.error("[bills] couldn't send a WhatsApp alert:", err);
    }
  }
  if (recipients.length && !sent.length) {
    // Usually outside Meta's 24 hours with no WHATSAPP_BILL_TEMPLATE set.
    await setStatus(email.id, "alerted", "WhatsApp didn't take the alert; see Approvals", orgId);
  }
  logActivity({
    orgId,
    actor: "email",
    action: "bill:received",
    entityType: "approval",
    entityRef: approval.id,
    input: { forwardedBy, vendorEmail, subject: email.subject },
    output: {
      vendor: invoice.vendorName,
      invoiceNumber: invoice.invoiceNumber,
      total: invoice.total,
      warnings: check.warnings.length,
      alerts: sent,
    },
  }).catch(() => {});
}
