/**
 * Looking up a GSTIN's public record (legal name, address, whether it's
 * active) for the sign-up's "Get my details" button.
 *
 * The public record is only reachable through a GST Suvidha Provider or a
 * verification API, which needs a paid account. None is set up yet, so the
 * lookup answers "not_set_up" and sign-up asks the person to type the name and
 * address (it still fills in the PAN and state from the GSTIN itself). To turn
 * a provider on, add it below and set GST_LOOKUP_PROVIDER.
 *
 * GST_LOOKUP_PROVIDER=demo, on a developer's machine only, answers for a few
 * made-up GSTINs so every sign-up screen can be seen without a provider.
 */

export interface GstRecord {
  gstin: string;
  legalName: string;
  tradeName: string | null;
  /** As the GST system says it: "Active", "Cancelled", "Suspended"… */
  status: string;
  address: string;
  state: string;
}

export type GstLookup =
  | { kind: "found"; record: GstRecord }
  | { kind: "not_found" }
  | { kind: "unavailable"; why: "not_set_up" | "error" };

/** Whether the GST system would let this GSTIN go on an invoice. */
export function isActive(record: GstRecord): boolean {
  return record.status.trim().toLowerCase() === "active";
}

/** Made-up businesses for GST_LOOKUP_PROVIDER=demo. The GSTINs pass the check. */
const DEMO: Record<string, GstRecord | "down"> = {
  "29ABCFK1234L1Z9": {
    gstin: "29ABCFK1234L1Z9",
    legalName: "Kaveri Design Studio LLP",
    tradeName: null,
    status: "Active",
    address: "12 Residency Road, Bengaluru 560025",
    state: "Karnataka",
  },
  "29ABCFK5678L1ZL": {
    gstin: "29ABCFK5678L1ZL",
    legalName: "Kaveri Prints LLP",
    tradeName: null,
    status: "Cancelled",
    address: "4 Church Street, Bengaluru 560001",
    state: "Karnataka",
  },
  "27AABCK4321M1ZI": "down",
};

function provider(): string {
  const p = process.env.GST_LOOKUP_PROVIDER?.trim().toLowerCase() ?? "";
  // The demo answers are never used on a real server.
  if (p === "demo" && process.env.NODE_ENV === "production") return "";
  return p;
}

export function gstLookupSetUp(): boolean {
  return provider() !== "";
}

/** Look up a GSTIN that already passed `checkGstin`. Never throws. */
export async function lookupGstin(gstin: string): Promise<GstLookup> {
  const p = provider();
  if (p === "demo") {
    const hit = DEMO[gstin];
    if (hit === "down") return { kind: "unavailable", why: "error" };
    return hit ? { kind: "found", record: hit } : { kind: "not_found" };
  }
  return { kind: "unavailable", why: "not_set_up" };
}
