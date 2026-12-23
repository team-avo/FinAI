import type { ZohoConnection } from "@/lib/db/schema";
import { zohoFetch } from "./client";
import type { ZohoExpense } from "./types";

/**
 * Zoho Books expenses: money the business has already paid out, from a bank,
 * cash or card account. A purchase recorded from chat becomes one.
 */
export interface CreateZohoExpenseBody {
  /** The expense account it's booked to. */
  account_id: string;
  /** The bank, cash or card account the money left from. */
  paid_through_account_id: string;
  /** YYYY-MM-DD. */
  date: string;
  /** Before GST when tax_id is set, else what was paid. */
  amount: number;
  tax_id?: string;
  is_inclusive_tax?: boolean;
  vendor_id?: string;
  /** The vendor's bill number. At most 100 characters. */
  reference_number?: string;
  /** At most 100 characters. */
  description?: string;
  /** India: the vendor's GSTIN and the two-letter state codes. */
  gst_no?: string;
  source_of_supply?: string;
  destination_of_supply?: string;
}

export async function createZohoExpense(
  conn: ZohoConnection,
  body: CreateZohoExpenseBody,
): Promise<ZohoExpense> {
  const data = await zohoFetch<{ expense: ZohoExpense }>(conn, "/expenses", {
    method: "POST",
    body,
  });
  return data.expense;
}
