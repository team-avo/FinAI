/**
 * The GST rates a company charges on its sales, chosen in Settings → Tax Rates.
 *
 * India moved to GST 2.0 on 22 September 2025: 5% and 18% are the main rates,
 * 40% is for luxury and sin goods, and the old 12% and 28% rates were folded
 * into them. A few special rates remain for gold and diamonds.
 *
 * FinAI uses the company's usual rate when it drafts an invoice, and asks the
 * user to confirm before using a rate the company didn't pick.
 */

export type GstRateGroup = "current" | "special" | "older";

export interface GstRateOption {
  rate: number;
  group: GstRateGroup;
  hint: string;
}

export const GST_RATE_OPTIONS: readonly GstRateOption[] = [
  { rate: 0, group: "current", hint: "Nil-rated or exempt" },
  { rate: 5, group: "current", hint: "Lower rate" },
  { rate: 18, group: "current", hint: "Standard rate for most goods and services" },
  { rate: 40, group: "current", hint: "Luxury and sin goods" },
  { rate: 3, group: "special", hint: "Gold, silver and jewellery" },
  { rate: 1.5, group: "special", hint: "Cut and polished diamonds" },
  { rate: 0.25, group: "special", hint: "Rough diamonds" },
  { rate: 12, group: "older", hint: "Before 22 Sep 2025" },
  { rate: 28, group: "older", hint: "Before 22 Sep 2025" },
];

const KNOWN = new Set(GST_RATE_OPTIONS.map((o) => o.rate));

/** Only rates FinAI offers, each once, lowest first. */
export function normaliseGstRates(rates: readonly number[]): number[] {
  return [...new Set(rates.filter((r) => KNOWN.has(r)))].sort((a, b) => a - b);
}

/** "5%, 18% and 40%" */
export function formatGstRates(rates: readonly number[]): string {
  const parts = rates.map((r) => `${r}%`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts.join("");
}

/**
 * The rate FinAI uses when the user doesn't name one: 18% unless the company
 * doesn't charge it, then its only rate. Null when it charges several other
 * rates, so FinAI has to ask. Companies that haven't answered yet get 18%.
 */
export function defaultGstRate(rates: readonly number[] | null): number | null {
  if (!rates || rates.length === 0 || rates.includes(18)) return 18;
  const positive = rates.filter((r) => r > 0);
  if (positive.length === 1) return positive[0];
  if (positive.length === 0) return 0;
  return null;
}

export type InvoiceGstRate = { ok: true; rate: number } | { ok: false; message: string };

/**
 * The GST rate for a new invoice: the one the user named, or the company's
 * usual rate. A named rate the company didn't pick needs the user's OK first.
 */
export function pickInvoiceGstRate(opts: {
  requested?: number;
  companyRates: readonly number[] | null;
  confirmed?: boolean;
}): InvoiceGstRate {
  const { requested, companyRates, confirmed } = opts;
  const theirs = companyRates?.length ? formatGstRates(companyRates) : null;

  if (requested == null) {
    const rate = defaultGstRate(companyRates);
    if (rate != null) return { ok: true, rate };
    return {
      ok: false,
      message: `Not drafted yet: this company charges GST at ${theirs} (Settings → Tax Rates), so ask the user which rate applies to this invoice, then call draftZohoInvoice again with gstRate.`,
    };
  }

  if (!theirs || companyRates?.includes(requested) || confirmed) {
    return { ok: true, rate: requested };
  }
  return {
    ok: false,
    message: `Not drafted yet: ${requested}% isn't one of the GST rates this company charges (${theirs}, set in Settings → Tax Rates). Ask the user to confirm ${requested}% is right for this invoice. Only if they confirm, call draftZohoInvoice again with gstRateConfirmed set to true.`,
  };
}
