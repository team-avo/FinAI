import { boolean, index, pgTable, text, timestamp, varchar } from "drizzle-orm/pg-core";
import { createId } from "@/lib/db/utils";
import { organizations } from "./orgs";
import { users } from "./users";

/**
 * Which company a WhatsApp number talks to. FinAI has one shared WhatsApp
 * number, so every incoming message is routed by the sender's number: no row
 * here, no access to anyone's books.
 *
 * A number belongs to one org at most (`phone` is unique). Letting one number
 * talk to several companies would need a way to pick the company in the chat,
 * which isn't built.
 */
export const whatsappLinks = pgTable(
  "whatsapp_links",
  {
    id: text("id").primaryKey().$defaultFn(createId),
    /** E.164, e.g. "+919812345678". */
    phone: varchar("phone", { length: 16 }).notNull().unique(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** The FinAI member who owns this number, when known. */
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    /** May draft Zoho invoices, add clients and read the bank P&L by chat. */
    canInvoice: boolean("can_invoice").notNull().default(false),
    linkedAt: timestamp("linked_at").notNull().defaultNow(),
    /** Who made the link: the user id that created the join code, or "script:…". */
    linkedBy: text("linked_by"),
    /**
     * When the daily summary comes, as "HH:MM" India time on the half hour.
     * Null means the default (src/lib/settings/summary-time.ts). Only numbers
     * with full access get the summary.
     */
    summaryTime: varchar("summary_time", { length: 5 }),
    /** The number turned the daily summary off. */
    summaryOff: boolean("summary_off").notNull().default(false),
    /** India date ("YYYY-MM-DD") of the last daily summary, so one goes out a day. */
    summarySentOn: varchar("summary_sent_on", { length: 10 }),
  },
  (t) => [index("whatsapp_links_org_idx").on(t.orgId)],
);

/**
 * One-time codes that link a WhatsApp number to an org. Settings shows a wa.me
 * link that pre-fills a message with the code; sending it from a phone proves
 * the sender owns that number. Each code works once and expires after a day.
 */
export const whatsappJoinCodes = pgTable(
  "whatsapp_join_codes",
  {
    id: text("id").primaryKey().$defaultFn(createId),
    code: varchar("code", { length: 16 }).notNull().unique(),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** The member the code is for, when known; copied onto the link. */
    userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
    canInvoice: boolean("can_invoice").notNull().default(false),
    createdBy: text("created_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    expiresAt: timestamp("expires_at").notNull(),
    usedAt: timestamp("used_at"),
    /** E.164 of the number that used the code. */
    usedByPhone: varchar("used_by_phone", { length: 16 }),
  },
  (t) => [index("whatsapp_join_codes_org_idx").on(t.orgId)],
);

export type WhatsAppLink = typeof whatsappLinks.$inferSelect;
export type WhatsAppJoinCode = typeof whatsappJoinCodes.$inferSelect;
