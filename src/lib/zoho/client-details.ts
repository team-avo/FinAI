/**
 * Check and shape the details for a new Zoho Books client, before anything is
 * sent to Zoho. Pure: no network or database, so every rule is unit-tested.
 *
 * The chat collects these from free text, so the result lists everything that
 * is missing or wrong at once, for the assistant to ask about in one message.
 */

export interface ClientDetailsInput {
  name?: string;
  email?: string;
  phone?: string;
  /** Street and area. */
  address?: string;
  city?: string;
  state?: string;
  postalCode?: string;
  /** Defaults to India. */
  country?: string;
  gstin?: string;
  pan?: string;
  /** The user said the Indian client has no GST number. */
  noGstNumber?: boolean;
}

export type GstTreatment = "business_gst" | "business_none" | "overseas";

export interface ZohoContactPayload {
  contact_name: string;
  company_name: string;
  contact_type: "customer";
  customer_sub_type: "business";
  gst_treatment: GstTreatment;
  gst_no?: string;
  /** Two-letter state code; Zoho uses it as the place of supply. India only. */
  place_of_contact?: string;
  billing_address: {
    address: string;
    city: string;
    state?: string;
    zip: string;
    country: string;
  };
  contact_persons: {
    first_name: string;
    email: string;
    phone: string;
    is_primary_contact: true;
  }[];
  notes?: string;
}

export type ClientDetailsResult =
  | { ok: true; payload: ZohoContactPayload; summary: string }
  | { ok: false; missing: string[]; invalid: string[] };

/**
 * GST state codes (first two digits of a GSTIN) with their two-letter codes.
 * The letters follow the GST portal; confirm Zoho accepts the same ones for
 * `place_of_contact` against the test organisation before going live.
 */
export const GST_STATES: Record<string, { name: string; code: string }> = {
  "01": { name: "Jammu and Kashmir", code: "JK" },
  "02": { name: "Himachal Pradesh", code: "HP" },
  "03": { name: "Punjab", code: "PB" },
  "04": { name: "Chandigarh", code: "CH" },
  "05": { name: "Uttarakhand", code: "UT" },
  "06": { name: "Haryana", code: "HR" },
  "07": { name: "Delhi", code: "DL" },
  "08": { name: "Rajasthan", code: "RJ" },
  "09": { name: "Uttar Pradesh", code: "UP" },
  "10": { name: "Bihar", code: "BR" },
  "11": { name: "Sikkim", code: "SK" },
  "12": { name: "Arunachal Pradesh", code: "AR" },
  "13": { name: "Nagaland", code: "NL" },
  "14": { name: "Manipur", code: "MN" },
  "15": { name: "Mizoram", code: "MZ" },
  "16": { name: "Tripura", code: "TR" },
  "17": { name: "Meghalaya", code: "ML" },
  "18": { name: "Assam", code: "AS" },
  "19": { name: "West Bengal", code: "WB" },
  "20": { name: "Jharkhand", code: "JH" },
  "21": { name: "Odisha", code: "OR" },
  "22": { name: "Chhattisgarh", code: "CT" },
  "23": { name: "Madhya Pradesh", code: "MP" },
  "24": { name: "Gujarat", code: "GJ" },
  "26": { name: "Dadra and Nagar Haveli and Daman and Diu", code: "DN" },
  "27": { name: "Maharashtra", code: "MH" },
  "29": { name: "Karnataka", code: "KA" },
  "30": { name: "Goa", code: "GA" },
  "31": { name: "Lakshadweep", code: "LD" },
  "32": { name: "Kerala", code: "KL" },
  "33": { name: "Tamil Nadu", code: "TN" },
  "34": { name: "Puducherry", code: "PY" },
  "35": { name: "Andaman and Nicobar Islands", code: "AN" },
  "36": { name: "Telangana", code: "TG" },
  "37": { name: "Andhra Pradesh", code: "AP" },
  "38": { name: "Ladakh", code: "LA" },
};

const ALNUM = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** The GSTIN's 15th character is a check digit over the first 14. */
export function gstinCheckDigit(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const product = ALNUM.indexOf(first14[i]) * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return ALNUM[(36 - (sum % 36)) % 36];
}

const GSTIN_SHAPE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const PAN_SHAPE = /^[A-Z]{5}\d{4}[A-Z]$/;
const EMAIL_SHAPE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const clean = (v?: string) => v?.trim().replace(/\s+/g, " ") || undefined;
const squash = (v?: string) => v?.replace(/[\s-]/g, "").toUpperCase() || undefined;
const isIndia = (country?: string) => !country || /^(india|in|bharat)$/i.test(country.trim());

function stateByName(name: string) {
  const n = name.trim().toLowerCase();
  return Object.entries(GST_STATES).find(
    ([, s]) => s.name.toLowerCase() === n || s.code.toLowerCase() === n,
  );
}

/** Indian 10-digit mobiles get +91; anything else must already carry a country code. */
function normalisePhone(raw: string, india: boolean): string | null {
  const digits = raw.replace(/[^\d+]/g, "");
  const bare = digits.replace(/^\+/, "");
  if (india && /^[6-9]\d{9}$/.test(bare)) return `+91 ${bare}`;
  if (india && /^91[6-9]\d{9}$/.test(bare)) return `+91 ${bare.slice(2)}`;
  if (digits.startsWith("+") && bare.length >= 8 && bare.length <= 15) return `+${bare}`;
  return null;
}

export function checkClientDetails(input: ClientDetailsInput): ClientDetailsResult {
  const missing: string[] = [];
  const invalid: string[] = [];

  const name = clean(input.name);
  const email = clean(input.email)?.toLowerCase();
  const address = clean(input.address);
  const city = clean(input.city);
  const postalCode = squash(input.postalCode);
  const country = clean(input.country) ?? "India";
  const india = isIndia(input.country);
  const gstin = squash(input.gstin);
  let pan = squash(input.pan);

  if (!name || name.length < 2) missing.push("client name");

  if (!email) missing.push("email (invoices are emailed here)");
  else if (!EMAIL_SHAPE.test(email))
    invalid.push(`email "${email}" doesn't look like an email address`);

  let phone: string | null = null;
  if (!input.phone?.trim()) missing.push("phone number");
  else {
    phone = normalisePhone(input.phone, india);
    if (!phone)
      invalid.push(
        india
          ? `phone "${input.phone}" should be a 10-digit Indian mobile, or include the country code`
          : `phone "${input.phone}" should include the country code, e.g. +1 512 555 0142`,
      );
  }

  if (!address) missing.push("billing address (street and area)");
  if (!city) missing.push("city");
  if (!postalCode) missing.push(india ? "PIN code" : "postal code");
  else if (india && !/^\d{6}$/.test(postalCode))
    invalid.push(`PIN code "${input.postalCode}" should be 6 digits`);

  // India: the state decides CGST + SGST or IGST, so it must be known. A GSTIN
  // carries it in its first two digits, which then wins over a typed state.
  let state = india && input.state ? stateByName(input.state) : undefined;
  if (india && input.state && !state) invalid.push(`state "${input.state}" isn't an Indian state`);

  let gstTreatment: GstTreatment = "overseas";
  if (india) {
    if (gstin) {
      if (!GSTIN_SHAPE.test(gstin))
        invalid.push(`GSTIN "${input.gstin}" should be 15 characters, like 27AAACS1234F1ZS`);
      else if (gstinCheckDigit(gstin) !== gstin[14])
        invalid.push(`GSTIN "${gstin}" has a wrong last character, so there's probably a typo`);
      else {
        const fromGstin = GST_STATES[gstin.slice(0, 2)];
        if (!fromGstin) invalid.push(`GSTIN "${gstin}" starts with an unknown state code`);
        else if (state && state[0] !== gstin.slice(0, 2))
          invalid.push(`GSTIN "${gstin}" is registered in ${fromGstin.name}, not ${state[1].name}`);
        else state = [gstin.slice(0, 2), fromGstin];
        if (!pan) pan = gstin.slice(2, 12);
        else if (pan !== gstin.slice(2, 12))
          invalid.push(
            `PAN "${pan}" doesn't match the PAN inside the GSTIN (${gstin.slice(2, 12)})`,
          );
      }
      gstTreatment = "business_gst";
    } else if (input.noGstNumber) gstTreatment = "business_none";
    else missing.push('GSTIN (or reply "no GST number")');
    if (!state && !input.state && !gstin) missing.push("state");
  }
  if (pan && !PAN_SHAPE.test(pan))
    invalid.push(`PAN "${pan}" should be 10 characters, like AAACS1234F`);

  if (missing.length || invalid.length) return { ok: false, missing, invalid };

  const payload: ZohoContactPayload = {
    contact_name: name as string,
    company_name: name as string,
    contact_type: "customer",
    customer_sub_type: "business",
    gst_treatment: gstTreatment,
    ...(gstTreatment === "business_gst" ? { gst_no: gstin } : {}),
    ...(india && state ? { place_of_contact: state[1].code } : {}),
    billing_address: {
      address: address as string,
      city: city as string,
      ...(india && state
        ? { state: state[1].name }
        : input.state
          ? { state: clean(input.state) }
          : {}),
      zip: postalCode as string,
      country: india ? "India" : country,
    },
    contact_persons: [
      {
        first_name: name as string,
        email: email as string,
        phone: phone as string,
        is_primary_contact: true,
      },
    ],
    ...(pan ? { notes: `PAN: ${pan}` } : {}),
  };

  const where = india ? `${city}, ${state?.[1].name}` : `${city}, ${country}`;
  const tax =
    gstTreatment === "business_gst"
      ? `GSTIN ${gstin}`
      : gstTreatment === "business_none"
        ? "no GST number"
        : "overseas, no GST";
  return { ok: true, payload, summary: `${name} · ${where} · ${tax} · ${email}` };
}

/** Compare client names ignoring case, punctuation and company suffixes. */
export function clientNameKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/\b(private|pvt|limited|ltd|llp|llc|inc|co|company)\b\.?/g, "")
    .replace(/[^a-z0-9]/g, "");
}

export function sameClientName(a: string, b: string): boolean {
  return clientNameKey(a) !== "" && clientNameKey(a) === clientNameKey(b);
}

/** One name contains the other once suffixes are dropped, e.g. "Sunrise Dental" and "Sunrise Dental Pune". */
export function similarClientName(a: string, b: string): boolean {
  const [x, y] = [clientNameKey(a), clientNameKey(b)];
  return x.length >= 4 && y.length >= 4 && (x.includes(y) || y.includes(x));
}
