import { describe, expect, it } from "vitest";
import { trustedOrigins } from "./auth-origins";

describe("trustedOrigins", () => {
  it("accepts pency.ai and the old address while the app still points at the old one", () => {
    expect(trustedOrigins("https://finai-avo.vercel.app")).toEqual([
      "https://finai-avo.vercel.app",
      "https://pency.ai",
    ]);
  });

  it("keeps accepting the old address once the app points at pency.ai", () => {
    expect(trustedOrigins("https://pency.ai/")).toEqual([
      "https://pency.ai",
      "https://finai-avo.vercel.app",
    ]);
  });

  it("adds a local or preview address to the list", () => {
    expect(trustedOrigins("http://localhost:3000")).toEqual([
      "http://localhost:3000",
      "https://pency.ai",
      "https://finai-avo.vercel.app",
    ]);
  });

  it("ignores a missing or broken app address", () => {
    expect(trustedOrigins(undefined)).toEqual(["https://pency.ai", "https://finai-avo.vercel.app"]);
    expect(trustedOrigins("not a url")).toEqual([
      "https://pency.ai",
      "https://finai-avo.vercel.app",
    ]);
  });
});
