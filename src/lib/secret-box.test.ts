import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openSecret, sealSecret } from "./secret-box";

describe("secret box", () => {
  beforeEach(() => vi.stubEnv("BETTER_AUTH_SECRET", "test-secret-for-the-secret-box"));
  afterEach(() => vi.unstubAllEnvs());

  it("opens what it sealed, and never stores the plain text", () => {
    const sealed = sealSecret("1//refresh-token", "gmail");
    expect(sealed).not.toContain("refresh-token");
    expect(sealed.startsWith("v1.")).toBe(true);
    expect(openSecret(sealed, "gmail")).toBe("1//refresh-token");
  });

  it("seals the same text differently each time", () => {
    expect(sealSecret("x", "gmail")).not.toBe(sealSecret("x", "gmail"));
  });

  it("refuses a changed box, another purpose or another key", () => {
    const sealed = sealSecret("1//refresh-token", "gmail");
    const parts = sealed.split(".");
    parts[3] = Buffer.from("tampered").toString("base64url");
    expect(() => openSecret(parts.join("."), "gmail")).toThrow();
    expect(() => openSecret(sealed, "zoho")).toThrow();
    vi.stubEnv("BETTER_AUTH_SECRET", "another-secret");
    expect(() => openSecret(sealed, "gmail")).toThrow();
  });
});
