/**
 * Passwords for locked statement PDFs, sent on WhatsApp either with the file
 * ("password: ABCD1234") or as the next message. A password is only ever used
 * to open the file: these helpers keep it out of everything that's stored or
 * sent to the AI.
 */

const PASSWORD_WORD = /\b(?:password|passwd|pwd|pw|pass)\b/i;
const PASSWORD_PHRASE = /\b(?:password|passwd|pwd|pw|pass)\b\s*(?:is\b|:|=|-)?\s*(\S+)/gi;

/** A reply that could be a password: one word, no spaces. */
export function looksLikePassword(text: string): boolean {
  const t = text.trim();
  return t.length >= 1 && t.length <= 64 && !/\s/.test(t);
}

const trimPunctuation = (word: string) =>
  word.replace(/^["'“‘(]+/, "").replace(/["'”’).,;:!]+$/, "");

/**
 * What in a message sent with a locked PDF could be its password, most
 * likely first: what follows "password", the whole message if it's one word,
 * then each word (people write "HDFC current, ABCD1234").
 */
export function passwordCandidates(caption: string): string[] {
  const text = caption.trim();
  if (!text) return [];
  const out = new Set<string>();
  for (const m of text.matchAll(PASSWORD_PHRASE)) {
    const word = trimPunctuation(m[1]);
    if (word) out.add(word);
  }
  if (looksLikePassword(text)) out.add(text);
  for (const word of text.split(/\s+/)) {
    const w = trimPunctuation(word);
    if (w.length >= 4 && w.length <= 64 && !PASSWORD_WORD.test(w)) out.add(w);
  }
  return [...out].slice(0, 12);
}

/** The message with the password taken out, so it can be kept and read by the AI. */
export function withoutPassword(caption: string, password: string): string {
  return caption
    .split(password)
    .join("")
    .replace(/\b(?:password|passwd|pwd|pw|pass)\b\s*(?:is\b|:|=|-)?\s*(?=$|[\s,.;])/gi, "")
    .replace(/\s+([,.;])/g, "$1")
    .replace(/^[\s,.;:-]+|[\s,;:-]+$/g, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * A message sent with a locked PDF that didn't open it may still hold a wrong
 * password. Keep only what's clearly not one: drop a lone word, and anything
 * after "password".
 */
export function withoutPasswordAttempts(caption: string): string {
  const text = caption.trim();
  if (!text || looksLikePassword(text)) return "";
  return text
    .replace(PASSWORD_PHRASE, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}
