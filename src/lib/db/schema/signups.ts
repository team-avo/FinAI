import { index, pgEnum, pgTable, text, timestamp, varchar } from "drizzle-orm/pg-core";
import { createId } from "@/lib/db/utils";
import { invites } from "./invites";
import { organizations } from "./orgs";
import { users } from "./users";

export const signupPlanEnum = pgEnum("signup_plan", ["basic", "pro", "exclusive"]);
export const signupStatusEnum = pgEnum("signup_status", [
  "new",
  "contacted",
  "approved",
  "rejected",
]);

/**
 * A company that asked to join FinAI from the landing page's sign-up form.
 * Nothing is provisioned until the FinAI team approves it in the admin portal;
 * approving creates the company's organization and an owner invite, linked
 * here, and emails the contact a link to set their password.
 */
export const signupRequests = pgTable(
  "signup_requests",
  {
    id: text("id").primaryKey().$defaultFn(createId),
    plan: signupPlanEnum("plan").notNull(),
    status: signupStatusEnum("status").notNull().default("new"),

    companyName: varchar("company_name", { length: 200 }).notNull(),
    businessType: varchar("business_type", { length: 60 }).notNull(),
    industry: varchar("industry", { length: 120 }),
    gstin: varchar("gstin", { length: 15 }),
    pan: varchar("pan", { length: 10 }),
    turnover: varchar("turnover", { length: 60 }),

    contactName: varchar("contact_name", { length: 120 }).notNull(),
    contactRole: varchar("contact_role", { length: 120 }),
    email: varchar("email", { length: 255 }).notNull(),
    /** E.164, e.g. +919876543210. */
    phone: varchar("phone", { length: 16 }).notNull(),

    address: text("address").notNull(),
    city: varchar("city", { length: 100 }).notNull(),
    state: varchar("state", { length: 100 }).notNull(),
    pincode: varchar("pincode", { length: 6 }).notNull(),

    accountingSoftware: varchar("accounting_software", { length: 60 }).notNull(),
    teamSize: varchar("team_size", { length: 40 }),
    invoicesPerMonth: varchar("invoices_per_month", { length: 40 }),

    /** When they ticked "I'm authorised to sign up this company…". */
    consentAt: timestamp("consent_at").notNull(),
    /** Last status change in the admin portal, and who made it. */
    statusChangedAt: timestamp("status_changed_at"),
    statusChangedBy: text("status_changed_by").references(() => users.id, {
      onDelete: "set null",
    }),
    /** Set on approval: the company's organization and the owner's invite. */
    orgId: text("org_id").references(() => organizations.id, { onDelete: "set null" }),
    inviteId: text("invite_id").references(() => invites.id, { onDelete: "set null" }),
    /** When the approval email last went out (null if it couldn't be sent). */
    inviteEmailedAt: timestamp("invite_emailed_at"),
    /** Keyed hash of the sender's IP, used only to limit repeat submissions. */
    ipHash: varchar("ip_hash", { length: 64 }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("signup_requests_created_idx").on(t.createdAt),
    index("signup_requests_status_idx").on(t.status, t.createdAt),
    index("signup_requests_email_idx").on(t.email),
    index("signup_requests_ip_idx").on(t.ipHash, t.createdAt),
  ],
);

export type SignupRequest = typeof signupRequests.$inferSelect;
export type NewSignupRequest = typeof signupRequests.$inferInsert;
