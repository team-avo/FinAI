/**
 * Give or take away access to the FinAI super-admin portal (/admin).
 *
 *   pnpm admin:grant person@company.com            give an existing account access
 *   pnpm admin:grant person@company.com --create   make a new account with access
 *   pnpm admin:grant person@company.com --revoke   take access away
 *   pnpm admin:grant --list                        show who has access
 *
 * --create asks for a name and a password in the terminal. The password isn't
 * shown as it's typed, and it can't be passed as an argument or piped in, so it
 * never lands in shell history or logs.
 *
 * Without --create, the person must have signed in to FinAI once so their
 * account exists. Check the name and the account's creation date it prints:
 * anyone can create an account with any email, so make sure it's really your
 * teammate's.
 *
 * Uses DATABASE_URL from .env.local. A DATABASE_URL already set in the shell
 * wins, which is how to run it against production.
 */

import { createInterface } from "node:readline/promises";
import { desc, eq, sql } from "drizzle-orm";
import { db } from "../src/lib/db/client";
import { platformAdmins, users } from "../src/lib/db/schema";
import { EMAIL } from "../src/lib/signups/rules";

const fmt = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ");

function database() {
  if (!db) throw new Error("DATABASE_URL is not set.");
  return db;
}

async function list() {
  const rows = await database()
    .select({ email: users.email, name: users.name, since: platformAdmins.createdAt })
    .from(platformAdmins)
    .innerJoin(users, eq(users.id, platformAdmins.userId))
    .orderBy(desc(platformAdmins.createdAt));
  if (!rows.length) return console.log("No super admins yet.");
  for (const r of rows) console.log(`${r.email}  ${r.name}  (since ${fmt(r.since)} UTC)`);
}

async function findUser(email: string) {
  const [user] = await database()
    .select({ id: users.id, name: users.name, createdAt: users.createdAt })
    .from(users)
    .where(eq(sql`lower(${users.email})`, email))
    .limit(1);
  return user;
}

async function grant(userId: string, who: string) {
  const added = await database()
    .insert(platformAdmins)
    .values({ userId, grantedBy: process.env.USER ?? null })
    .onConflictDoNothing()
    .returning({ userId: platformAdmins.userId });
  console.log(added.length ? `Super admin: ${who}` : `${who} was already a super admin.`);
}

async function ask(question: string) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await rl.question(question);
  } finally {
    rl.close();
  }
}

/** Reads a line from the terminal without showing what's typed. */
function askHidden(question: string): Promise<string> {
  const { stdin, stdout } = process;
  return new Promise((resolve) => {
    stdout.write(question);
    let value = "";
    const done = (exitCode?: number) => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      stdout.write("\n");
      if (exitCode !== undefined) process.exit(exitCode);
      resolve(value);
    };
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return done();
        if (ch === "\u0003") return done(130); // Ctrl+C
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else if (ch >= " ") value += ch;
      }
    };
    stdin.setRawMode(true);
    stdin.setEncoding("utf8");
    stdin.on("data", onData);
    stdin.resume();
  });
}

async function create(email: string) {
  if (!process.stdin.isTTY) {
    throw new Error("Run --create in a terminal, so the password can be typed in privately.");
  }
  if (!EMAIL.test(email)) throw new Error(`${email} doesn't look like an email address.`);

  const existing = await findUser(email);
  if (existing) {
    throw new Error(
      `${email} already has a FinAI account (${existing.name}, created ${fmt(existing.createdAt)} UTC). ` +
        "If it's yours, run this again without --create to give it access.",
    );
  }

  // Loaded only here: the auth library isn't needed for the other commands.
  const { auth } = await import("../src/lib/auth");
  const { createPasswordAccount } = await import("../src/lib/auth/create-account");
  const { minPasswordLength: min, maxPasswordLength: max } = (await auth.$context).password.config;

  const name = (await ask("Name: ")).trim();
  if (!name) throw new Error("A name is needed. Nothing was created.");
  const password = await askHidden(`Password (${min}–${max} characters, hidden): `);
  if (password.length < min || password.length > max) {
    throw new Error(`The password must be ${min}–${max} characters. Nothing was created.`);
  }
  if ((await askHidden("Type it again: ")) !== password) {
    throw new Error("The passwords didn't match. Nothing was created.");
  }

  const user = await createPasswordAccount({ email, name, password });
  await grant(user.id, `${email} (${name}, new account)`);
  console.log(
    "Sign in at /login with this email and the password you just typed, then open /admin.",
  );
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--list")) return list();

  const email = args
    .find((a) => !a.startsWith("--"))
    ?.trim()
    .toLowerCase();
  if (!email) {
    console.error("Usage: pnpm admin:grant <email> [--create | --revoke] | --list");
    process.exitCode = 1;
    return;
  }
  if (args.includes("--create")) return create(email);

  const user = await findUser(email);
  if (!user) {
    console.error(
      `No FinAI account uses ${email}. Ask them to sign in once, or add --create to make one.`,
    );
    process.exitCode = 1;
    return;
  }
  const who = `${email} (${user.name}, account created ${fmt(user.createdAt)} UTC)`;

  if (args.includes("--revoke")) {
    const gone = await database()
      .delete(platformAdmins)
      .where(eq(platformAdmins.userId, user.id))
      .returning({ userId: platformAdmins.userId });
    console.log(gone.length ? `Removed super admin: ${who}` : `${who} wasn't a super admin.`);
    return;
  }

  await grant(user.id, who);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => process.exit());
