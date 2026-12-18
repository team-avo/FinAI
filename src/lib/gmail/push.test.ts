import { afterEach, describe, expect, it, vi } from "vitest";
import { pushEmailAddress, pushTokenValid } from "./push";

describe("Gmail push notices", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("accepts only the configured token", () => {
    expect(pushTokenValid("abc")).toBe(false);
    vi.stubEnv("GMAIL_PUSH_TOKEN", "the-push-token");
    expect(pushTokenValid("the-push-token")).toBe(true);
    expect(pushTokenValid("the-push-tokeN")).toBe(false);
    expect(pushTokenValid(null)).toBe(false);
  });

  it("reads the Gmail address out of a Pub/Sub push", () => {
    const data = Buffer.from(
      JSON.stringify({ emailAddress: "Owner@Gmail.com", historyId: "9" }),
    ).toString("base64");
    expect(pushEmailAddress({ message: { data } })).toBe("owner@gmail.com");
    expect(pushEmailAddress({ message: { data: "not json" } })).toBeNull();
    expect(pushEmailAddress(null)).toBeNull();
  });
});
