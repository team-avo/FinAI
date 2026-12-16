/**
 * Pure helpers for forwarded invoice emails: reading addresses, matching a
 * company's bills address and its allowed senders, and finding who the invoice
 * originally came from. No IO, so every case is unit-tested.
 */

export interface EmailAddress {
  name: string | null;
  email: string;
}

// The local part allows what RFC 5322 does, including Gmail's "+caf_=…=…" envelope senders.
const EMAIL_RE = /[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;

/** "Name <a@b.com>", "<a@b.com>", "a@b.com" or "Name [mailto:a@b.com]" → its parts. */
export function parseAddress(raw: string | null | undefined): EmailAddress | null {
  if (!raw) return null;
  const text = raw.replace(/\[mailto:([^\]]+)\]/i, "<$1>").trim();
  const email = text.match(EMAIL_RE)?.[0];
  if (!email) return null;
  const name = text
    .replace(/<[^>]*>/g, "")
    .replace(email, "")
    .replace(/["*]/g, "")
    .trim();
  return { name: name || null, email: email.toLowerCase() };
}

/** Every address in a header or list of headers ("a <x@y>, b@z"). */
export function parseAddressList(raw: string | string[] | null | undefined): string[] {
  if (!raw) return [];
  const parts = Array.isArray(raw) ? raw : [raw];
  const out: string[] = [];
  for (const part of parts) {
    for (const m of part.matchAll(new RegExp(EMAIL_RE, "g"))) out.push(m[0].toLowerCase());
  }
  return out;
}

/** The domain bills addresses live on, e.g. "bills.finai.advertout.in", or null if unset. */
export function inboxDomain(
  env: string | undefined = process.env.BILL_INBOX_DOMAIN,
): string | null {
  const d = env?.trim().toLowerCase().replace(/^@/, "");
  return d ? d : null;
}

/** The local parts ("advertout-k7m2") of recipients on the bills domain, "+tag" dropped. */
export function inboxLocalParts(recipients: string[], domain: string): string[] {
  const out = new Set<string>();
  for (const email of recipients) {
    const at = email.lastIndexOf("@");
    if (at < 1 || email.slice(at + 1).toLowerCase() !== domain) continue;
    out.add(email.slice(0, at).toLowerCase().split("+")[0]);
  }
  return [...out];
}

const LEGAL_SUFFIXES = /\b(private|pvt|limited|ltd|llp|inc)\b\.?/g;

/** "AdvertOut Media Pvt. Ltd." → "advertout-media": the readable start of a bills address. */
export function inboxSlug(name: string): string {
  let slug = name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(LEGAL_SUFFIXES, " ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  if (slug.length > 24) {
    // Cut at a word boundary where there is one.
    const cut = slug.slice(0, 25);
    slug = cut.lastIndexOf("-") > 0 ? cut.slice(0, cut.lastIndexOf("-")) : cut.slice(0, 24);
  }
  return slug || "company";
}

// No 0/o/1/l/i, so the address reads back unambiguously.
const SUFFIX_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";

/**
 * A new bills address for a company: its name plus four random characters, so
 * an address can't be guessed from the company name alone.
 */
export function newInboxLocalPart(name: string, random: () => number = Math.random): string {
  let suffix = "";
  for (let i = 0; i < 4; i++) {
    suffix += SUFFIX_ALPHABET[Math.floor(random() * SUFFIX_ALPHABET.length)];
  }
  return `${inboxSlug(name)}-${suffix}`;
}

/**
 * Free mail providers: "@gmail.com" as a sender rule would let anyone forward
 * to the company, so only full addresses are accepted at these domains.
 */
const PUBLIC_MAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "yahoo.com",
  "yahoo.co.in",
  "ymail.com",
  "rediffmail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "icloud.com",
  "me.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "zohomail.in",
  "zohomail.com",
  "gmx.com",
]);

export type SenderRule = { ok: true; pattern: string } | { ok: false; error: string };

/** Turn what someone typed in Settings into a sender rule: "a@b.com" or "@acme.in". */
export function normaliseSenderRule(input: string): SenderRule {
  const s = input.trim().toLowerCase();
  if (!s) return { ok: false, error: "Enter an email address or a domain." };
  if (s.includes("@") && !s.startsWith("@")) {
    const email = parseAddress(s)?.email;
    if (!email || email !== s)
      return { ok: false, error: `"${input.trim()}" isn't an email address.` };
    return { ok: true, pattern: email };
  }
  const domain = s.replace(/^@/, "");
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(domain)) {
    return { ok: false, error: `"${input.trim()}" isn't a domain like acme.in.` };
  }
  if (PUBLIC_MAIL_DOMAINS.has(domain)) {
    return {
      ok: false,
      error: `Anyone can have an @${domain} address, so add the full address instead (e.g. accounts@${domain}).`,
    };
  }
  return { ok: true, pattern: `@${domain}` };
}

/** "a.b+bills@x.com" → "a.b@x.com": a plus-tag doesn't change who sent it. */
function withoutPlusTag(email: string): string {
  const at = email.lastIndexOf("@");
  return `${email.slice(0, at).split("+")[0]}${email.slice(at)}`;
}

/** Is this address allowed by any of the rules (full addresses or "@domain")? */
export function senderAllowed(email: string, patterns: string[]): boolean {
  const addr = withoutPlusTag(email.trim().toLowerCase());
  const domain = addr.slice(addr.lastIndexOf("@") + 1);
  return patterns.some((raw) => {
    const p = raw.trim().toLowerCase();
    if (p.startsWith("@")) {
      const d = p.slice(1);
      return domain === d || domain.endsWith(`.${d}`);
    }
    return p.includes("@") && withoutPlusTag(p) === addr;
  });
}

/** Header names lowercased, so lookups don't depend on how a mail server spelled them. */
export function lowerHeaders(headers: Record<string, string> | null | undefined) {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers ?? {})) out[k.toLowerCase()] = String(v);
  return out;
}

/**
 * Addresses that may have forwarded this email. A manual forward comes from the
 * person themselves. Gmail's automatic forwarding keeps the vendor as the
 * sender, but names the forwarding account in X-Forwarded-For and in the
 * envelope sender ("me+caf_=…@gmail.com").
 */
export function forwarderCandidates(from: string, headers: Record<string, string>): string[] {
  const out: string[] = [];
  const push = (e: string | null | undefined) => {
    if (e && !out.includes(e)) out.push(e);
  };
  push(parseAddress(from)?.email);
  push(parseAddressList(headers["x-forwarded-for"])[0]);
  const returnPath = parseAddress(headers["return-path"])?.email;
  if (returnPath?.includes("+caf_")) push(returnPath.replace(/\+caf_[^@]*/, ""));
  return out;
}

/** Recipient addresses from every header a forward can leave the bills address in. */
export function recipientCandidates(
  lists: (string[] | null | undefined)[],
  headers: Record<string, string>,
): string[] {
  const out = new Set<string>();
  for (const list of lists) for (const e of parseAddressList(list ?? [])) out.add(e);
  for (const h of ["to", "cc", "x-forwarded-to", "delivered-to", "x-original-to"]) {
    for (const e of parseAddressList(headers[h])) out.add(e);
  }
  return [...out];
}

const ENTITIES: Record<string, string> = {
  "&lt;": "<",
  "&gt;": ">",
  "&amp;": "&",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
};

/** Plain text from an email's HTML, good enough to read a forwarded header block. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h\d|blockquote)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&(lt|gt|amp|quot|#39|nbsp);/g, (m) => ENTITIES[m] ?? m)
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const FORWARD_MARKERS = [
  /-{2,}\s*Forwarded message\s*-{2,}/i,
  /Begin forwarded message:/i,
  /-{2,}\s*Forwarded Message\s*-{2,}/i,
  /-{2,}\s*Original Message\s*-{2,}/i,
  /_{10,}/,
];
const FROM_LINE = /^[>\s]*\**From:\**\s*(.+)$/im;
const HEADER_LINE = /^[>\s]*\**(Sent|Date|Subject|To):\**/im;

/**
 * Who sent the email that was forwarded, from the header block Gmail, Outlook,
 * Apple Mail and Yahoo put at the top of a forward:
 *
 *   ---------- Forwarded message ---------
 *   From: Acme Billing <billing@acme.in>
 */
export function originalSender(text: string | null | undefined): EmailAddress | null {
  if (!text) return null;
  for (const marker of FORWARD_MARKERS) {
    const m = marker.exec(text);
    if (!m) continue;
    const block = text
      .slice(m.index + m[0].length)
      .split("\n")
      .slice(0, 15)
      .join("\n");
    const from = FROM_LINE.exec(block);
    if (from) return parseAddress(from[1]);
  }
  // No marker: a "From:" line followed closely by other header lines.
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const from = FROM_LINE.exec(lines[i]);
    if (!from) continue;
    if (lines.slice(i + 1, i + 5).some((l) => HEADER_LINE.test(l))) return parseAddress(from[1]);
  }
  return null;
}

export interface ForwardingConfirmation {
  code: string;
  /** The Gmail account asking to forward to the bills address. */
  requester: string | null;
}

/**
 * Gmail's "Forwarding Confirmation" email: before Gmail forwards anything
 * automatically, it sends the new address a code the account owner must enter.
 */
export function gmailForwardingConfirmation(
  from: string,
  subject: string | null | undefined,
  text: string | null | undefined,
): ForwardingConfirmation | null {
  if (parseAddress(from)?.email !== "forwarding-noreply@google.com") return null;
  const s = subject ?? "";
  const body = text ?? "";
  const code = /\(#(\d{6,12})\)/.exec(s)?.[1] ?? /Confirmation code:\s*(\d{6,12})/i.exec(body)?.[1];
  if (!code) return null;
  const requester =
    parseAddress(/Receive Mail from\s+(\S+)/i.exec(s)?.[1])?.email ??
    parseAddress(/^\s*(\S+@\S+)\s+has requested/im.exec(body)?.[1])?.email ??
    null;
  return { code, requester };
}
