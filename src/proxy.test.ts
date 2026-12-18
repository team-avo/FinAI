import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isPortalPage, proxy } from "./proxy";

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

describe("proxy", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("lets Google's Gmail notices through without a session, but not Gmail sign-in", () => {
    vi.stubEnv("DATABASE_URL", "postgres://example");
    const push = proxy(
      new NextRequest("https://finai.example/api/gmail/push?token=t", { method: "POST" }),
    );
    expect(push.headers.get("x-middleware-next")).toBe("1");
    const connect = proxy(new NextRequest("https://finai.example/api/gmail/connect"));
    expect(connect.status).toBe(307);
    expect(connect.headers.get("location")).toContain("/login");
  });
});
