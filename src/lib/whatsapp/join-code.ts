import { randomInt } from "node:crypto";
import { normalizePhone } from "./invoice-sender";

/**
 * Pure helpers for linking a WhatsApp number to a company: phone numbers in
 * E.164, the one-time joining codes, and the message the join link fills in.
 * No DB or network, so they're unit-tested on their own.
 */

/** Letters and digits that can't be misread for each other: no 0/O or 1/I/L. */
export const JOIN_CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const JOIN_CODE_LENGTH = 8;
/** A code works for a day. */
export const JOIN_CODE_TTL_MS = 24 * 60 * 60 * 1000;

const CODE_SHAPE = new RegExp(`^[${JOIN_CODE_ALPHABET}]{${JOIN_CODE_LENGTH}}$`);

/** A fresh random code, e.g. "K7QW2MHD" (31^8 ≈ 8.5 × 10^11 possibilities). */
export function generateJoinCode(): string {
  let code = "";
  for (let i = 0; i < JOIN_CODE_LENGTH; i++) {
    code += JOIN_CODE_ALPHABET[randomInt(JOIN_CODE_ALPHABET.length)];
  }
  return code;
}

/** "K7QW-2MHD": a code as people read and type it. The dash is optional when typed. */
export function formatJoinCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

/** A code as typed: two halves of four, with or without a dash or space between. */
const TYPED_CODE = "([A-Za-z0-9]{4})[\\s-]?([A-Za-z0-9]{4})";
const JOINING_CODE_PHRASE = new RegExp(
  `\\bjoin(?:ing)?\\s+code\\b(?:\\s+is)?[\\s:#-]*${TYPED_CODE}(?![A-Za-z0-9])`,
  "i",
);
const ONLY_A_CODE = new RegExp(`^\\s*${TYPED_CODE}\\s*[.!]?\\s*$`);

function toCode(first: string, second: string): string | null {
  const code = `${first}${second}`.toUpperCase();
  return CODE_SHAPE.test(code) ? code : null;
}

/**
 * The code in a message asking to join, or null when the message isn't one:
 * the message the join link fills in ("… My joining code is K7QW-2MHD."), or
 * "JOIN <code>" from links made before that. Case doesn't matter, and nor do a
 * dash or spaces inside the code, so a code typed by hand works too.
 */
export function parseJoinCode(text: string): string | null {
  const legacy = /^\s*join\b[\s:#-]*(.+?)\s*$/i.exec(text);
  if (legacy) {
    const code = legacy[1].replace(/[\s-]/g, "").toUpperCase();
    if (CODE_SHAPE.test(code)) return code;
  }
  const phrase = JOINING_CODE_PHRASE.exec(text);
  return phrase ? toCode(phrase[1], phrase[2]) : null;
}

/**
 * A message that is only a code ("K7QW-2MHD"), as someone might type it from
 * the screen. Only a number that isn't linked yet should be read this way: from
 * a linked number, a word like "EXPENSES" is a question, not a code.
 */
export function parseTypedJoinCode(text: string): string | null {
  const match = ONLY_A_CODE.exec(text);
  return match ? toCode(match[1], match[2]) : null;
}

/** One line, at most `max` characters: a name or company as it goes into a message. */
function oneLine(value: string | null | undefined, max: number): string {
  return (value ?? "").replace(/\s+/g, " ").trim().slice(0, max).trim();
}

/** Who is joining and their company, as the join message describes them. */
export interface JoinDetails {
  /** The person joining, when FinAI knows them. */
  name?: string | null;
  /** An owner made the code for a teammate, rather than for their own number. */
  teammate?: boolean;
  orgName: string;
  gstin?: string | null;
  city?: string | null;
  state?: string | null;
  /** The plan the company signed up for: basic, pro or exclusive. */
  plan?: string | null;
}

const PLAN_LABEL: Record<string, string> = { basic: "Basic", pro: "Pro", exclusive: "Exclusive" };

/**
 * The message the join link fills in, sent by the person joining. Only the
 * code links the number: the name, company and plan make it read like a real
 * request, and aren't trusted (they can be edited before it's sent). Lines
 * FinAI has nothing for are left out.
 *
 *   Hi pency.ai, I'm Asha Rao from Acme Traders, and here are my organization details.
 *
 * or, from a teammate:
 *
 *   Hi pency.ai, I'm Ravi Kumar, a team member at Acme Traders, and I'm joining
 *   FinAI on WhatsApp as well. Here are my organization details.
 *
 * then:
 *
 *   Company: Acme Traders
 *   GSTIN: 09AAKCT4821M1ZT
 *   Location: Noida, Uttar Pradesh
 *   Plan: Pro
 *
 *   My joining code is K7QW-2MHD.
 */
export function joinMessage(code: string, who: JoinDetails): string {
  const name = oneLine(who.name, 60);
  const org = oneLine(who.orgName, 80);
  const gstin = oneLine(who.gstin, 15).toUpperCase();
  const place = [oneLine(who.city, 60), oneLine(who.state, 60)].filter(Boolean).join(", ");
  const plan = PLAN_LABEL[who.plan ?? ""];

  const intro = who.teammate
    ? `Hi pency.ai, I'm ${name ? `${name}, ` : ""}a team member at ${org || "my company"}, and I'm joining pency.ai on WhatsApp as well. Here are my organization details.`
    : name
      ? `Hi pency.ai, I'm ${name}${org ? ` from ${org}` : ""}, and here are my organization details.`
      : `Hi pency.ai, I'm joining ${org || "my company"} on pency.ai, and here are my organization details.`;
  const details = [
    org && `Company: ${org}`,
    gstin && `GSTIN: ${gstin}`,
    place && `Location: ${place}`,
    plan && `Plan: ${plan}`,
  ].filter(Boolean);
  return [intro, details.join("\n"), `My joining code is ${formatJoinCode(code)}.`]
    .filter(Boolean)
    .join("\n\n");
}

/**
 * A phone number in E.164 ("+919812345678"), or null if it can't be one.
 * Meta sends the sender as digits with the country code and no "+"; people
 * also write "+91 98123 45678" or "0091 98123 45678". The digits must start
 * with the country code: a local number ("098123 45678") is refused, not guessed.
 */
export function toE164(raw: string): string | null {
  const trimmed = raw.trim();
  let digits = normalizePhone(trimmed);
  if (!trimmed.startsWith("+") && digits.startsWith("00")) digits = digits.slice(2);
  return /^[1-9]\d{7,14}$/.test(digits) ? `+${digits}` : null;
}

/** "•••• 5678": enough to tell numbers apart without showing them. */
export function maskPhone(phone: string): string {
  return `•••• ${normalizePhone(phone).slice(-4)}`;
}

/** The wa.me link that opens a chat with FinAI with the join message typed in. */
export function waJoinLink(finaiNumber: string, code: string, who: JoinDetails): string {
  return `https://wa.me/${normalizePhone(finaiNumber)}?text=${encodeURIComponent(joinMessage(code, who))}`;
}
