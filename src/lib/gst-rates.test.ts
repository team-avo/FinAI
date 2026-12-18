import { describe, expect, it } from "vitest";
import { defaultGstRate, formatGstRates, normaliseGstRates, pickInvoiceGstRate } from "./gst-rates";

describe("company GST rates", () => {
  it("keeps only rates FinAI offers, once each, lowest first", () => {
    expect(normaliseGstRates([18, 5, 18, 15, 0.25])).toEqual([0.25, 5, 18]);
  });

  it("formats a list for messages", () => {
    expect(formatGstRates([5])).toBe("5%");
    expect(formatGstRates([0, 5, 18])).toBe("0%, 5% and 18%");
  });

  it("picks the usual rate", () => {
    expect(defaultGstRate(null)).toBe(18);
    expect(defaultGstRate([5, 18, 40])).toBe(18);
    expect(defaultGstRate([0, 5])).toBe(5);
    expect(defaultGstRate([0])).toBe(0);
    expect(defaultGstRate([5, 40])).toBeNull();
  });

  it("lets any named rate through when the company hasn't answered", () => {
    expect(pickInvoiceGstRate({ requested: 12, companyRates: null })).toEqual({
      ok: true,
      rate: 12,
    });
  });

  it("needs a confirmation for a rate the company doesn't charge", () => {
    expect(pickInvoiceGstRate({ requested: 12, companyRates: [5, 18] }).ok).toBe(false);
    expect(pickInvoiceGstRate({ requested: 12, companyRates: [5, 18], confirmed: true })).toEqual({
      ok: true,
      rate: 12,
    });
  });
});
