import { createHash, createHmac, randomInt, timingSafeEqual } from "node:crypto";
import { and, count, desc, eq, gt, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { users, type WhatsAppCode, whatsappCodes, whatsappLinks } from "@/lib/db/schema";
import { sendTemplateMessage } from "@/lib/whatsapp/client";
import { maskPhone } from "@/lib/whatsapp/join-code";

/**
 * Six-digit codes sent on WhatsApp: the first step of sign-up (it proves the
 * number belongs to the person) and a way to sign in without a password.
 *
 * WhatsApp only lets a business message someone who hasn't written to it with
 * an approved template, so codes go out as the "authentication" template named
 * by WHATSAPP_CODE_TEMPLATE. Until that is set, codes are printed in the server
 * log on a developer's machine and refused everywhere else.
 */

export const CODE_TTL_MS = 10 * 60 * 1000;
/** How soon a new code can be asked for. */
export const RESEND_AFTER_MS = 30 * 1000;
/** Wrong codes allowed for one number before sign-up pauses for it… */
export const MAX_WRONG_CODES = 5;
/** …and for how long. */
export const PAUSE_MS = 15 * 60 * 1000;
export const CODES_PER_PHONE_PER_HOUR = 5;
export const CODES_PER_IP_PER_HOUR = 15;

export type CodePurpose = "signup" | "signin";

/** A problem with a code the person can do something about. Shown as-is. */
export class CodeError extends Error {
  constructor(
    readonly kind: "wrong" | "expired" | "used" | "paused" | "too_many" | "not_sent",
    message: string,
    readonly extra: { triesLeft?: number; retryAt?: number } = {},
  ) {
    super(message);
  }
}

function secret() {
  return process.env.BETTER_AUTH_SECRET ?? "dev-secret-change-before-production";
}

/** Keyed hash of a code, tied to its row so a hash can't be reused. */
export function hashCode(codeId: string, code: string): string {
  return createHmac("sha256", secret()).update(`${codeId}:${code}`).digest("hex");
}

export function hashIp(ip: string): string {
  const key = process.env.BETTER_AUTH_SECRET;
  const h = key ? createHmac("sha256", key) : createHash("sha256");
  return h.update(ip).digest("hex");
}

export function newCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, "0");
}

export { indianMobile, prettyIndianMobile } from "./phone";

/** When a number may try codes again, or null if it isn't paused. */
export async function pausedUntil(phone: string, now = new Date()): Promise<Date | null> {
  const since = new Date(now.getTime() - PAUSE_MS);
  const [row] = await db
    .select({
      wrong: sql<number>`coalesce(sum(${whatsappCodes.attempts}), 0)::int`,
      last: sql<Date | null>`max(${whatsappCodes.lastAttemptAt})`,
    })
    .from(whatsappCodes)
    .where(and(eq(whatsappCodes.phone, phone), gt(whatsappCodes.lastAttemptAt, since)));
  if (!row || row.wrong < MAX_WRONG_CODES || !row.last) return null;
  return new Date(new Date(row.last).getTime() + PAUSE_MS);
}

async function wrongCodesLately(phone: string, now: Date): Promise<number> {
  const since = new Date(now.getTime() - PAUSE_MS);
  const [row] = await db
    .select({ wrong: sql<number>`coalesce(sum(${whatsappCodes.attempts}), 0)::int` })
    .from(whatsappCodes)
    .where(and(eq(whatsappCodes.phone, phone), gt(whatsappCodes.lastAttemptAt, since)));
  return row?.wrong ?? 0;
}

function pausedError(until: Date): CodeError {
  const minutes = Math.max(1, Math.ceil((until.getTime() - Date.now()) / 60000));
  return new CodeError(
    "paused",
    `Too many wrong codes. To protect your number, try again in ${minutes} minute${minutes === 1 ? "" : "s"}.`,
    { retryAt: until.getTime() },
  );
}

/** Send the code. Returns WhatsApp's message id. */
async function sendCodeMessage(phone: string, code: string): Promise<string | null> {
  const template = process.env.WHATSAPP_CODE_TEMPLATE?.trim();
  if (template) {
    const res = (await sendTemplateMessage({
      to: phone.replace(/^\+/, ""),
      template,
      language: process.env.WHATSAPP_CODE_TEMPLATE_LANG?.trim() || "en",
      components: [
        { type: "body", parameters: [{ type: "text", text: code }] },
        // Authentication templates carry a "Copy code" button that needs the code too.
        {
          type: "button",
          sub_type: "url",
          index: "0",
          parameters: [{ type: "text", text: code }],
        },
      ],
    })) as { messages?: { id?: string }[] } | undefined;
    return res?.messages?.[0]?.id ?? null;
  }
  if (process.env.NODE_ENV === "development") {
    console.log(
      `[signup] WhatsApp code for ${maskPhone(phone)}: ${code} (WHATSAPP_CODE_TEMPLATE isn't set)`,
    );
    return null;
  }
  console.error("[signup] WHATSAPP_CODE_TEMPLATE isn't set, so sign-up codes can't be sent");
  throw new CodeError(
    "not_sent",
    "We can't send codes on WhatsApp right now. Please try again a little later.",
  );
}

/**
 * Make a code for `phone`, send it, and return its id. Refuses when the number
 * is paused, a code went out moments ago, or too many were asked for.
 */
export async function issueCode(args: {
  purpose: CodePurpose;
  phone: string;
  name?: string | null;
  email?: string | null;
  plan?: WhatsAppCode["plan"];
  userId?: string | null;
  ip?: string | null;
  now?: Date;
}): Promise<{ id: string; resendAt: number }> {
  const now = args.now ?? new Date();
  const paused = await pausedUntil(args.phone, now);
  if (paused) throw pausedError(paused);

  const hourAgo = new Date(now.getTime() - 60 * 60 * 1000);
  const [latest] = await db
    .select({ createdAt: whatsappCodes.createdAt })
    .from(whatsappCodes)
    .where(eq(whatsappCodes.phone, args.phone))
    .orderBy(desc(whatsappCodes.createdAt))
    .limit(1);
  if (latest && now.getTime() - latest.createdAt.getTime() < RESEND_AFTER_MS) {
    const retryAt = latest.createdAt.getTime() + RESEND_AFTER_MS;
    throw new CodeError(
      "too_many",
      "We just sent a code. You can ask for a new one in a few seconds.",
      {
        retryAt,
      },
    );
  }
  const [{ n: perPhone }] = await db
    .select({ n: count() })
    .from(whatsappCodes)
    .where(and(eq(whatsappCodes.phone, args.phone), gt(whatsappCodes.createdAt, hourAgo)));
  if (perPhone >= CODES_PER_PHONE_PER_HOUR) {
    throw new CodeError(
      "too_many",
      "That's a lot of codes for one number. Please try again in an hour.",
    );
  }
  const ipHash = args.ip ? hashIp(args.ip) : null;
  if (ipHash) {
    const [{ n: perIp }] = await db
      .select({ n: count() })
      .from(whatsappCodes)
      .where(and(eq(whatsappCodes.ipHash, ipHash), gt(whatsappCodes.createdAt, hourAgo)));
    if (perIp >= CODES_PER_IP_PER_HOUR) {
      throw new CodeError(
        "too_many",
        "Too many codes from this network. Please try again in an hour.",
      );
    }
  }

  const code = newCode();
  const [row] = await db
    .insert(whatsappCodes)
    .values({
      purpose: args.purpose,
      phone: args.phone,
      codeHash: "pending",
      name: args.name ?? null,
      email: args.email ?? null,
      plan: args.plan ?? null,
      userId: args.userId ?? null,
      ipHash,
      createdAt: now,
      expiresAt: new Date(now.getTime() + CODE_TTL_MS),
    })
    .returning({ id: whatsappCodes.id });
  await db
    .update(whatsappCodes)
    .set({ codeHash: hashCode(row.id, code) })
    .where(eq(whatsappCodes.id, row.id));

  let messageId: string | null;
  try {
    messageId = await sendCodeMessage(args.phone, code);
  } catch (err) {
    await db.delete(whatsappCodes).where(eq(whatsappCodes.id, row.id));
    if (err instanceof CodeError) throw err;
    console.error(
      "[signup] couldn't send a WhatsApp code:",
      err instanceof Error ? err.message : err,
    );
    throw new CodeError(
      "not_sent",
      "We couldn't send a WhatsApp message to this number. Check it and try again.",
    );
  }
  if (messageId) {
    await db.update(whatsappCodes).set({ messageId }).where(eq(whatsappCodes.id, row.id));
  }
  return { id: row.id, resendAt: now.getTime() + RESEND_AFTER_MS };
}

/**
 * Check a typed code. On success the code is used up and its row returned;
 * otherwise a CodeError says what went wrong and how many tries are left.
 */
export async function redeemCode(
  codeId: string,
  typed: string,
  now = new Date(),
): Promise<WhatsAppCode> {
  const [row] = await db.select().from(whatsappCodes).where(eq(whatsappCodes.id, codeId)).limit(1);
  if (!row) throw new CodeError("expired", "That code has expired. Ask for a new one.");
  if (row.usedAt)
    throw new CodeError("used", "That code has already been used. Ask for a new one.");

  const paused = await pausedUntil(row.phone, now);
  if (paused) throw pausedError(paused);
  if (row.expiresAt.getTime() < now.getTime()) {
    throw new CodeError("expired", "That code has expired. Ask for a new one.");
  }

  const expected = Buffer.from(row.codeHash);
  const given = Buffer.from(hashCode(row.id, typed.trim()));
  const matches = expected.length === given.length && timingSafeEqual(expected, given);
  if (!matches) {
    await db
      .update(whatsappCodes)
      .set({ attempts: sql`${whatsappCodes.attempts} + 1`, lastAttemptAt: now })
      .where(eq(whatsappCodes.id, row.id));
    const left = MAX_WRONG_CODES - (await wrongCodesLately(row.phone, now));
    if (left <= 0) throw pausedError(new Date(now.getTime() + PAUSE_MS));
    throw new CodeError(
      "wrong",
      `That code doesn’t match. You have ${left} ${left === 1 ? "try" : "tries"} left.`,
      { triesLeft: left },
    );
  }

  // Use it up, once: a second request with the same code finds usedAt set.
  const [used] = await db
    .update(whatsappCodes)
    .set({ usedAt: now })
    .where(and(eq(whatsappCodes.id, row.id), isNull(whatsappCodes.usedAt)))
    .returning();
  if (!used) throw new CodeError("used", "That code has already been used. Ask for a new one.");
  return used;
}

/** Whether WhatsApp said it couldn't deliver a code. */
export async function codeDelivery(codeId: string): Promise<{ error: string | null } | null> {
  const [row] = await db
    .select({ error: whatsappCodes.deliveryError })
    .from(whatsappCodes)
    .where(eq(whatsappCodes.id, codeId))
    .limit(1);
  return row ? { error: row.error } : null;
}

/**
 * WhatsApp's receipt for a message that didn't arrive. 131026 means the
 * number can't get WhatsApp messages (usually: it isn't on WhatsApp).
 */
export async function markCodeUndelivered(messageId: string, errorCode: number | null) {
  await db
    .update(whatsappCodes)
    .set({ deliveryError: errorCode === 131026 ? "not_on_whatsapp" : "failed" })
    .where(eq(whatsappCodes.messageId, messageId));
}

/** The account a WhatsApp number or email already belongs to, if any. */
export async function existingAccount(by: {
  phone?: string | null;
  email?: string | null;
}): Promise<{ userId: string; phone: string | null } | null> {
  if (by.phone) {
    const [link] = await db
      .select({ userId: whatsappLinks.userId, phone: whatsappLinks.phone })
      .from(whatsappLinks)
      .where(eq(whatsappLinks.phone, by.phone))
      .limit(1);
    if (link?.userId) return { userId: link.userId, phone: link.phone };
    // A number linked to a company but not to a person still can't sign up again.
    if (link) return { userId: "", phone: link.phone };
  }
  if (by.email) {
    const [user] = await db
      .select({ id: users.id })
      .from(users)
      .where(eq(sql`lower(${users.email})`, by.email.trim().toLowerCase()))
      .limit(1);
    if (user) {
      const [link] = await db
        .select({ phone: whatsappLinks.phone })
        .from(whatsappLinks)
        .where(eq(whatsappLinks.userId, user.id))
        .limit(1);
      return { userId: user.id, phone: link?.phone ?? null };
    }
  }
  return null;
}
