import { integer, jsonb, pgTable, text, timestamp, varchar } from "drizzle-orm/pg-core";
import { createId } from "@/lib/db/utils";
import { signupPlanEnum } from "./plans";

export const organizations = pgTable("organizations", {
  id: text("id").primaryKey().$defaultFn(createId),
  name: varchar("name", { length: 255 }).notNull(),
  gstin: varchar("gstin", { length: 15 }),
  pan: varchar("pan", { length: 10 }),
  address: text("address"),
  city: varchar("city", { length: 100 }),
  state: varchar("state", { length: 100 }),
  stateCode: varchar("state_code", { length: 2 }),
  pincode: varchar("pincode", { length: 6 }),
  phone: varchar("phone", { length: 15 }),
  email: varchar("email", { length: 255 }),
  logoUrl: text("logo_url"),
  currency: varchar("currency", { length: 3 }).notNull().default("INR"),
  fiscalYearStart: varchar("fiscal_year_start", { length: 5 }).notNull().default("04-01"),
  /**
   * The GST rates (in percent) the company charges on its sales, chosen in
   * Settings → Tax Rates. Null until someone answers. See src/lib/gst-rates.ts.
   */
  gstRates: jsonb("gst_rates").$type<number[]>(),
  /**
   * The company's FinAI plan. Set from the sign-up when it's approved, and by
   * the FinAI team in the super-admin portal. Null for companies made before
   * plans were stored here: their sign-up's plan applies (see companyPlan).
   */
  plan: signupPlanEnum("plan"),
  /**
   * Expense approval limit in whole rupees: bills and expenses that total less
   * than this are recorded without asking; this much or more waits for a yes.
   * 0 means every bill waits for a yes. Null until someone picks one, which
   * means the default (src/lib/settings/approval-limit.ts). Client invoices
   * always wait for a yes, whatever this says.
   */
  approvalLimit: integer("approval_limit"),
  /**
   * Where the company keeps its books: "zoho" (Zoho Books), "tally" (TallyPrime,
   * fed from FinAI's own books by import file) or "finai" (FinAI's books only).
   * Null for companies that haven't chosen: Zoho Books when connected, else FinAI.
   */
  booksSystem: varchar("books_system", { length: 10 }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export type Organization = typeof organizations.$inferSelect;
export type NewOrganization = typeof organizations.$inferInsert;
