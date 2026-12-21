import { describe, expect, it } from "vitest";
import { EXPENSES_FUNCTIONS, FULL_ACCESS_FUNCTIONS, welcomeText } from "./welcome";

describe("welcomeText", () => {
  it("welcomes a full-access member by first name, with the plan, access and every function", () => {
    const text = welcomeText({
      orgName: "Acme Traders",
      name: "Asha Rao",
      plan: "pro",
      canInvoice: true,
      voiceNotes: true,
    });
    expect(text).toBe(
      [
        "✅ Welcome to FinAI, Asha! You've joined *Acme Traders*.",
        "Your plan: Pro\nYour access: Full",
        "We're ready to onboard you. Here's everything you can do with me:",
        FULL_ACCESS_FUNCTIONS.join("\n"),
        "🎙️ You can also send voice notes. Send your first request whenever you're ready.",
      ].join("\n\n"),
    );
  });

  it("lists only the expense functions for a number linked for expenses", () => {
    const text = welcomeText({ orgName: "Acme Traders", canInvoice: false });
    expect(text).toMatch(/^✅ Welcome to FinAI! You've joined \*Acme Traders\*\./);
    expect(text).toContain("Your access: Expenses only");
    for (const line of EXPENSES_FUNCTIONS) expect(text).toContain(line);
    expect(text).not.toContain("Zoho Books");
    expect(text).not.toContain("Bank statements");
  });

  it("leaves out a plan it doesn't know, and voice notes when they're off", () => {
    const text = welcomeText({ orgName: "Acme Traders", plan: null, canInvoice: true });
    expect(text).not.toContain("Your plan");
    expect(text).not.toContain("voice notes");
    expect(text).toMatch(/Send your first request whenever you're ready\.$/);
  });

  it("says the access changed when the number was already linked", () => {
    const text = welcomeText({ orgName: "Acme Traders", canInvoice: true, relinked: true });
    expect(text).toMatch(/^✅ Your access to \*Acme Traders\* on FinAI is updated\./);
  });
});
