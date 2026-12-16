import type { ZohoConnection } from "@/lib/db/schema";
import { zohoFetch, zohoFetchAll } from "./client";
import type { ZohoBill, ZohoChartOfAccount, ZohoContact } from "./types";

/**
 * Zoho Books purchase bills, for vendor invoices forwarded by email
 * (src/lib/bills). A bill is how Zoho records a purchase invoice: it needs a
 * vendor contact, a unique bill number and an expense account on every line.
 */

export interface ZohoBillLine {
  account_id: string;
  description?: string;
  rate: number;
  quantity: number;
  tax_id?: string;
}

export interface CreateZohoBillBody {
  vendor_id: string;
  bill_number: string;
  date?: string;
  due_date?: string;
  reference_number?: string;
  /** India: business_gst for a registered vendor, business_none otherwise. */
  gst_treatment?: string;
  gst_no?: string;
  /** India: the vendor's and the business's two-letter state codes. */
  source_of_supply?: string;
  destination_of_supply?: string;
  is_inclusive_tax?: boolean;
  /** Round-off on the invoice; Zoho needs a description with it. */
  adjustment?: number;
  adjustment_description?: string;
  notes?: string;
  line_items: ZohoBillLine[];
}

export interface ZohoVendorPayload {
  contact_name: string;
  company_name?: string;
  contact_type: "vendor";
  gst_no?: string;
  gst_treatment: "business_gst" | "business_none";
  /** India: the vendor's two-letter state code, e.g. "KA". */
  place_of_contact?: string;
  contact_persons?: { email: string; is_primary_contact: boolean }[];
}

/** Vendors (vendor or both) whose name contains `name`. */
export async function searchZohoVendors(
  conn: ZohoConnection,
  query: { name?: string; email?: string },
): Promise<ZohoContact[]> {
  const data = await zohoFetch<{ contacts?: ZohoContact[] }>(conn, "/contacts", {
    query: {
      contact_name_contains: query.name,
      email_contains: query.email,
      status: "active",
    },
  });
  return (data.contacts ?? []).filter(
    (c) => c.contact_type === "vendor" || c.contact_type === "both",
  );
}

export async function createZohoVendor(
  conn: ZohoConnection,
  payload: ZohoVendorPayload,
): Promise<ZohoContact> {
  const data = await zohoFetch<{ contact: ZohoContact }>(conn, "/contacts", {
    method: "POST",
    body: payload,
  });
  return data.contact;
}

/** A bill this vendor already has with exactly this number, if any. */
export async function findZohoBill(
  conn: ZohoConnection,
  vendorId: string,
  billNumber: string,
): Promise<ZohoBill | null> {
  const data = await zohoFetch<{ bills?: ZohoBill[] }>(conn, "/bills", {
    query: { vendor_id: vendorId, bill_number: billNumber },
  });
  const want = billNumber.trim().toLowerCase();
  return (
    (data.bills ?? []).find(
      (b) => b.bill_number.trim().toLowerCase() === want && b.status !== "void",
    ) ?? null
  );
}

export async function createZohoBill(
  conn: ZohoConnection,
  body: CreateZohoBillBody,
): Promise<ZohoBill> {
  const data = await zohoFetch<{ bill: ZohoBill }>(conn, "/bills", { method: "POST", body });
  return data.bill;
}

/** Attach the vendor's invoice file (PDF or image) to a bill. */
export async function attachToZohoBill(
  conn: ZohoConnection,
  billId: string,
  file: { data: Buffer; name: string; type: string },
): Promise<void> {
  const form = new FormData();
  form.set("attachment", new Blob([new Uint8Array(file.data)], { type: file.type }), file.name);
  await zohoFetch(conn, `/bills/${billId}/attachment`, { method: "POST", form });
}

/** Every active account in the chart of accounts. */
export async function listZohoAccounts(conn: ZohoConnection): Promise<ZohoChartOfAccount[]> {
  return zohoFetchAll<ZohoChartOfAccount>(conn, "/chartofaccounts", "chartofaccounts", {
    query: { filter_by: "AccountType.Active" },
  });
}
