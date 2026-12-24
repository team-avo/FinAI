/**
 * What can be told about a GSTIN without asking anyone: its shape, its check
 * character, the PAN inside it and the state it was issued in.
 *
 * A GSTIN is 15 characters: 2-digit state code, the 10-character PAN, the
 * registration number within that PAN, "Z", and a check character worked out
 * from the first 14 (a typo in one character almost always breaks it).
 */

export const GSTIN_SHAPE = /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

/** The state for each GST state code, named as on the sign-up form's list. */
export const GST_STATES: Record<string, string> = {
  "01": "Jammu and Kashmir",
  "02": "Himachal Pradesh",
  "03": "Punjab",
  "04": "Chandigarh",
  "05": "Uttarakhand",
  "06": "Haryana",
  "07": "Delhi",
  "08": "Rajasthan",
  "09": "Uttar Pradesh",
  "10": "Bihar",
  "11": "Sikkim",
  "12": "Arunachal Pradesh",
  "13": "Nagaland",
  "14": "Manipur",
  "15": "Mizoram",
  "16": "Tripura",
  "17": "Meghalaya",
  "18": "Assam",
  "19": "West Bengal",
  "20": "Jharkhand",
  "21": "Odisha",
  "22": "Chhattisgarh",
  "23": "Madhya Pradesh",
  "24": "Gujarat",
  "25": "Dadra and Nagar Haveli and Daman and Diu",
  "26": "Dadra and Nagar Haveli and Daman and Diu",
  "27": "Maharashtra",
  "29": "Karnataka",
  "30": "Goa",
  "31": "Lakshadweep",
  "32": "Kerala",
  "33": "Tamil Nadu",
  "34": "Puducherry",
  "35": "Andaman and Nicobar Islands",
  "36": "Telangana",
  "37": "Andhra Pradesh",
  "38": "Ladakh",
};

/** Upper-case, with spaces and dashes taken out. */
export function normalizeGstin(raw: string): string {
  return raw.replace(/[\s-]/g, "").toUpperCase();
}

/** The check character for the first 14 characters of a GSTIN. */
export function gstinCheckChar(first14: string): string {
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const value = CHARS.indexOf(first14[i]);
    if (value < 0) return "";
    const product = value * (i % 2 === 0 ? 1 : 2);
    sum += Math.floor(product / 36) + (product % 36);
  }
  return CHARS[(36 - (sum % 36)) % 36];
}

export type GstinCheck =
  | { ok: true; gstin: string; pan: string; stateCode: string; state: string }
  | { ok: false; reason: "length" | "shape" | "state" | "check" };

/**
 * Check a GSTIN as typed. "check" means the shape is right but a character is
 * wrong, which is what "Check the last few characters" tells the person.
 */
export function checkGstin(raw: string): GstinCheck {
  const gstin = normalizeGstin(raw);
  if (gstin.length !== 15) return { ok: false, reason: "length" };
  if (!GSTIN_SHAPE.test(gstin)) return { ok: false, reason: "shape" };
  const stateCode = gstin.slice(0, 2);
  const state = GST_STATES[stateCode];
  if (!state) return { ok: false, reason: "state" };
  if (gstinCheckChar(gstin.slice(0, 14)) !== gstin[14]) return { ok: false, reason: "check" };
  return { ok: true, gstin, pan: gstin.slice(2, 12), stateCode, state };
}

/** The GST state code for a state name from the form's list, if it has one. */
export function stateCodeFor(state: string): string | null {
  const hit = Object.entries(GST_STATES).find(([code, name]) => name === state && code !== "25");
  return hit ? hit[0] : null;
}

/** A six-digit PIN code in an address, e.g. "Bengaluru 560025" → "560025". */
export function pincodeIn(address: string): string | null {
  const m = address.match(/\b([1-9]\d{2})\s?(\d{3})\b/g);
  if (!m) return null;
  return m[m.length - 1].replace(/\s/g, "");
}
