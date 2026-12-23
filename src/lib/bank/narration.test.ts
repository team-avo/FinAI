import { describe, expect, it } from "vitest";
import { payeeFromNarration } from "./narration";

describe("payeeFromNarration", () => {
  it.each([
    // Card lines: merchant name with the city glued on.
    ["EMI AMAZON SELLER SERVICESBANGALORE", "Amazon Seller Services"],
    ["BHARTI AIRTEL LIMITEDNOIDA", "Bharti Airtel Limited"],
    ["MATHSYACHENNAI", "Mathsya"],
    ["PVR LIMITEDCHENNAI", "PVR Limited"],
    ["KOUSIHAN AKILAChennai", "Kousihan Akila"],
    ["EMI THE ELITE PETROL SERVICCHENNAI", "The Elite Petrol Servic"],
    ["WIX.COM 1268390185NEW DELHI", "WIX.COM"],
    ["NETFLIX DI SIMUMBAI", "Netflix DI SI"],
    // Foreign spends: the amount in the other currency comes off too.
    ["STARBUCKS COFFEE JAPANTOKYO JPY 545", "Starbucks Coffee Japan"],
    // Transfers: the name sits between the codes.
    ["UPI-RAVI KUMAR-ravi@okhdfc-SALARY OCT ADVANCE", "Ravi Kumar"],
    ["UPI/123456789012/SWIGGY/swiggy@icici/Payment", "Swiggy"],
    ["NEFT CR-ICIC0000001-ACME LABS PVT LTD-INV 0007", "Acme Labs Pvt Ltd"],
    ["ACH D- AWS INDIA-NOV", "AWS India"],
    // Plain text stays as written, minus the shouting.
    ["RENT NOV SHARMA ESTATES", "Rent Nov Sharma Estates"],
    ["CONSOLIDATED FCY MARKUP FEE (Ref# VT263040075038380000020)", "Consolidated FCY Markup Fee"],
  ])("%s → %s", (text, payee) => {
    expect(payeeFromNarration(text)).toBe(payee);
  });

  it("finds no payee in GST the bank charged on its fees", () => {
    expect(
      payeeFromNarration("CGST-VPS2730403737058-RATE 9.0 -33 (Ref# VT263040075038380000020)"),
    ).toBe("");
  });

  it("returns nothing for empty text", () => {
    expect(payeeFromNarration("")).toBe("");
    expect(payeeFromNarration(null)).toBe("");
    expect(payeeFromNarration(undefined)).toBe("");
  });

  it("keeps a name that already has its own casing", () => {
    expect(payeeFromNarration("Amazon Seller ServicesP Bangalore")).toBe("Amazon Seller ServicesP");
  });
});
