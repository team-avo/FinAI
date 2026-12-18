import { index, pgTable, text, timestamp, uniqueIndex, varchar } from "drizzle-orm/pg-core";
import { createId } from "@/lib/db/utils";
import { organizations } from "./orgs";
import { users } from "./users";

/**
 * A member's Gmail, connected in Settings → Integrations so FinAI can find
 * vendor invoices in it without anyone forwarding them. Read-only access
 * (gmail.readonly). FinAI opens only emails that look like bills; the rest of
 * the inbox is never read. See src/lib/gmail/.
 */
export const gmailConnections = pgTable(
  "gmail_connections",
  {
    id: text("id").primaryKey().$defaultFn(createId),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** The Gmail address, lowercase. */
    email: varchar("email", { length: 320 }).notNull(),
    /** Google's refresh token, encrypted (src/lib/secret-box.ts). */
    refreshTokenSealed: text("refresh_token_sealed").notNull(),
    /** active, or reconnect when Google stopped accepting the token. */
    status: varchar("status", { length: 32 }).notNull().default("active"),
    /** Emails received before this are left alone: no old bills on connecting. */
    scanFrom: timestamp("scan_from").notNull().defaultNow(),
    lastScanAt: timestamp("last_scan_at"),
    lastError: text("last_error"),
    /** When Gmail stops notifying FinAI of new email, unless renewed (7 days at most). */
    watchExpiresAt: timestamp("watch_expires_at"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("gmail_connections_org_user_idx").on(t.orgId, t.userId),
    index("gmail_connections_email_idx").on(t.email),
  ],
);

export type GmailConnection = typeof gmailConnections.$inferSelect;
