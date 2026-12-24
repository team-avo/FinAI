import {
  boolean,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";
import { createId } from "@/lib/db/utils";
import { organizations } from "./orgs";
import { signupPlanEnum } from "./plans";
import { users } from "./users";

/**
 * A six-digit code sent on WhatsApp, for signing up (proves the person owns
 * the number) or for signing in to an existing account. Only a keyed hash of
 * the code is kept.
 */
export const whatsappCodes = pgTable(
  "whatsapp_codes",
  {
    id: text("id").primaryKey().$defaultFn(createId),
    /** "signup" or "signin". */
    purpose: varchar("purpose", { length: 10 }).notNull(),
    /** E.164, e.g. "+919876543210". */
    phone: varchar("phone", { length: 16 }).notNull(),
    codeHash: varchar("code_hash", { length: 64 }).notNull(),
    /** What the person typed on the first sign-up step. */
    name: varchar("name", { length: 120 }),
    email: varchar("email", { length: 255 }),
    plan: signupPlanEnum("plan"),
    /** For sign-in: the account the code opens. */
    userId: text("user_id").references(() => users.id, { onDelete: "cascade" }),
    /** Wrong codes typed for this code. */
    attempts: integer("attempts").notNull().default(0),
    lastAttemptAt: timestamp("last_attempt_at"),
    /** WhatsApp's id for the message, to match the delivery receipt. */
    messageId: varchar("message_id", { length: 128 }),
    /** Set when WhatsApp couldn't deliver it, e.g. "not_on_whatsapp". */
    deliveryError: varchar("delivery_error", { length: 40 }),
    /** Keyed hash of the sender's IP, used only to limit repeat requests. */
    ipHash: varchar("ip_hash", { length: 64 }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    expiresAt: timestamp("expires_at").notNull(),
    usedAt: timestamp("used_at"),
  },
  (t) => [
    index("whatsapp_codes_phone_idx").on(t.phone, t.createdAt),
    index("whatsapp_codes_ip_idx").on(t.ipHash, t.createdAt),
    index("whatsapp_codes_message_idx").on(t.messageId),
  ],
);

/**
 * A company that signed itself up on pency.ai/signup. The row is made when the
 * owner confirms their WhatsApp number and `completedAt` is set when they set a
 * password. Companies the team approved the old way have no row.
 */
export const orgSignups = pgTable("org_signups", {
  orgId: text("org_id")
    .primaryKey()
    .references(() => organizations.id, { onDelete: "cascade" }),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  /** Where they are: "business", "software" or "password". */
  step: varchar("step", { length: 20 }).notNull().default("business"),
  /** They chose "I'll do this later" for their accounting software. */
  softwareSkipped: boolean("software_skipped").notNull().default(false),
  /** How the business details were given: "lookup", "typed" (GSTIN) or "pan". */
  detailsSource: varchar("details_source", { length: 10 }),
  /** They hid the "Next steps" card on Home. */
  nextStepsHiddenAt: timestamp("next_steps_hidden_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  completedAt: timestamp("completed_at"),
});

/**
 * Someone signing up asked to join a business that is already on pency.ai.
 * Kept so the owner is told once, not every time the button is pressed.
 */
export const joinRequests = pgTable(
  "join_requests",
  {
    id: text("id").primaryKey().$defaultFn(createId),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    requesterUserId: text("requester_user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("join_requests_org_requester_idx").on(t.orgId, t.requesterUserId)],
);

export type WhatsAppCode = typeof whatsappCodes.$inferSelect;
export type OrgSignup = typeof orgSignups.$inferSelect;
