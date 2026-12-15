import { describe, expect, it } from "vitest";
import {
  generateJoinCode,
  JOIN_CODE_ALPHABET,
  JOIN_CODE_LENGTH,
  maskPhone,
  parseJoinCode,
  toE164,
  waJoinLink,
} from "./join-code";

describe("toE164", () => {
  it("adds the + to the digits Meta sends", () => {
    expect(toE164("919812345678")).toBe("+919812345678");
  });

  it("accepts the ways people write a full number", () => {
    for (const raw of [
      "+91 98123 45678",
      "+91-98123-45678",
      "(+91) 98123.45678",
      "0091 98123 45678",
      "  +919812345678 ",
    ]) {
      expect(toE164(raw)).toBe("+919812345678");
    }
    expect(toE164("+1 (415) 555-0123")).toBe("+14155550123");
  });

  it("refuses numbers that can't be E.164 instead of guessing", () => {
    for (const raw of [
      "",
      "abc",
      "098123 45678", // local, with a trunk 0
      "1234567", // too short
      "+1234567890123456", // 16 digits
      "+0919812345678", // country codes don't start with 0
    ]) {
      expect(toE164(raw)).toBeNull();
    }
  });
});

describe("maskPhone", () => {
  it("shows only the last 4 digits", () => {
    expect(maskPhone("+919812345678")).toBe("•••• 5678");
    expect(maskPhone("91 98123 45678")).toBe("•••• 5678");
  });
});

describe("generateJoinCode", () => {
  it("makes codes of the agreed length from the unambiguous alphabet", () => {
    for (let i = 0; i < 200; i++) {
      const code = generateJoinCode();
      expect(code).toHaveLength(JOIN_CODE_LENGTH);
      for (const ch of code) expect(JOIN_CODE_ALPHABET).toContain(ch);
      expect(code).not.toMatch(/[01OIL]/);
    }
  });

  it("doesn't repeat itself", () => {
    const codes = new Set(Array.from({ length: 1000 }, generateJoinCode));
    expect(codes.size).toBe(1000);
  });

  it("round-trips through the JOIN message", () => {
    const code = generateJoinCode();
    expect(parseJoinCode(`JOIN ${code}`)).toBe(code);
  });
});

describe("parseJoinCode", () => {
  it("reads the message the wa.me link pre-fills", () => {
    expect(parseJoinCode("JOIN K7QW2MHD")).toBe("K7QW2MHD");
  });

  it("forgives case, spacing and a dash typed by hand", () => {
    for (const text of [
      "join k7qw2mhd",
      "Join K7QW-2MHD",
      "  JOIN   K7QW 2MHD  ",
      "JOIN: K7QW2MHD",
      "join\nK7QW2MHD",
    ]) {
      expect(parseJoinCode(text)).toBe("K7QW2MHD");
    }
  });

  it("ignores messages that aren't a join code", () => {
    for (const text of [
      "",
      "K7QW2MHD",
      "JOINK7QW2MHD",
      "join the meeting at 5",
      "Can you join me on a call?",
      "JOIN K7QW2MH", // too short
      "JOIN K7QW2MHDX", // too long
      "JOIN K7QW2MH0", // 0 is never in a code
      "please JOIN K7QW2MHD",
    ]) {
      expect(parseJoinCode(text)).toBeNull();
    }
  });
});

describe("waJoinLink", () => {
  it("opens a chat with FinAI with the JOIN message typed in", () => {
    expect(waJoinLink("+91 98000 00000", "K7QW2MHD")).toBe(
      "https://wa.me/919800000000?text=JOIN%20K7QW2MHD",
    );
  });
});
