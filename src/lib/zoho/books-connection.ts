import { ZohoApiError } from "./client";

/** Zoho's answer for a record that isn't in the books (a wrong or deleted id). */
export function isZohoNotFound(err: unknown): boolean {
  if (!(err instanceof ZohoApiError)) return false;
  return err.status === 404 || (err.status === 400 && /exist/i.test(err.reason ?? ""));
}
