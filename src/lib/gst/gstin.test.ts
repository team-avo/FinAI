import { describe, expect, it } from "vitest";
import { STATES } from "@/lib/signups/rules";
import {
  checkGstin,
  GST_STATES,
  gstinCheckChar,
  normalizeGstin,
  pincodeIn,
  stateCodeFor,
} from "./gstin";

describe("checkGstin", () => {
  it("accepts a real GSTIN and reads the PAN and state from it", () => {
    expect(checkGstin("27AAPFU0939F1ZV")).toEqual({
      ok: true,
      gstin: "27AAPFU0939F1ZV",
      pan: "AAPFU0939F",
      stateCode: "27",
      state: "Maharashtra",
    });
  });

  it("tidies up spaces, dashes and lower case", () => {
    expect(normalizeGstin(" 27aapfu-0939 f1zv ")).toBe("27AAPFU0939F1ZV");
    expect(checkGstin("27aapfu0939f1zv").ok).toBe(true);
  });

  it("catches a typo through the check character", () => {
    expect(checkGstin("27AAPFU0939F1ZW")).toEqual({ ok: false, reason: "check" });
    // One character changed in the middle.
    expect(checkGstin("27AAPFU0938F1ZV")).toEqual({ ok: false, reason: "check" });
  });

  it("says why a GSTIN isn't one", () => {
    expect(checkGstin("27AAPFU0939F1Z")).toEqual({ ok: false, reason: "length" });
    expect(checkGstin("27AAPFU0939F1XV")).toEqual({ ok: false, reason: "shape" });
    const badState = `99AAPFU0939F1Z`;
    expect(checkGstin(badState + gstinCheckChar(badState))).toEqual({ ok: false, reason: "state" });
  });

  it("accepts the demo lookup's made-up GSTINs", () => {
    for (const g of ["29ABCFK1234L1Z9", "29ABCFK5678L1ZL", "27AABCK4321M1ZI"]) {
      expect(checkGstin(g).ok).toBe(true);
    }
  });
});

describe("states", () => {
  it("names every GST state the way the sign-up form's list does", () => {
    for (const name of Object.values(GST_STATES)) expect(STATES).toContain(name);
  });

  it("finds the state code for a state name", () => {
    expect(stateCodeFor("Karnataka")).toBe("29");
    expect(stateCodeFor("Dadra and Nagar Haveli and Daman and Diu")).toBe("26");
    expect(stateCodeFor("Atlantis")).toBeNull();
  });
});

describe("pincodeIn", () => {
  it("finds the last PIN code in an address", () => {
    expect(pincodeIn("12 Residency Road, Bengaluru 560025")).toBe("560025");
    expect(pincodeIn("Flat 4, 2nd floor, Pune 411 001")).toBe("411001");
    expect(pincodeIn("No PIN here")).toBeNull();
  });
});
