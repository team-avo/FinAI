/** Where FinAI is served, for OAuth redirects (must match Google Cloud's list). */
export function appBaseUrl(req: Request): string {
  return process.env.NEXT_PUBLIC_APP_URL?.replace(/\/$/, "") ?? new URL(req.url).origin;
}

export const gmailCallbackUrl = (req: Request) => `${appBaseUrl(req)}/api/gmail/callback`;

/** Back to Settings → Integrations, with a result for the Gmail card to show. */
export function settingsUrl(req: Request, result: { connected: true } | { error: string }): URL {
  const url = new URL(`${appBaseUrl(req)}/settings`);
  url.searchParams.set("tab", "integrations");
  if ("error" in result) url.searchParams.set("gmail_error", result.error);
  else url.searchParams.set("gmail_connected", "1");
  return url;
}
