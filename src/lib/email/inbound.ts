import { Resend } from "resend";

/**
 * Receiving email through Resend: verify the `email.received` webhook, then
 * fetch the body, headers and attachments (the webhook carries none of them).
 */

/** The `data` of an `email.received` webhook event. */
export interface ReceivedEmailEvent {
  email_id: string;
  from: string;
  to?: string[];
  cc?: string[];
  bcc?: string[];
  /** Addresses from the `for` clause of the Received headers: where a forward was really delivered. */
  received_for?: string[];
  subject?: string;
}

export interface ReceivedEmail {
  id: string;
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  text: string | null;
  html: string | null;
  headers: Record<string, string>;
}

export interface ReceivedAttachment {
  id: string;
  filename: string | null;
  contentType: string;
  size: number;
  /** "attachment" or "inline" (an image in the body, such as a logo). */
  disposition: string | null;
  downloadUrl: string;
}

let client: Resend | null = null;
function resend(): Resend {
  if (client) return client;
  const key = process.env.RESEND_API_KEY;
  if (!key) throw new Error("RESEND_API_KEY is not configured: can't read received email.");
  client = new Resend(key);
  return client;
}

/**
 * Check a webhook request is from Resend (Svix signature over the raw body)
 * and return its event, or null if the signature or secret is missing or wrong.
 */
export function verifyInboundWebhook(
  body: string,
  headers: { id: string | null; timestamp: string | null; signature: string | null },
): { type: string; data: unknown } | null {
  const secret = process.env.RESEND_WEBHOOK_SECRET;
  if (!secret || !headers.id || !headers.timestamp || !headers.signature) return null;
  try {
    // verify() only uses the webhook's signing secret; the constructor insists on a key.
    return new Resend(process.env.RESEND_API_KEY || "re_verify_only").webhooks.verify({
      payload: body,
      headers: { id: headers.id, timestamp: headers.timestamp, signature: headers.signature },
      webhookSecret: secret,
    }) as { type: string; data: unknown };
  } catch {
    return null;
  }
}

export async function getReceivedEmail(id: string): Promise<ReceivedEmail> {
  const { data, error } = await resend().emails.receiving.get(id);
  if (error || !data)
    throw new Error(`Resend: couldn't fetch received email ${id}: ${error?.message}`);
  return {
    id: data.id,
    from: data.from,
    to: data.to ?? [],
    cc: data.cc ?? [],
    bcc: data.bcc ?? [],
    subject: data.subject ?? "",
    text: data.text,
    html: data.html,
    headers: data.headers ?? {},
  };
}

export async function listReceivedAttachments(emailId: string): Promise<ReceivedAttachment[]> {
  const { data, error } = await resend().emails.receiving.attachments.list({ emailId });
  if (error || !data) {
    throw new Error(`Resend: couldn't list attachments of ${emailId}: ${error?.message}`);
  }
  return data.data.map((a) => ({
    id: a.id,
    filename: a.filename ?? null,
    contentType: a.content_type,
    size: a.size,
    disposition: a.content_disposition ?? null,
    downloadUrl: a.download_url,
  }));
}

/** Download an attachment from its short-lived signed URL. */
export async function downloadAttachment(a: ReceivedAttachment): Promise<Buffer> {
  const res = await fetch(a.downloadUrl, { cache: "no-store" });
  if (!res.ok) throw new Error(`Resend: attachment download failed (${res.status})`);
  return Buffer.from(await res.arrayBuffer());
}
