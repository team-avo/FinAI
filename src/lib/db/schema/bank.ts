import {
  boolean,
  customType,
  date,
  index,
  integer,
  jsonb,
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

export const bankProviderEnum = pgEnum("bank_provider", ["sandbox", "aa"]);

/**
 * A connected bank account and its latest balance. Today the balance is pulled
 * from a sandbox provider; a real Account Aggregator (Finvu/Setu) connection
 * slots in behind the same `BankProvider` interface and writes the same row.
 * This is what turns the cash-flow forecast from an estimate into a real
 * balance projection.
 */
export const bankAccounts = pgTable("bank_accounts", {
  id: text("id").primaryKey().$defaultFn(createId),
  orgId: text("org_id")
    .notNull()
    .references(() => organizations.id, { onDelete: "cascade" }),
  provider: bankProviderEnum("provider").notNull().default("sandbox"),
  displayName: varchar("display_name", { length: 120 }).notNull(),
  balance: numeric("balance", { precision: 15, scale: 2 }).notNull().default("0"),
  asOf: timestamp("as_of").notNull().defaultNow(),
  connected: boolean("connected").notNull().default(true),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const bankTxDirectionEnum = pgEnum("bank_tx_direction", ["in", "out"]);

/**
 * A copy of one bank-account transaction from the org's Zoho Books, as the
 * bank feed brought it in (or as someone added it in Zoho). The daily bank
 * sync mirrors Zoho for a date window: it adds new rows, updates the ones whose
 * category changed in Zoho, and removes the ones Zoho no longer has. The P&L is
 * worked out from these rows.
 */
export const bankTransactions = pgTable(
  "bank_transactions",
  {
    id: text("id").primaryKey().$defaultFn(createId),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    zohoTransactionId: varchar("zoho_transaction_id", { length: 32 }).notNull(),
    zohoAccountId: varchar("zoho_account_id", { length: 32 }).notNull(),
    accountName: varchar("account_name", { length: 255 }).notNull(),
    date: date("date", { mode: "string" }).notNull(),
    /** Always positive; `direction` says which way the money went. */
    amount: numeric("amount", { precision: 15, scale: 2 }).notNull(),
    direction: bankTxDirectionEnum("direction").notNull(),
    /** Zoho's status: uncategorized | categorized | matched | manually_added | excluded. */
    zohoStatus: varchar("zoho_status", { length: 32 }).notNull(),
    /** Zoho's transaction type, e.g. deposit, expense, customer_payment, transfer_fund. */
    transactionType: varchar("transaction_type", { length: 48 }),
    /** The account Zoho filed it under (e.g. "Office Supplies"), once categorised. */
    category: varchar("category", { length: 255 }),
    payee: varchar("payee", { length: 255 }),
    description: text("description"),
    referenceNumber: varchar("reference_number", { length: 120 }),
    syncedAt: timestamp("synced_at").notNull().defaultNow(),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("bank_transactions_org_zoho_idx").on(t.orgId, t.zohoTransactionId),
    index("bank_transactions_org_date_idx").on(t.orgId, t.date),
  ],
);

/** One bank or card account as Zoho described it at the last sync. */
export interface BankBalance {
  accountId: string;
  name: string;
  /** Zoho's book balance: only transactions categorised in Zoho. */
  balance: number;
  /** What the bank reported through the feed; null when there's no feed. */
  bankBalance?: number | null;
  /** Statement lines still waiting to be categorised in Zoho. */
  uncategorized?: number;
  /** When Zoho last refreshed the feed, as Zoho words it. */
  feedLastRefreshed?: string | null;
  feedStatus?: string | null;
  /** The bank asks for an OTP each time, so someone must refresh the feed by hand. */
  needsOtp?: boolean;
  /** Days before the bank's consent for the feed runs out, when the bank sets one. */
  consentDaysLeft?: number | null;
  consentExpired?: boolean;
}

/** When each org's bank transactions were last copied from Zoho, and for which dates. */
export const bankSyncState = pgTable("bank_sync_state", {
  orgId: text("org_id")
    .primaryKey()
    .references(() => organizations.id, { onDelete: "cascade" }),
  lastSyncedAt: timestamp("last_synced_at").notNull(),
  syncedFrom: date("synced_from", { mode: "string" }).notNull(),
  syncedTo: date("synced_to", { mode: "string" }).notNull(),
  /** Balances of the org's bank and card accounts in Zoho at the last sync. */
  balances: jsonb("balances").notNull().$type<BankBalance[]>(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

/** One transaction line read from a bank or credit card statement file. */
export interface StatementLine {
  date: string; // YYYY-MM-DD
  /** Rupees, always positive; `direction` says which way the money went. */
  amount: number;
  direction: "in" | "out";
  description: string;
  reference?: string;
  /** The balance the statement prints after this line, when it prints one. */
  balance?: number;
}

/**
 * A statement someone sent FinAI on WhatsApp, as FinAI read it, until it is
 * imported into the org's Zoho Books. Kept so the import can wait for the
 * sender to say which bank account it belongs to, and so the same file is
 * never imported twice.
 */
export const bankStatementUploads = pgTable(
  "bank_statement_uploads",
  {
    id: text("id").primaryKey().$defaultFn(createId),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** The WhatsApp number that sent it, digits only. */
    sender: varchar("sender", { length: 32 }).notNull(),
    fileName: varchar("file_name", { length: 255 }).notNull(),
    fileSha256: varchar("file_sha256", { length: 64 }).notNull(),
    /** ready → importing → imported. */
    status: varchar("status", { length: 16 }).notNull().default("ready"),
    dateFrom: date("date_from", { mode: "string" }).notNull(),
    dateTo: date("date_to", { mode: "string" }).notNull(),
    /** Last four digits of the account number printed on the statement. */
    accountLast4: varchar("account_last4", { length: 4 }),
    /** ok: every running balance adds up; none: the statement prints no balances. */
    balanceCheck: varchar("balance_check", { length: 16 }).notNull(),
    lines: jsonb("lines").notNull().$type<StatementLine[]>(),
    zohoAccountId: varchar("zoho_account_id", { length: 32 }),
    zohoAccountName: varchar("zoho_account_name", { length: 255 }),
    importedCount: integer("imported_count"),
    skippedCount: integer("skipped_count"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    importedAt: timestamp("imported_at"),
  },
  (t) => [
    index("bank_statement_uploads_sender_idx").on(t.orgId, t.sender, t.createdAt),
    index("bank_statement_uploads_file_idx").on(t.orgId, t.fileSha256),
  ],
);

export type BankStatementUpload = typeof bankStatementUploads.$inferSelect;

const bytea = customType<{ data: Buffer; driverData: Buffer }>({ dataType: () => "bytea" });

/**
 * A password-locked statement PDF sent on WhatsApp, waiting for its password.
 * The file stays encrypted here and is deleted once it's opened or dropped,
 * and after a day at most. The password itself is never stored.
 */
export const lockedStatementFiles = pgTable(
  "locked_statement_files",
  {
    id: text("id").primaryKey().$defaultFn(createId),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** The WhatsApp number that sent it, digits only. */
    sender: varchar("sender", { length: 32 }).notNull(),
    fileName: varchar("file_name", { length: 255 }).notNull(),
    fileSha256: varchar("file_sha256", { length: 64 }).notNull(),
    file: bytea("file").notNull(),
    /** The message sent with the file, if any (which account it's for, say). */
    caption: text("caption"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
  },
  (t) => [index("locked_statement_files_sender_idx").on(t.orgId, t.sender, t.createdAt)],
);

export type LockedStatementFile = typeof lockedStatementFiles.$inferSelect;

/**
 * The category FinAI suggested for one uncategorised bank line, as shown to
 * the user on WhatsApp (by line number within its batch), and what became of
 * it once they said OK.
 */
export const bankLineCategories = pgTable(
  "bank_line_categories",
  {
    id: text("id").primaryKey().$defaultFn(createId),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** One set of suggestions shown together. */
    batchId: varchar("batch_id", { length: 32 }).notNull(),
    /** The line's number in the batch, as the user sees it. */
    lineNo: integer("line_no").notNull(),
    /** The uncategorised line in Zoho. */
    zohoTransactionId: varchar("zoho_transaction_id", { length: 64 }).notNull(),
    /** The bank or card account the line is in. */
    zohoAccountId: varchar("zoho_account_id", { length: 32 }).notNull(),
    date: date("date", { mode: "string" }).notNull(),
    amount: numeric("amount", { precision: 15, scale: 2 }).notNull(),
    direction: varchar("direction", { length: 3 }).notNull().$type<"in" | "out">(),
    description: text("description"),
    referenceNumber: varchar("reference_number", { length: 120 }),
    /** Who was paid, or who paid: "Swiggy", "Acme Labs". */
    counterparty: varchar("counterparty", { length: 255 }).notNull(),
    /** expense, client_payment, own_transfer, … (see bank/categorise.ts), or unknown. */
    kind: varchar("kind", { length: 32 }).notNull(),
    /** The Zoho account it's filed under, for kinds that need one. */
    categoryAccountId: varchar("category_account_id", { length: 32 }),
    categoryName: varchar("category_name", { length: 255 }),
    /** rule: a mapping the user taught earlier; ai: FinAI is sure; guess: FinAI's best guess, for the user to check; user: set in chat. */
    source: varchar("source", { length: 8 }).notNull(),
    /** suggested → recording → recorded | failed; left: for the user to match in Zoho. */
    status: varchar("status", { length: 16 }).notNull().default("suggested"),
    /** Why Zoho refused it, when status is failed. */
    error: text("error"),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
    recordedAt: timestamp("recorded_at"),
  },
  (t) => [
    uniqueIndex("bank_line_categories_tx_idx").on(t.orgId, t.zohoTransactionId),
    index("bank_line_categories_batch_idx").on(t.orgId, t.batchId, t.lineNo),
  ],
);

export type BankLineCategory = typeof bankLineCategories.$inferSelect;
export type NewBankLineCategory = typeof bankLineCategories.$inferInsert;

/**
 * How a business files payments to or from someone, learned from what they
 * confirmed on WhatsApp ("Swiggy is Meals and Entertainment"), so the next
 * statement is sorted the same way without asking.
 */
export const bankCategoryRules = pgTable(
  "bank_category_rules",
  {
    id: text("id").primaryKey().$defaultFn(createId),
    orgId: text("org_id")
      .notNull()
      .references(() => organizations.id, { onDelete: "cascade" }),
    /** The counterparty, lower-cased and trimmed. */
    counterparty: varchar("counterparty", { length: 255 }).notNull(),
    direction: varchar("direction", { length: 3 }).notNull().$type<"in" | "out">(),
    kind: varchar("kind", { length: 32 }).notNull(),
    categoryAccountId: varchar("category_account_id", { length: 32 }),
    categoryName: varchar("category_name", { length: 255 }),
    /** The WhatsApp number that taught it. */
    createdBy: varchar("created_by", { length: 32 }),
    createdAt: timestamp("created_at").notNull().defaultNow(),
    updatedAt: timestamp("updated_at").notNull().defaultNow(),
  },
  (t) => [uniqueIndex("bank_category_rules_key_idx").on(t.orgId, t.direction, t.counterparty)],
);

export type BankCategoryRule = typeof bankCategoryRules.$inferSelect;

export type BankTransaction = typeof bankTransactions.$inferSelect;
export type NewBankTransaction = typeof bankTransactions.$inferInsert;
