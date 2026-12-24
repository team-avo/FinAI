import type { ExpenseRecord } from "./types";

export type ExpenseSource = ExpenseRecord["source"];

/** How a bill or expense reached the books, in the words the dashboard shows. */
export const EXPENSE_SOURCE_LABEL: Record<ExpenseSource, string> = {
  whatsapp: "WhatsApp",
  email: "Email",
  upload: "Upload",
  bank_feed: "Bank / card",
  zoho: "Zoho Books",
  manual: "pency.ai portal",
};

/** The order the "Came in by" filter lists them in. */
export const EXPENSE_SOURCE_ORDER: ExpenseSource[] = [
  "whatsapp",
  "email",
  "upload",
  "bank_feed",
  "zoho",
  "manual",
];

export function expenseSourceLabel(source: string): string {
  return EXPENSE_SOURCE_LABEL[source as ExpenseSource] ?? source;
}
