import { describe, expect, it } from "vitest";
import { normalizePhone, parseDecisionText } from "./invoice-sender";

describe("normalizePhone", () => {
  it("strips spaces, plus signs and punctuation", () => {
    expect(normalizePhone("+91 98123-45678")).toBe("919812345678");
    expect(normalizePhone("919812345678")).toBe("919812345678");
  });
});

describe("parseDecisionText", () => {
  it("reads common approvals", () => {
    for (const t of ["yes", "YES", " Approve ", "ok", "send", "confirm"]) {
      expect(parseDecisionText(t)).toBe("approve");
    }
  });
  it("reads common rejections", () => {
    for (const t of ["no", "N", "reject", "cancel", "decline"]) {
      expect(parseDecisionText(t)).toBe("reject");
    }
  });
  it("returns null for anything else (falls through to the agent)", () => {
    for (const t of ["create an invoice for Acme", "maybe", "yeah sure later", ""]) {
      expect(parseDecisionText(t)).toBeNull();
    }
  });
});
