/**
 * The same party however a bank or the user writes it: "ACME LABS PVT. LTD.",
 * "Acme Labs Private Limited" and "Acme Labs" are all "acme labs".
 */
export function counterpartyKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\b(pvt|private|ltd|limited|llp|inc|co)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 255);
}
