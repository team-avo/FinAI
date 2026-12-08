import { describe, expect, it } from "vitest";
import {
  describeDuplicates,
  findDuplicateInvoices,
  type InvoiceRequest,
  sameWork,
} from "./duplicates";

const now = new Date("2026-12-10T16:00:00+05:30");
const hoursAgo = (h: number) => new Date(now.getTime() - h * 3600_000);

const khushNov: InvoiceRequest = {
  invoiceNumber: "INV-000005",
  customerId: "sunrise",
  description: "Social media marketing – November 2026",
  amount: 25000,
  status: "pending",
  requestedBy: "Khush",
  createdAt: hoursAgo(50),
};

describe("sameWork", () => {
  it("matches the same work written differently", () => {
    expect(
      sameWork(
        "Social media marketing – November 2026",
        "social media marketing invoice for the month of Nov",
      ),
    ).toBe(true);
    expect(sameWork("Development charges for November", "development charges november")).toBe(true);
  });

  it("keeps different months and different work apart", () => {
    expect(sameWork("SEO – November 2026", "SEO – December 2026")).toBe(false);
    expect(sameWork("Social media marketing", "Website development")).toBe(false);
  });
});

describe("findDuplicateInvoices", () => {
  it("flags the same work asked for by another partner days later (Bala on 10 Dec)", () => {
    const m = findDuplicateInvoices(
      {
        customerId: "sunrise",
        description: "social media marketing for the month of November",
        amount: 25000,
      },
      [khushNov],
      now,
    );
    expect(m).toEqual([{ previous: khushNov, reason: "same_description" }]);
  });

  it("flags the same work for a different amount, as possibly new work", () => {
    const m = findDuplicateInvoices(
      { customerId: "sunrise", description: "Social media marketing November", amount: 1000 },
      [khushNov],
      now,
    );
    expect(m).toHaveLength(1);
    expect(describeDuplicates(m, { amount: 1000 })).toBe(
      '- Khush asked for "Social media marketing – November 2026" on 8 Dec, for a different amount (₹25,000.00), so this may be new work: INV-000005, pending. Matched on: same work for the same client.',
    );
  });

  it("names the reason, and words a request saved before names were recorded", () => {
    const old = {
      ...khushNov,
      requestedBy: null,
      description: "Website fixes",
      createdAt: hoursAgo(3),
    };
    const m = findDuplicateInvoices(
      { customerId: "sunrise", description: "Hosting", amount: 25000 },
      [old],
      now,
    );
    expect(describeDuplicates(m, { amount: 25000 })).toBe(
      '- "Website fixes" was asked for on 10 Dec (₹25,000.00): INV-000005, pending. Matched on: same client and amount within the last 24 hours.',
    );
  });

  it("flags the same client and amount within 24 hours, whatever the description", () => {
    const recent = { ...khushNov, description: "Website fixes", createdAt: hoursAgo(3) };
    expect(
      findDuplicateInvoices(
        { customerId: "sunrise", description: "Hosting", amount: 25000 },
        [recent],
        now,
      ),
    ).toEqual([{ previous: recent, reason: "same_amount_24h" }]);
  });

  it("doesn't question ordinary monthly billing or other clients", () => {
    const decRetainer = {
      customerId: "sunrise",
      description: "Social media marketing – December 2026",
      amount: 25000,
    };
    expect(findDuplicateInvoices(decRetainer, [khushNov], now)).toEqual([]);
    expect(
      findDuplicateInvoices(
        { ...decRetainer, customerId: "other" },
        [{ ...khushNov, createdAt: hoursAgo(1) }],
        now,
      ),
    ).toEqual([]);
    const sameAmountLater = { ...khushNov, description: "Website fixes", createdAt: hoursAgo(30) };
    expect(
      findDuplicateInvoices(
        { customerId: "sunrise", description: "Hosting", amount: 25000 },
        [sameAmountLater],
        now,
      ),
    ).toEqual([]);
  });
});
