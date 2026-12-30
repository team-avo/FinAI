import { describe, expect, it } from "vitest";
import { isDarkOnlyPage } from "./theme";

describe("isDarkOnlyPage", () => {
  it("keeps public pages, sign-in and the admin portal dark", () => {
    for (const p of ["/", "/login", "/signup", "/signup/security", "/invite/abc", "/admin/reports"])
      expect(isDarkOnlyPage(p), p).toBe(true);
  });

  it("lets every portal page follow the chosen theme", () => {
    for (const p of ["/dashboard", "/approvals", "/clients/12", "/invoices/9", "/settings"])
      expect(isDarkOnlyPage(p), p).toBe(false);
  });

  it("matches whole path parts only", () => {
    expect(isDarkOnlyPage("/administrators")).toBe(false);
  });
});
