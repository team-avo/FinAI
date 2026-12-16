import { pgTable, text, timestamp, varchar } from "drizzle-orm/pg-core";
import { users } from "./users";

/**
 * The FinAI team's super admins: people who can open the /admin portal and see
 * every company's sign-up. Kept apart from org roles, which only cover a
 * customer's own books. Granted and revoked with `pnpm admin:grant`.
 *
 * Access is tied to the account, not an email address, because anyone can
 * create a FinAI account with any email.
 */
export const platformAdmins = pgTable("platform_admins", {
  userId: text("user_id")
    .primaryKey()
    .references(() => users.id, { onDelete: "cascade" }),
  /** Free text: who granted it, as given to the grant script. */
  grantedBy: varchar("granted_by", { length: 255 }),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export type PlatformAdmin = typeof platformAdmins.$inferSelect;
