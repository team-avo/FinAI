import { GST_STATES } from "./client-details";
import type { ZohoTax } from "./types";

/**
 * Which Zoho tax goes on an invoice line. Pure, so every case is unit-tested.
 *
 * Indian GST: a client in the business's own state pays CGST + SGST (Zoho's
 * "GST18" tax group); a client in another state pays IGST ("IGST18"). An
 * overseas client is billed without GST.
 */

export type GstMode = "extra" | "included" | "none";

export type GstChoice =
  | { ok: true; taxId?: string; inclusive: boolean; label: string }
  | { ok: false; error: string };

/** Turn a state name or two-letter code into its GST state code ("27"). */
export function gstStateCode(state?: string | null): string | undefined {
  if (!state) return undefined;
  const s = state.trim().toLowerCase();
  return Object.entries(GST_STATES).find(
    ([, v]) => v.name.toLowerCase() === s || v.code.toLowerCase() === s,
  )?.[0];
}

export function chooseGstTax(args: {
  taxes: ZohoTax[];
  /** GST rate in percent, e.g. 18. */
  rate: number;
  mode: GstMode;
  overseas: boolean;
  /** The client's state: Zoho's place_of_contact code ("MH") or a state name. */
  clientState?: string | null;
  /** The business's own state, from its Zoho organisation profile. */
  businessState?: string | null;
}): GstChoice {
  if (args.overseas) return { ok: true, inclusive: false, label: "no GST (overseas client)" };

  const rate = args.mode === "none" ? 0 : args.rate;
  const client = gstStateCode(args.clientState);
  const business = gstStateCode(args.businessState);
  if (!client)
    return {
      ok: false,
      error: "The client has no Indian state in Zoho, so GST can't be worked out.",
    };
  if (!business)
    return {
      ok: false,
      error: "The business's state isn't set in Zoho Books (Settings → Organization profile).",
    };

  const interState = client !== business;
  const tax = args.taxes.find((t) =>
    interState
      ? t.tax_specific_type === "igst" && t.tax_percentage === rate
      : t.tax_type === "tax_group" && t.tax_percentage === rate,
  );
  if (!tax) {
    return {
      ok: false,
      error: `Zoho Books has no ${rate}% ${interState ? "IGST" : "GST"} rate set up (Settings → Taxes).`,
    };
  }
  const where = interState
    ? `client in ${GST_STATES[client].name}, business in ${GST_STATES[business].name}`
    : `client and business both in ${GST_STATES[client].name}`;
  const kind = interState ? `IGST ${rate}% (${where})` : `GST ${rate}% as CGST + SGST (${where})`;
  return {
    ok: true,
    taxId: tax.tax_id,
    inclusive: args.mode === "included",
    label: args.mode === "included" ? `${kind}, included in the amount` : kind,
  };
}
