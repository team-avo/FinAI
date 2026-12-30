/**
 * The light theme is for the signed-in portal. The public pages, sign-in and
 * sign-up, and the pency.ai team's admin portal are designed dark only.
 */
const DARK_ONLY = ["/login", "/signup", "/invite", "/privacy", "/explainer", "/admin"];

export function isDarkOnlyPage(pathname: string): boolean {
  return pathname === "/" || DARK_ONLY.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}
