import { randomInt } from "node:crypto";
import { normalizePhone } from "./invoice-sender";

/**
 * Pure helpers for linking a WhatsApp number to a company: phone numbers in
 * E.164 and the one-time "JOIN <code>" codes. No DB or network, so they're
 * unit-tested on their own.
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

/**
 * The code in a "JOIN <code>" message, or null when the message isn't one.
 * Case doesn't matter, and nor do a dash or spaces inside the code, so a code
 * typed by hand ("join k7qw-2mhd") works as well as the pre-filled message.
 */
export function parseJoinCode(text: string): string | null {
  const match = /^\s*join\b[\s:#-]*(.+?)\s*$/i.exec(text);
  if (!match) return null;
  const code = match[1].replace(/[\s-]/g, "").toUpperCase();
  return CODE_SHAPE.test(code) ? code : null;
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

/** The wa.me link that opens a chat with FinAI with "JOIN <code>" typed in. */
export function waJoinLink(finaiNumber: string, code: string): string {
  return `https://wa.me/${normalizePhone(finaiNumber)}?text=${encodeURIComponent(`JOIN ${code}`)}`;
}
