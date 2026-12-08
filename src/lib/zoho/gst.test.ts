import { describe, expect, it } from "vitest";
import { chooseGstTax, gstStateCode } from "./gst";

// The tax list as the real Zoho test organisation returns it (ids shortened).
const taxes = [
  { tax_id: "g0", tax_name: "GST0", tax_percentage: 0, tax_type: "tax_group" },
  { tax_id: "g5", tax_name: "GST5", tax_percentage: 5, tax_type: "tax_group" },
  { tax_id: "g18", tax_name: "GST18", tax_percentage: 18, tax_type: "tax_group" },
  {
    tax_id: "i0",
    tax_name: "IGST0",
    tax_percentage: 0,
    tax_type: "tax",
    tax_specific_type: "igst",
  },
  {
    tax_id: "i18",
    tax_name: "IGST18",
    tax_percentage: 18,
    tax_type: "tax",
    tax_specific_type: "igst",
  },
];
const base = { taxes, rate: 18, mode: "extra" as const, overseas: false };

describe("chooseGstTax", () => {
  it("uses IGST for a client in another state", () => {
    expect(chooseGstTax({ ...base, clientState: "MH", businessState: "Tamil Nadu" })).toEqual({
      ok: true,
      taxId: "i18",
      inclusive: false,
      label: "IGST 18% (client in Maharashtra, business in Tamil Nadu)",
    });
  });

  it("uses the CGST + SGST group for a client in the same state", () => {
    const r = chooseGstTax({ ...base, clientState: "Uttar Pradesh", businessState: "UP" });
    expect(r).toMatchObject({
      ok: true,
      taxId: "g18",
      label: "GST 18% as CGST + SGST (client and business both in Uttar Pradesh)",
    });
  });

  it("handles a GST-inclusive amount and other rates", () => {
    expect(
      chooseGstTax({ ...base, mode: "included", clientState: "MH", businessState: "MH" }),
    ).toMatchObject({
      taxId: "g18",
      inclusive: true,
    });
    expect(
      chooseGstTax({ ...base, rate: 5, clientState: "MH", businessState: "MH" }),
    ).toMatchObject({ taxId: "g5" });
  });

  it("uses the 0% rate when the user says no GST", () => {
    expect(
      chooseGstTax({ ...base, mode: "none", clientState: "MH", businessState: "TN" }),
    ).toMatchObject({ taxId: "i0" });
  });

  it("adds no GST for an overseas client", () => {
    expect(chooseGstTax({ ...base, overseas: true })).toEqual({
      ok: true,
      inclusive: false,
      label: "no GST (overseas client)",
    });
  });

  it("explains what's missing instead of guessing", () => {
    expect(chooseGstTax({ ...base, clientState: "MH", businessState: undefined })).toMatchObject({
      ok: false,
      error: expect.stringMatching(/business's state/),
    });
    expect(
      chooseGstTax({ ...base, rate: 40, clientState: "MH", businessState: "TN" }),
    ).toMatchObject({
      ok: false,
      error: "Zoho Books has no 40% IGST rate set up (Settings → Taxes).",
    });
  });
});

describe("gstStateCode", () => {
  it("reads state names and two-letter codes", () => {
    expect(gstStateCode("Maharashtra")).toBe("27");
    expect(gstStateCode("mh")).toBe("27");
    expect(gstStateCode("Atlantis")).toBeUndefined();
  });
});
