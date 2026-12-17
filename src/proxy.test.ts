import { describe, expect, it } from "vitest";
import { isPortalPage } from "./proxy";

describe("isPortalPage", () => {
  it("opens the portal pages", () => {
    for (const p of [
      "/dashboard",
      "/approvals",
      "/settings",
      "/clients",
      "/clients/abc123",
      "/invoices",
      "/invoices/1234567000000098001",
      "/journals",
      "/journals/new",
      "/bank",
      "/payments",
      "/expenses",
      "/reports",
      "/activity",
      "/admin/signups",
    ]) {
      expect(isPortalPage(p), p).toBe(true);
    }
  });

  it("keeps the older feature pages and creation forms closed", () => {
    for (const p of [
      "/",
      "/invoices/new",
      "/invoices/abc/edit",
      "/bankx",
      "/expenses/new",
      "/contacts",
      "/items",
      "/money-check",
      "/clientsx",
      "/reports-old",
    ]) {
      expect(isPortalPage(p), p).toBe(false);
    }
  });
});
