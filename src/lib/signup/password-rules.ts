/**
 * The password rules on the sign-up's last step. The form shows them as the
 * person types, and the server checks them again before saving.
 */

export const PASSWORD_MIN = 10;
export const PASSWORD_MAX = 128;

export type PasswordRule = "length" | "letterAndNumber" | "personal";

export const PASSWORD_RULES: { id: PasswordRule; text: string }[] = [
  { id: "length", text: `At least ${PASSWORD_MIN} characters` },
  { id: "letterAndNumber", text: "At least one letter and one number" },
  { id: "personal", text: "No name, email or phone number" },
];

/** Bits of the person's own details that shouldn't be in their password. */
export function personalBits(who: {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
}): string[] {
  const bits = new Set<string>();
  for (const part of (who.name ?? "").toLowerCase().split(/[^a-z0-9]+/)) {
    if (part.length >= 3) bits.add(part);
  }
  const local = (who.email ?? "").toLowerCase().split("@")[0] ?? "";
  for (const part of local.split(/[^a-z0-9]+/)) {
    if (part.length >= 3) bits.add(part);
  }
  const digits = (who.phone ?? "").replace(/\D/g, "");
  // The last six digits are enough to tell the number is in there.
  if (digits.length >= 6) bits.add(digits.slice(-6));
  return [...bits];
}

/** The rules a password doesn't meet yet; empty when it's fine. */
export function brokenPasswordRules(
  password: string,
  who: { name?: string | null; email?: string | null; phone?: string | null },
): PasswordRule[] {
  const broken: PasswordRule[] = [];
  if (password.length < PASSWORD_MIN || password.length > PASSWORD_MAX) broken.push("length");
  if (!/[a-z]/i.test(password) || !/\d/.test(password)) broken.push("letterAndNumber");
  const lower = password.toLowerCase();
  const digits = password.replace(/\D/g, "");
  if (
    personalBits(who).some((bit) =>
      /^\d+$/.test(bit) ? digits.includes(bit) : lower.includes(bit),
    )
  ) {
    broken.push("personal");
  }
  return broken;
}
