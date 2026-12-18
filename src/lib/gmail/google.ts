/**
 * Google sign-in and the Gmail API, over plain fetch (no Google SDK).
 *
 * FinAI asks only for gmail.readonly: it can search and read email, never
 * send, change or delete it. GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET are the
 * FinAI app's identity with Google (a Google Cloud OAuth client).
 */

export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const GMAIL_URL = "https://gmail.googleapis.com/gmail/v1/users/me";

/** Google no longer accepts the refresh token: the person must connect again. */
export class GmailAuthError extends Error {
  override name = "GmailAuthError";
}

export function googleConfigured(): boolean {
  return Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
}

function creds() {
  const clientId = process.env.GOOGLE_CLIENT_ID;
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET;
  if (!clientId || !clientSecret) {
    throw new Error("GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET must be set to connect Gmail.");
  }
  return { clientId, clientSecret };
}

export function gmailAuthorizationUrl(args: { state: string; redirectUri: string }): string {
  const url = new URL(AUTH_URL);
  url.search = new URLSearchParams({
    client_id: creds().clientId,
    redirect_uri: args.redirectUri,
    response_type: "code",
    scope: GMAIL_SCOPE,
    // A refresh token, so FinAI can check new email while nobody is signed in.
    access_type: "offline",
    prompt: "consent",
    state: args.state,
  }).toString();
  return url.toString();
}

async function tokenRequest(params: Record<string, string>) {
  const res = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params),
    cache: "no-store",
  });
  const body = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    error?: string;
    error_description?: string;
  };
  if (body.error === "invalid_grant") {
    throw new GmailAuthError(body.error_description ?? "Google no longer accepts this connection.");
  }
  if (!res.ok || !body.access_token) {
    throw new Error(`Google sign-in failed: ${body.error_description ?? body.error ?? res.status}`);
  }
  return body as typeof body & { access_token: string };
}

export async function exchangeGmailCode(args: { code: string; redirectUri: string }) {
  const { clientId, clientSecret } = creds();
  const t = await tokenRequest({
    grant_type: "authorization_code",
    code: args.code,
    redirect_uri: args.redirectUri,
    client_id: clientId,
    client_secret: clientSecret,
  });
  return {
    accessToken: t.access_token,
    refreshToken: t.refresh_token ?? null,
    scope: t.scope ?? "",
  };
}

export async function refreshGmailAccessToken(refreshToken: string): Promise<string> {
  const { clientId, clientSecret } = creds();
  const t = await tokenRequest({
    grant_type: "refresh_token",
    refresh_token: refreshToken,
    client_id: clientId,
    client_secret: clientSecret,
  });
  return t.access_token;
}

/** Withdraw FinAI's access at Google. Best effort. */
export async function revokeGoogleToken(token: string): Promise<void> {
  await fetch(REVOKE_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ token }),
  }).catch(() => {});
}

async function gmail<T>(accessToken: string, path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${GMAIL_URL}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${accessToken}`,
      ...(init?.body ? { "Content-Type": "application/json" } : {}),
    },
    cache: "no-store",
  });
  if (res.status === 401) throw new GmailAuthError("Google refused the access token.");
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(
      `Gmail API ${path.split("?")[0]} failed (${res.status}): ${text.slice(0, 300)}`,
    );
  }
  return (await res.json()) as T;
}

export async function getGmailAddress(accessToken: string): Promise<string> {
  const p = await gmail<{ emailAddress: string }>(accessToken, "/profile");
  return p.emailAddress.toLowerCase();
}

/** Ids of the newest messages matching a Gmail search, newest first. */
export async function searchGmail(accessToken: string, q: string, max = 25): Promise<string[]> {
  const params = new URLSearchParams({ q, maxResults: String(max) });
  const r = await gmail<{ messages?: { id: string }[] }>(accessToken, `/messages?${params}`);
  return (r.messages ?? []).map((m) => m.id);
}

export interface GmailPart {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { attachmentId?: string; size?: number; data?: string };
  parts?: GmailPart[];
}

export interface GmailMessage {
  id: string;
  internalDate?: string;
  labelIds?: string[];
  payload?: GmailPart;
}

export function getGmailMessage(accessToken: string, id: string): Promise<GmailMessage> {
  return gmail<GmailMessage>(accessToken, `/messages/${encodeURIComponent(id)}?format=full`);
}

export async function getGmailAttachment(
  accessToken: string,
  messageId: string,
  attachmentId: string,
): Promise<Buffer> {
  const a = await gmail<{ data: string }>(
    accessToken,
    `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
  );
  return Buffer.from(a.data, "base64url");
}

/**
 * Ask Gmail to tell FinAI (through Google Pub/Sub) when the inbox changes.
 * Lasts up to 7 days; renewed daily by /api/cron/gmail.
 */
export async function watchGmail(accessToken: string, topicName: string): Promise<Date> {
  const r = await gmail<{ expiration: string }>(accessToken, "/watch", {
    method: "POST",
    body: JSON.stringify({ topicName, labelIds: ["INBOX"], labelFilterBehavior: "include" }),
  });
  return new Date(Number(r.expiration));
}

export async function stopWatchingGmail(accessToken: string): Promise<void> {
  await gmail(accessToken, "/stop", { method: "POST", body: "{}" }).catch(() => {});
}
