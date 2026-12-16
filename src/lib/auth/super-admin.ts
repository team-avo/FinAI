import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { platformAdmins } from "@/lib/db/schema";

/** Whether this account is on the FinAI team's super-admin list. */
export async function isSuperAdmin(userId: string): Promise<boolean> {
  if (!db) return false;
  const [row] = await db
    .select({ userId: platformAdmins.userId })
    .from(platformAdmins)
    .where(eq(platformAdmins.userId, userId))
    .limit(1);
  return Boolean(row);
}
