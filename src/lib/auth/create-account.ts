import { eq, sql } from "drizzle-orm";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema";

/**
 * Create an email + password account on the server.
 *
 * Public sign-up is closed (see `src/lib/auth.ts`): accounts are only made when
 * the pency.ai team approves a company, when someone accepts an invite, or by the
 * super-admin script. This uses the same steps as better-auth's own admin
 * plugin, so the password is hashed exactly as a normal sign-up would, and it
 * doesn't open a session: the caller signs the person in afterwards if needed.
 */
export async function createPasswordAccount(input: {
  email: string;
  name: string;
  password: string;
}): Promise<{ id: string; email: string; name: string }> {
  if (!db) throw new Error("DATABASE_URL is not set.");
  const email = input.email.trim().toLowerCase();
  const name = input.name.trim();
  const ctx = await auth.$context;
  const { minPasswordLength: min, maxPasswordLength: max } = ctx.password.config;
  if (input.password.length < min || input.password.length > max) {
    throw new AccountError(`The password must be ${min}–${max} characters.`);
  }
  if (await accountExists(email)) throw new AccountError("That email already has a pency.ai account.");

  const user = await ctx.internalAdapter.createUser({ email, name, emailVerified: false });
  try {
    await ctx.internalAdapter.linkAccount({
      userId: user.id,
      providerId: "credential",
      accountId: user.id,
      password: await ctx.password.hash(input.password),
    });
  } catch (err) {
    await db.delete(users).where(eq(users.id, user.id));
    throw err;
  }
  return { id: user.id, email, name };
}

export async function accountExists(email: string): Promise<boolean> {
  if (!db) return false;
  const [row] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(sql`lower(${users.email})`, email.trim().toLowerCase()))
    .limit(1);
  return !!row;
}

/** A problem the person can fix (shown to them as-is). */
export class AccountError extends Error {}
