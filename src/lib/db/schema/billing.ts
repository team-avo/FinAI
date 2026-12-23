import {
  index,
  numeric,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";
import { createId } from "@/lib/db/utils";
import { organizations } from "./orgs";
import { signupPlanEnum } from "./plans";

export const customerPaymentStatusEnum = pgEnum("customer_payment_status", [
  "paid",
  "refunded",
  "failed",
]);

/**
 * Money a company paid FinAI for its plan: one row per payment. The payment
 * gateway's webhook writes these once it's connected; until the first row
 * exists, the super-admin reports show revenue as "₹XX". Only "paid" rows
 * count as revenue.
 */
export const customerPayments = pgTable(
  "customer_payments",
  {
    id: text("id").primaryKey().$defaultFn(createId),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** In rupees (or `currency`), with paise. */
    amount: numeric("amount", { precision: 15, scale: 2 }).notNull(),
    currency: varchar("currency", { length: 3 }).notNull().default("INR"),
    status: customerPaymentStatusEnum("status").notNull().default("paid"),
    /** The plan this payment was for. */
    plan: signupPlanEnum("plan"),
    paidAt: timestamp("paid_at").notNull(),
    /** Where the money came through, e.g. "razorpay" or "bank_transfer". */
    provider: varchar("provider", { length: 40 }).notNull(),
    /** The provider's payment id, so a webhook delivered twice adds one row. */
    providerRef: varchar("provider_ref", { length: 120 }),
    note: text("note"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("customer_payments_org_paid_idx").on(t.orgId, t.paidAt),
    index("customer_payments_paid_idx").on(t.paidAt),
    uniqueIndex("customer_payments_provider_ref_idx").on(t.provider, t.providerRef),
  ],
);

export type CustomerPayment = typeof customerPayments.$inferSelect;
export type NewCustomerPayment = typeof customerPayments.$inferInsert;
