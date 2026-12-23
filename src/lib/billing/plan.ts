import { desc, eq } from "drizzle-orm";
import { type DB, db } from "@/lib/db/client";
import { organizations, signupRequests } from "@/lib/db/schema";
import type { PlanId } from "@/lib/signups/rules";

/** Anything that can run a select: the database, or a transaction on it. */
type Reader = Pick<DB, "select">;

/**
 * A company's FinAI plan: the one set on the company, or else the plan its
 * latest sign-up chose. Null when it has neither (made before plans existed).
 */
export async function companyPlan(orgId: string, reader: Reader = db): Promise<PlanId | null> {
  const [org] = await reader
    .select({ plan: organizations.plan })
    .from(organizations)
    .where(eq(organizations.id, orgId))
    .limit(1);
  if (org?.plan) return org.plan;
  const [signup] = await reader
    .select({ plan: signupRequests.plan })
    .from(signupRequests)
    .where(eq(signupRequests.orgId, orgId))
    .orderBy(desc(signupRequests.createdAt))
    .limit(1);
  return signup?.plan ?? null;
}
