import { describe, expect, it } from "vitest";
import { buildAgentToolsWhatsApp } from "./whatsapp";

describe("buildAgentToolsWhatsApp", () => {
  it("gives the bank P&L only to the team's numbers", () => {
    const team = buildAgentToolsWhatsApp("advertout", { canInvoice: true });
    const stranger = buildAgentToolsWhatsApp("advertout", { canInvoice: false });

    expect(team).toHaveProperty("getBankPnL");
    expect(stranger).not.toHaveProperty("getBankPnL");
  });

  it("lets only the team's numbers import bank statements", () => {
    const team = buildAgentToolsWhatsApp("advertout", {
      canInvoice: true,
      whatsappTo: "919800000001",
    });
    const stranger = buildAgentToolsWhatsApp("advertout", { canInvoice: false });

    for (const name of [
      "importBankStatement",
      "addBankAccount",
      "suggestBankCategories",
      "changeBankCategories",
      "recordBankCategories",
    ]) {
      expect(team).toHaveProperty(name);
      expect(stranger).not.toHaveProperty(name);
    }
  });

  it("lets only the team's numbers touch the books with journal entries", () => {
    const team = buildAgentToolsWhatsApp("advertout", { canInvoice: true });
    const stranger = buildAgentToolsWhatsApp("advertout", { canInvoice: false });

    for (const name of ["listAccounts", "draftJournalEntry", "getAccountBalance"]) {
      expect(team).toHaveProperty(name);
      expect(stranger).not.toHaveProperty(name);
    }
  });

  it("leaves out the ledger P&L tools, which don't read the business's books", () => {
    for (const tools of [
      buildAgentToolsWhatsApp("advertout", { canInvoice: true }),
      buildAgentToolsWhatsApp("advertout", { canInvoice: false }),
    ]) {
      expect(tools).not.toHaveProperty("getPnL");
      expect(tools).not.toHaveProperty("getThisMonthPnL");
      expect(tools).not.toHaveProperty("getExpenseBreakdown");
    }
  });
});
