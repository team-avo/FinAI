import { describe, expect, it } from "vitest";
import { checkClientDetails, gstinCheckDigit, sameClientName } from "./client-details";

const indian = {
  name: "Sunrise Dental Clinic Pvt Ltd",
  email: "Accounts@SunriseDental.in",
  phone: "98200 12345",
  address: "22 MG Road",
  city: "Pune",
  postalCode: "411 001",
  gstin: "27aaacs1234f1zs",
};

describe("gstinCheckDigit", () => {
  it("matches a real, published GSTIN", () => {
    expect(gstinCheckDigit("27AAACR5055K1Z")).toBe("7");
  });
});

describe("checkClientDetails", () => {
  it("builds a GST-registered Indian client, taking state and PAN from the GSTIN", () => {
    const r = checkClientDetails(indian);
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(r.payload).toMatchObject({
      contact_name: "Sunrise Dental Clinic Pvt Ltd",
      contact_type: "customer",
      gst_treatment: "business_gst",
      gst_no: "27AAACS1234F1ZS",
      place_of_contact: "MH",
      billing_address: { city: "Pune", state: "Maharashtra", zip: "411001", country: "India" },
      contact_persons: [{ email: "accounts@sunrisedental.in", phone: "+91 9820012345" }],
      notes: "PAN: AAACS1234F",
    });
    expect(r.summary).toBe(
      "Sunrise Dental Clinic Pvt Ltd · Pune, Maharashtra · GSTIN 27AAACS1234F1ZS · accounts@sunrisedental.in",
    );
  });

  it("lists everything missing at once", () => {
    const r = checkClientDetails({ name: "Sunrise Dental" });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.missing).toEqual([
      "email (invoices are emailed here)",
      "phone number",
      "billing address (street and area)",
      "city",
      "PIN code",
      'GSTIN (or reply "no GST number")',
      "state",
    ]);
  });

  it("catches a GSTIN typo with the check digit", () => {
    const r = checkClientDetails({ ...indian, gstin: "27AAACS1234F1Z9" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.invalid.join()).toMatch(/wrong last character/);
  });

  it("refuses a GSTIN from a different state than the one given", () => {
    const r = checkClientDetails({ ...indian, state: "Karnataka" });
    if (!r.ok) expect(r.invalid.join()).toMatch(/registered in Maharashtra, not Karnataka/);
    else throw new Error("should fail");
  });

  it("refuses a PAN that doesn't match the GSTIN", () => {
    const r = checkClientDetails({ ...indian, pan: "BBBCS1234F" });
    if (!r.ok) expect(r.invalid.join()).toMatch(/doesn't match the PAN inside the GSTIN/);
    else throw new Error("should fail");
  });

  it("accepts an Indian client with no GST number when the user says so", () => {
    const { gstin: _g, ...rest } = indian;
    const r = checkClientDetails({ ...rest, state: "Uttar Pradesh", noGstNumber: true });
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(r.payload.gst_treatment).toBe("business_none");
    expect(r.payload.gst_no).toBeUndefined();
    expect(r.payload.place_of_contact).toBe("UP");
  });

  it("builds an overseas client with no GST and needs a country code on the phone", () => {
    const overseas = {
      name: "Northwind Health LLC",
      email: "billing@northwindhealth.com",
      phone: "512 555 0142",
      address: "1200 Congress Ave",
      city: "Austin",
      state: "TX",
      postalCode: "78701",
      country: "USA",
    };
    const bad = checkClientDetails(overseas);
    if (!bad.ok) expect(bad.invalid.join()).toMatch(/include the country code/);
    else throw new Error("should fail");

    const r = checkClientDetails({ ...overseas, phone: "+1 512 555 0142" });
    if (!r.ok) throw new Error(JSON.stringify(r));
    expect(r.payload).toMatchObject({
      gst_treatment: "overseas",
      billing_address: { country: "USA", state: "TX", zip: "78701" },
      contact_persons: [{ phone: "+15125550142" }],
    });
    expect(r.payload.place_of_contact).toBeUndefined();
    expect(r.payload.gst_no).toBeUndefined();
  });

  it("rejects a malformed email and PIN code", () => {
    const r = checkClientDetails({ ...indian, email: "accounts at sunrise", postalCode: "4110" });
    if (r.ok) throw new Error("should fail");
    expect(r.invalid).toHaveLength(2);
  });
});

describe("sameClientName", () => {
  it("ignores case, punctuation and company suffixes", () => {
    expect(sameClientName("Sunrise Dental Clinic Pvt. Ltd.", "sunrise dental clinic")).toBe(true);
    expect(sameClientName("Acme India", "Acme Global")).toBe(false);
  });
});
