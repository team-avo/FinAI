import {
  customType,
  index,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";
import { createId } from "@/lib/db/utils";
import { organizations } from "./orgs";
import { users } from "./users";

/**
 * Purchase invoices forwarded by email. Each company gets its own address
 * (`<localPart>@<BILL_INBOX_DOMAIN>`); a vendor invoice forwarded there is read,
 * sent to the company's WhatsApp for a YES / NO, and on YES recorded in Zoho
 * Books as a bill. See src/lib/bills/.
 */

const bytea = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "bytea",
});

/** One forwarding address per company. */
export const billInboxes = pgTable("bill_inboxes", {
  id: text("id").primaryKey().$defaultFn(createId),
  orgId: text("org_id")
    .notNull()
    .unique()
    .references(() => organizations.id, { onDelete: "cascade" }),
  /** The part before the @, e.g. "advertout-k7m2". Lowercase. */
  localPart: varchar("local_part", { length: 64 }).notNull().unique(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

/**
 * Who may forward invoices to a company's address, besides its own members
 * (a member's login email is always allowed). Either a full address
 * ("accounts@gmail.com") or a whole domain ("@acme.in"). Lowercase.
 */
export const billInboxSenders = pgTable(
  "bill_inbox_senders",
  {
    id: text("id").primaryKey().$defaultFn(createId),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    pattern: varchar("pattern", { length: 320 }).notNull(),
    addedBy: text("added_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("bill_inbox_senders_org_pattern_idx").on(t.orgId, t.pattern)],
);

/**
 * Every email that reached a bills address, and what happened to it. The id is
 * Resend's email id, so a webhook delivered twice is acted on once.
 *
 * The invoice file is kept only until someone answers YES or NO, then cleared.
 */
export const inboundBillEmails = pgTable(
  "inbound_bill_emails",
  {
    id: varchar("id", { length: 64 }).primaryKey(),
    /** Null when the address matched no company. */
    orgId: text("org_id").references(() => organizations.id, { onDelete: "cascade" }),
    /** The envelope sender Resend reports (the forwarder, or the vendor on an auto-forward). */
    fromAddress: varchar("from_address", { length: 320 }).notNull(),
    subject: text("subject"),
    /**
     * received → alerted → recorded / discarded, or where it stopped:
     * duplicate, needs_manual (FinAI won't add it by itself), no_invoice,
     * sender_not_allowed, unknown_inbox, forwarding_code (a Gmail code), failed.
     */
    status: varchar("status", { length: 32 }).notNull().default("received"),
    /** A short explanation for the status, for support. */
    detail: text("detail"),
    approvalId: text("approval_id"),
    fileName: varchar("file_name", { length: 255 }),
    fileType: varchar("file_type", { length: 100 }),
    fileData: bytea("file_data"),
    receivedAt: timestamp("received_at").notNull().defaultNow(),
  },
  (t) => [index("inbound_bill_emails_org_idx").on(t.orgId, t.receivedAt)],
);

export type BillInbox = typeof billInboxes.$inferSelect;
export type BillInboxSender = typeof billInboxSenders.$inferSelect;
export type InboundBillEmail = typeof inboundBillEmails.$inferSelect;
