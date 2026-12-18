import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createOAuthState, readOAuthState } from "./oauth-state";

const ids = { userId: "u1", orgId: "o1" };

describe("OAuth state", () => {
  beforeEach(() => vi.stubEnv("BETTER_AUTH_SECRET", "test-secret"));
  afterEach(() => vi.unstubAllEnvs());

  it("reads back the user and company it was made for", () => {
    expect(readOAuthState(createOAuthState(ids, "gmail"), "gmail")).toEqual(ids);
  });

  it("refuses a state for another purpose, an old one, or a changed one", () => {
    const now = Date.now();
    const state = createOAuthState(ids, "gmail", now);
    expect(readOAuthState(state, "zoho", now)).toBeNull();
    expect(readOAuthState(state, "gmail", now + 11 * 60 * 1000)).toBeNull();
    const forged = `${Buffer.from(JSON.stringify({ ...ids, userId: "u2", ts: now })).toString("base64url")}.${state.split(".")[1]}`;
    expect(readOAuthState(forged, "gmail", now)).toBeNull();
    expect(readOAuthState("nonsense", "gmail", now)).toBeNull();
  });
});
