import { describe, expect, it } from "vitest";
import { brokenPasswordRules } from "./password-rules";

const who = { name: "Meera Nair", email: "meera.n@kaveri.example", phone: "+919876543210" };

describe("brokenPasswordRules", () => {
  it("passes a long password with a letter and a number", () => {
    expect(brokenPasswordRules("river-stone-42-blue", who)).toEqual([]);
  });

  it("needs 10 characters", () => {
    expect(brokenPasswordRules("short1", who)).toContain("length");
  });

  it("needs a letter and a number", () => {
    expect(brokenPasswordRules("onlyletterslong", who)).toContain("letterAndNumber");
    expect(brokenPasswordRules("1234567890123", who)).toContain("letterAndNumber");
  });

  it("refuses the person's name, email or number", () => {
    expect(brokenPasswordRules("MeeraRocks2026", who)).toContain("personal");
    expect(brokenPasswordRules("kaveri-is-great-1", who)).not.toContain("personal");
    expect(brokenPasswordRules("x9876543210yz", who)).toContain("personal");
    expect(brokenPasswordRules("nair-and-sons-77", who)).toContain("personal");
  });
});
