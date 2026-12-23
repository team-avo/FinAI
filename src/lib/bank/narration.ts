/**
 * Who a bank or card statement line paid, read from its text, for when nothing
 * better is on record. Zoho Books keeps no vendor on an expense filed from a
 * statement line, only the line's text:
 *
 *   "EMI AMAZON SELLER SERVICESBANGALORE"          → "Amazon Seller Services"
 *   "UPI-RAVI KUMAR-ravi@okhdfc-SALARY OCT ADVANCE" → "Ravi Kumar"
 *   "ACH D- AWS INDIA-NOV"                          → "AWS India"
 *
 * Returns "" when the text names no one (GST on the bank's own charges).
 */

/** Cities card networks glue onto the end of the merchant's name. Longest first. */
const CITIES = [
  "THIRUVANANTHAPURAM",
  "SAN FRANCISCO",
  "VISAKHAPATNAM",
  "SECUNDERABAD",
  "BHUBANESWAR",
  "NAVI MUMBAI",
  "COIMBATORE",
  "TRIVANDRUM",
  "VIJAYAWADA",
  "CHANDIGARH",
  "GHAZIABAD",
  "HYDERABAD",
  "BANGALORE",
  "BENGALURU",
  "ERNAKULAM",
  "AHMEDABAD",
  "FARIDABAD",
  "SINGAPORE",
  "NEW DELHI",
  "NEW YORK",
  "GURUGRAM",
  "GUWAHATI",
  "DEHRADUN",
  "LUDHIANA",
  "AMRITSAR",
  "MANGALORE",
  "VADODARA",
  "LUCKNOW",
  "CHENNAI",
  "GURGAON",
  "KOLKATA",
  "MADURAI",
  "NAGPUR",
  "MUMBAI",
  "JAIPUR",
  "KANPUR",
  "INDORE",
  "BHOPAL",
  "MYSURU",
  "MYSORE",
  "COCHIN",
  "RAIPUR",
  "RANCHI",
  "NASHIK",
  "PANAJI",
  "LONDON",
  "MOHALI",
  "DELHI",
  "NOIDA",
  "THANE",
  "KOCHI",
  "PATNA",
  "SURAT",
  "DUBAI",
  "TOKYO",
  "PUNE",
  "GOA",
];
const CITY_AT_END = new RegExp(`^(.+?)\\s*(?:${CITIES.join("|")})$`, "i");

/**
 * Short words that are words, not initials, so they lose their caps. Any other
 * word of three letters or fewer (PVR, AWS, S L) keeps them.
 */
const SMALL_WORDS = new Set([
  "THE",
  "AND",
  "OF",
  "FOR",
  "BY",
  "AT",
  "ON",
  "TO",
  "PVT",
  "LTD",
  "CO",
  "INC",
  "LLP",
  "JAN",
  "FEB",
  "MAR",
  "APR",
  "MAY",
  "JUN",
  "JUL",
  "AUG",
  "SEP",
  "OCT",
  "NOV",
  "DEC",
  "FEE",
  "TAX",
  "PAY",
  "CAB",
  "BUS",
  "CAR",
  "GAS",
  "OIL",
  "TEA",
  "BAR",
  "PUB",
  "INN",
  "SPA",
  "LAB",
  "ART",
  "AIR",
  "NEW",
  "ONE",
  "DAY",
  "WAY",
  "HUB",
  "BOX",
  "NET",
]);

/** A part of a UPI/NEFT/ACH line that is a name, not a code, IFSC, VPA or reference. */
function isName(part: string): boolean {
  if (!part || part.includes("@")) return false;
  if (/^[A-Z]{4}0[A-Z0-9]{6}$/i.test(part)) return false; // IFSC
  if (/^(CR|DR|C|D|P2A|P2M)$/i.test(part)) return false; // direction codes
  const letters = (part.match(/[a-z]/gi) ?? []).length;
  const digits = (part.match(/\d/g) ?? []).length;
  return letters >= 2 && letters > digits;
}

function titleCase(s: string): string {
  if (/[a-z]/.test(s)) return s; // already has its own casing
  return s
    .split(" ")
    .map((w) => {
      if (/[\d.]/.test(w)) return w; // codes and domains: PR734524, WIX.COM
      if (w.length <= 3 && !SMALL_WORDS.has(w)) return w; // initials: PVR, AWS, S L
      if (w.length > 3 && !/[AEIOU]/.test(w)) return w; // HDFC, BSNL
      return w.charAt(0) + w.slice(1).toLowerCase();
    })
    .join(" ");
}

function tidy(s: string): string {
  return titleCase(
    s
      .replace(/\s+/g, " ")
      .replace(/^[\s\-/:,.]+|[\s\-/:,]+$/g, "")
      .slice(0, 60)
      .trim(),
  );
}

export function payeeFromNarration(raw: string | null | undefined): string {
  let s = (raw ?? "").replace(/\s+/g, " ").trim();
  if (!s) return "";
  s = s.replace(/\s*\(ref#?[^)]*\)\s*$/i, ""); // "(Ref# VT2630…)"
  s = s.replace(/\s+[A-Z]{3} [\d,]+(?:\.\d+)?$/, ""); // foreign amount: "JPY 31,475"

  // GST the bank charged on its own fees: no payee in the text.
  if (/^(CGST|SGST|IGST|UTGST|GST)\b/i.test(s)) return "";

  // Transfers carry the name between codes: UPI-NAME-vpa-note, NEFT CR-IFSC-NAME-note.
  if (/^(UPI|NEFT|IMPS|RTGS|N?ACH|ECS)\b/i.test(s)) {
    const parts = s
      .split(/[-/:]/)
      .map((p) => p.trim())
      .slice(1);
    return tidy(parts.find(isName) ?? "");
  }

  // Card lines: "[EMI ]MERCHANT NAMECITY[ IN]".
  s = s.replace(/^(EMI|POS|ECOM)\s+/i, "");
  s = s.replace(/\s+(IN|IND)$/, "");
  const city = CITY_AT_END.exec(s);
  if (city && city[1].trim().length >= 2) s = city[1];
  s = s.replace(/\s+\d{5,}$/, ""); // trailing merchant id: "WIX.COM 1268390185"
  return tidy(s);
}
