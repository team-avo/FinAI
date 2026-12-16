import { describe, expect, it } from "vitest";
import {
  looksLikePassword,
  passwordCandidates,
  withoutPassword,
  withoutPasswordAttempts,
} from "./pdf-password";

describe("looksLikePassword", () => {
  it("takes one word, never a sentence", () => {
    expect(looksLikePassword(" ABCD1234 ")).toBe(true);
    expect(looksLikePassword("kart0101")).toBe(true);
    expect(looksLikePassword("what came in this week")).toBe(false);
    expect(looksLikePassword("")).toBe(false);
    expect(looksLikePassword("x".repeat(65))).toBe(false);
  });
});

describe("passwordCandidates", () => {
  it("tries what follows 'password' first, then the words", () => {
    expect(passwordCandidates("HDFC current, password: ABCD1234")[0]).toBe("ABCD1234");
    expect(passwordCandidates("pwd is kart0101.")[0]).toBe("kart0101");
    expect(passwordCandidates("ABCD1234")).toEqual(["ABCD1234"]);
    expect(passwordCandidates("HDFC current ABCD1234")).toEqual(
      expect.arrayContaining(["HDFC", "current", "ABCD1234"]),
    );
    expect(passwordCandidates("")).toEqual([]);
  });

  it("never tries the word 'password' itself", () => {
    expect(passwordCandidates("password: ABCD1234")).not.toContain("password");
  });
});

describe("withoutPassword", () => {
  it("takes the password out of the message, and the word that introduced it", () => {
    expect(withoutPassword("HDFC current account, password: ABCD1234", "ABCD1234")).toBe(
      "HDFC current account",
    );
    expect(withoutPassword("ABCD1234", "ABCD1234")).toBe("");
    expect(withoutPassword("pwd ABCD1234 for the HDFC one", "ABCD1234")).toBe("for the HDFC one");
  });
});

describe("withoutPasswordAttempts", () => {
  it("drops what may be a wrong password, keeping the rest", () => {
    expect(withoutPasswordAttempts("wrong123")).toBe("");
    expect(withoutPasswordAttempts("HDFC current account, password: wrong123")).toBe(
      "HDFC current account,",
    );
    expect(withoutPasswordAttempts("HDFC current account")).toBe("HDFC current account");
  });
});
