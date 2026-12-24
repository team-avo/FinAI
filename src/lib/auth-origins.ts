/**
 * The addresses FinAI is served from. Sign-in only accepts requests whose
 * origin is listed here, so a browser on either address can sign in while
 * pency.ai takes over from the old Vercel address. Drop the old one once
 * everyone has moved.
 */
export const FINAI_ADDRESSES = ["https://pency.ai", "https://finai-avo.vercel.app"];

/** The app's own address first, then the others, as bare origins with no repeats. */
export function trustedOrigins(appUrl = process.env.NEXT_PUBLIC_APP_URL): string[] {
  const origins = [appUrl, ...FINAI_ADDRESSES].flatMap((url) => {
    if (!url) return [];
    try {
      return [new URL(url).origin];
    } catch {
      return [];
    }
  });
  return [...new Set(origins)];
}
