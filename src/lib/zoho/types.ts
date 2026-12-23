// Subset of Zoho Books API response shapes — only what the FinAI aggregator
// reads. Add fields as we use them.

export interface ZohoApiEnvelope<T> {
  code: number;
  message: string;
  page_context?: {
    page: number;
    per_page: number;
    has_more_page: boolean;
    report_name?: string;
    applied_filter?: string;
  };
}

export interface ZohoInvoice {
  invoice_id: string;
  invoice_number: string;
  customer_id: string;
  customer_name: string;
  date: string;            // YYYY-MM-DD
  due_date: string;
  status: string;          // draft | sent | paid | overdue | partially_paid | void | unpaid
  total: number;
  balance: number;         // amount due
  paid_amount?: number;    // sometimes payment_made
  payment_made?: number;
  currency_code?: string;
  is_inclusive_tax?: boolean;
  tax_total?: number;
  cgst_total?: number;
  sgst_total?: number;
  igst_total?: number;
  is_emailed?: boolean;
  gst_treatment?: string;
  place_of_supply?: string;
  email?: string;
  reference_number?: string;
  /** Total before tax. */
  sub_total?: number;
  line_items?: {
    line_item_id?: string;
    name?: string;
    description?: string;
    rate?: number;
    quantity?: number;
    unit?: string;
    tax_id?: string;
    // Only on a single invoice (GET /invoices/:id), not in the list:
    hsn_or_sac?: string;
    tax_name?: string;
    tax_percentage?: number;
    /** Line amount before tax, after any discount. */
    item_total?: number;
  }[];
  // Only on a single invoice (GET /invoices/:id), not in the list:
  /** Tax totals as Zoho words them, e.g. "CGST9 (9%)". */
  taxes?: { tax_name?: string; tax_amount?: number }[];
  notes?: string;
  terms?: string;
  /** The client's GSTIN. */
  gst_no?: string;
  payments?: {
    payment_id?: string;
    date?: string;
    amount?: number;
    payment_mode?: string;
    reference_number?: string;
  }[];
}

/**
 * An expense. The list endpoint leaves out account_id, amount and tax_amount
 * (only the single-expense endpoint has them) and sends vendor_id and
 * vendor_name as "" when no vendor is set.
 */
export interface ZohoExpense {
  expense_id: string;
  date: string;
  account_id?: string;
  account_name: string;
  vendor_id?: string;
  vendor_name?: string;
  amount?: number;
  tax_amount?: number;
  total?: number;
  total_without_tax?: number;
  /** In the company's base currency. */
  bcy_total?: number;
  bcy_total_without_tax?: number;
  description?: string;
  status?: string;
  reference_number?: string;
  has_attachment?: boolean;
  is_billable?: boolean;
  customer_name?: string;
  paid_through_account_name?: string;
  sub_total?: number;
}

export interface ZohoBill {
  bill_id: string;
  bill_number: string;
  vendor_id: string;
  vendor_name: string;
  status: string;          // draft | open | overdue | paid | partial | void
  date: string;
  due_date: string;
  total: number;
  balance: number;
  currency_code?: string;
}

export interface ZohoContact {
  contact_id: string;
  contact_name: string;
  company_name?: string;
  contact_type: string;    // customer | vendor | both
  email?: string;
  phone?: string;
  gst_no?: string;
  outstanding_receivable_amount?: number;
  outstanding_payable_amount?: number;
  status?: string;
  billing_address?: { state?: string; state_code?: string; country?: string };
  /** India: business_gst, business_none, overseas, consumer… */
  gst_treatment?: string;
  /** India: two-letter state code used as the place of supply, e.g. "MH". */
  place_of_contact?: string;
}

/** A tax rate or tax group set up in Zoho Books (Settings → Taxes). */
export interface ZohoTax {
  tax_id: string;
  tax_name: string;
  tax_percentage: number;
  /** "tax" for a single tax, "tax_group" for a group such as GST18 (CGST + SGST). */
  tax_type: string;
  /** India: "igst", "cgst", "sgst"… on single taxes. */
  tax_specific_type?: string;
}

export interface ZohoBankAccount {
  account_id: string;
  account_name: string;
  bank_name?: string;
  account_number?: string;
  account_type: string;    // bank | creditcard | cash | other
  currency_code?: string;
  /** Book balance: only transactions categorised in Zoho. */
  balance: number;
  is_active?: boolean;
  /** Balance the bank reported through the feed (0 without a feed). */
  bank_balance?: number;
  uncategorized_transactions?: number;
  feeds_last_refresh_date?: string;
  feeds_last_refresh_time?: string;
  feed_status?: string;
  /** The bank asks for an OTP on every login, so the feed only refreshes by hand. */
  mfa_required?: boolean;
  consent_info?: { consent_remaining_days?: string | number; is_consent_expired?: string | boolean };
}

export interface ZohoCustomerPayment {
  payment_id: string;
  date: string;
  customer_id: string;
  customer_name: string;
  amount: number;
  payment_mode: string;
  reference_number?: string;
  invoice_numbers?: string;
  invoices?: { invoice_id: string; invoice_number: string; amount_applied: number }[];
}

export interface ZohoChartOfAccount {
  account_id: string;
  account_name: string;
  account_code?: string;
  account_type: string;    // income | expense | asset | liability | equity ...
  parent_account_id?: string;
  is_active?: boolean;
}

export interface ZohoOrgInfo {
  organization_id: string;
  name: string;
  contact_name?: string;
  email?: string;
  state?: string;
  state_code?: string;
  country_code?: string;
  currency_code?: string;
  fiscal_year_start_month?: number;
  gstin?: string;
}

/** One entry in an invoice's history (GET /invoices/{id}/comments). */
export interface ZohoInvoiceComment {
  comment_id: string;
  description?: string;
  comment_type?: string;     // "system" for Zoho's own entries
  operation_type?: string;   // e.g. "mail_hard_bounce"
  transaction_type?: string; // "email" for sends and bounces
  date?: string;
  time?: string;
}
