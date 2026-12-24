/** Indian mobile numbers, as typed on the sign-up form. Safe to use in the browser. */

/**
 * An Indian mobile number as E.164, however it was typed: "98765 43210",
 * "+91 98765 43210", "09876543210". Null if it isn't one.
 */
export function indianMobile(raw: string): string | null {
  let digits = raw.replace(/\D/g, "");
  if (digits.length === 12 && digits.startsWith("91")) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith("0")) digits = digits.slice(1);
  return /^[6-9]\d{9}$/.test(digits) ? `+91${digits}` : null;
}

/** "+91 98765 43210". */
export function prettyIndianMobile(e164: string): string {
  const d = e164.replace(/\D/g, "").slice(-10);
  return `+91 ${d.slice(0, 5)} ${d.slice(5)}`;
}
