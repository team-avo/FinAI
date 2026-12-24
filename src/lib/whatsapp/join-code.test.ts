import { describe, expect, it } from "vitest";
import {
  formatJoinCode,
  generateJoinCode,
  JOIN_CODE_ALPHABET,
  JOIN_CODE_LENGTH,
  joinMessage,
  maskPhone,
  parseJoinCode,
  parseTypedJoinCode,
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

  it("round-trips through the join message and the old JOIN message", () => {
    const code = generateJoinCode();
    expect(parseJoinCode(joinMessage(code, { name: "Asha Rao", orgName: "Acme" }))).toBe(code);
    expect(parseJoinCode(joinMessage(code, { orgName: "Acme" }))).toBe(code);
    expect(parseJoinCode(`JOIN ${code}`)).toBe(code);
  });
});

describe("parseJoinCode", () => {
  it("reads the message the wa.me link pre-fills", () => {
    expect(
      parseJoinCode(
        "Hi pency.ai, I'm Asha Rao from Acme Traders, and here are my organization details.\n\nCompany: Acme Traders\nGSTIN: 09AAKCT4821M1ZT\nLocation: Noida, Uttar Pradesh\nPlan: Pro\n\nMy joining code is K7QW-2MHD.",
      ),
    ).toBe("K7QW2MHD");
  });

  it("reads the message even when it was edited before sending", () => {
    for (const text of [
      "Hello, joining code: k7qw2mhd",
      "my join code is K7QW 2MHD thanks",
      "Joining code K7QW-2MHD",
      "Hi pency.ai\nMy joining code is K7QW-2MHD!",
    ]) {
      expect(parseJoinCode(text)).toBe("K7QW2MHD");
    }
  });

  it("still reads the JOIN message that older links pre-filled", () => {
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
      "My joining code is K7QW-2MH0", // 0 is never in a code
      "My joining code is K7QW-2MHDX", // too long
      "What's the HSN code for printer toner?",
      "The joining date is 12 Dec",
    ]) {
      expect(parseJoinCode(text)).toBeNull();
    }
  });
});

describe("parseTypedJoinCode", () => {
  it("reads a code typed on its own", () => {
    for (const text of ["K7QW-2MHD", "k7qw2mhd", " K7QW 2MHD ", "K7QW-2MHD."]) {
      expect(parseTypedJoinCode(text)).toBe("K7QW2MHD");
    }
  });

  it("ignores anything else", () => {
    for (const text of ["", "hello", "K7QW-2MH0", "K7QW2MHDX", "code K7QW2MHD", "I paid 4500"]) {
      expect(parseTypedJoinCode(text)).toBeNull();
    }
  });
});

describe("formatJoinCode", () => {
  it("splits the code in two halves", () => {
    expect(formatJoinCode("K7QW2MHD")).toBe("K7QW-2MHD");
  });
});

describe("joinMessage", () => {
  const acme = {
    orgName: "Acme Traders",
    gstin: "09aakct4821m1zt",
    city: "Noida",
    state: "Uttar Pradesh",
    plan: "pro",
  };

  it("introduces the person, lists the company's details and plan, then gives the code", () => {
    expect(joinMessage("K7QW2MHD", { name: "Asha Rao", ...acme })).toBe(
      [
        "Hi pency.ai, I'm Asha Rao from Acme Traders, and here are my organization details.",
        "",
        "Company: Acme Traders",
        "GSTIN: 09AAKCT4821M1ZT",
        "Location: Noida, Uttar Pradesh",
        "Plan: Pro",
        "",
        "My joining code is K7QW-2MHD.",
      ].join("\n"),
    );
  });

  it("introduces a teammate as a team member, with the same details", () => {
    expect(joinMessage("K7QW2MHD", { name: "Ravi Kumar", teammate: true, ...acme })).toBe(
      [
        "Hi pency.ai, I'm Ravi Kumar, a team member at Acme Traders, and I'm joining pency.ai on WhatsApp as well. Here are my organization details.",
        "",
        "Company: Acme Traders",
        "GSTIN: 09AAKCT4821M1ZT",
        "Location: Noida, Uttar Pradesh",
        "Plan: Pro",
        "",
        "My joining code is K7QW-2MHD.",
      ].join("\n"),
    );
  });

  it("leaves the name out for a teammate who isn't on pency.ai", () => {
    expect(joinMessage("K7QW2MHD", { name: null, teammate: true, ...acme })).toMatch(
      /^Hi pency\.ai, I'm a team member at Acme Traders, and I'm joining pency\.ai on WhatsApp as well\./,
    );
  });

  it("round-trips a teammate's message to the code", () => {
    expect(parseJoinCode(joinMessage("K7QW2MHD", { teammate: true, ...acme }))).toBe("K7QW2MHD");
  });

  it("leaves out details pency.ai doesn't have", () => {
    expect(
      joinMessage("K7QW2MHD", { name: "Asha Rao", orgName: "Acme Traders", plan: "trial" }),
    ).toBe(
      [
        "Hi pency.ai, I'm Asha Rao from Acme Traders, and here are my organization details.",
        "",
        "Company: Acme Traders",
        "",
        "My joining code is K7QW-2MHD.",
      ].join("\n"),
    );
  });

  it("keeps each detail to one short line", () => {
    const message = joinMessage("K7QW2MHD", {
      name: " Asha\n  Rao ",
      orgName: "A".repeat(200),
      city: "Noida\nSector 63",
    });
    expect(message).toContain("I'm Asha Rao from ");
    expect(message).toContain("Location: Noida Sector 63");
    expect(message).not.toContain("A".repeat(81));
  });
});

describe("waJoinLink", () => {
  it("opens a chat with pency.ai with the join message typed in", () => {
    const link = waJoinLink("+91 98000 00000", "K7QW2MHD", { name: "Asha", orgName: "Acme" });
    expect(link.startsWith("https://wa.me/919800000000?text=")).toBe(true);
    expect(decodeURIComponent(link.split("?text=")[1])).toBe(
      joinMessage("K7QW2MHD", { name: "Asha", orgName: "Acme" }),
    );
  });
});
