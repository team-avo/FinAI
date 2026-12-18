import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { organizations } from "@/lib/db/schema";

/** The company's chosen rates, or null if nobody has answered yet. */
export async function getOrgGstRates(orgId: string): Promise<number[] | null> {
  const [row] = await db
    .select({ gstRates: organizations.gstRates })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .limit(1);
  return row?.gstRates?.length ? row.gstRates : null;
}
