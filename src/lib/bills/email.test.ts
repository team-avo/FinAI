import { describe, expect, it } from "vitest";
import {
  forwarderCandidates,
  gmailForwardingConfirmation,
  htmlToText,
  inboxDomain,
  inboxLocalParts,
  inboxSlug,
  lowerHeaders,
  newInboxLocalPart,
  normaliseSenderRule,
  originalSender,
  parseAddress,
  parseAddressList,
  recipientCandidates,
  senderAllowed,
} from "./email";

describe("parseAddress", () => {
  it("reads the usual shapes of an address", () => {
    expect(parseAddress("Acme Billing <Billing@Acme.in>")).toEqual({
      name: "Acme Billing",
      email: "billing@acme.in",
    });
    expect(parseAddress("<billing@acme.in>")).toEqual({ name: null, email: "billing@acme.in" });
    expect(parseAddress("billing@acme.in")).toEqual({ name: null, email: "billing@acme.in" });
    expect(parseAddress('"Acme, Inc." <a@acme.in>')).toEqual({
      name: "Acme, Inc.",
      email: "a@acme.in",
    });
    expect(parseAddress("*Acme Billing* <billing@acme.in>")?.name).toBe("Acme Billing");
    expect(parseAddress("Acme [mailto:billing@acme.in]")).toEqual({
      name: "Acme",
      email: "billing@acme.in",
    });
  });

  it("gives null when there's no address", () => {
    expect(parseAddress("Acme Billing")).toBeNull();
    expect(parseAddress("")).toBeNull();
    expect(parseAddress(null)).toBeNull();
  });

  it("reads every address in a list", () => {
    expect(parseAddressList(["A <a@x.in>, b@y.in", "C <C@Z.IN>"])).toEqual([
      "a@x.in",
      "b@y.in",
      "c@z.in",
    ]);
  });
});

describe("the company's bills address", () => {
  it("is read from BILL_INBOX_DOMAIN", () => {
    expect(inboxDomain(" Bills.FinAI.in ")).toBe("bills.finai.in");
    expect(inboxDomain("@bills.finai.in")).toBe("bills.finai.in");
    expect(inboxDomain("")).toBeNull();
    expect(inboxDomain(undefined)).toBeNull();
  });

  it("is found among the recipients, without any +tag", () => {
    expect(
      inboxLocalParts(
        ["me@gmail.com", "advertout-k7m2@bills.finai.in", "Advertout-K7M2+x@BILLS.finai.in"],
        "bills.finai.in",
      ),
    ).toEqual(["advertout-k7m2"]);
    expect(inboxLocalParts(["a@finai.in", "a@evil-bills.finai.in"], "bills.finai.in")).toEqual([]);
  });

  it("starts with a readable form of the company name and ends in a random suffix", () => {
    expect(inboxSlug("AdvertOut Media Pvt. Ltd.")).toBe("advertout-media");
    expect(inboxSlug("Shah & Sons")).toBe("shah-and-sons");
    expect(inboxSlug("Private Limited")).toBe("company");
    expect(inboxSlug("A very very long company name indeed")).toBe("a-very-very-long-company");
    const zero = () => 0;
    expect(newInboxLocalPart("Acme Traders", zero)).toBe("acme-traders-aaaa");
    expect(newInboxLocalPart("Acme Traders")).toMatch(/^acme-traders-[a-z2-9]{4}$/);
  });
});

describe("who may forward", () => {
  it("accepts full addresses and company domains", () => {
    expect(normaliseSenderRule(" Accounts@Gmail.com ")).toEqual({
      ok: true,
      pattern: "accounts@gmail.com",
    });
    expect(normaliseSenderRule("acme.in")).toEqual({ ok: true, pattern: "@acme.in" });
    expect(normaliseSenderRule("@Acme.co.in")).toEqual({ ok: true, pattern: "@acme.co.in" });
  });

  it("refuses a free-mail domain, which would let anyone forward", () => {
    const r = normaliseSenderRule("@gmail.com");
    expect(r.ok).toBe(false);
    expect(!r.ok && r.error).toMatch(/Anyone can have an @gmail.com address/);
    expect(normaliseSenderRule("yahoo.co.in").ok).toBe(false);
  });

  it("refuses things that aren't addresses or domains", () => {
    expect(normaliseSenderRule("").ok).toBe(false);
    expect(normaliseSenderRule("acme").ok).toBe(false);
    expect(normaliseSenderRule("me@").ok).toBe(false);
    expect(normaliseSenderRule("a b@acme.in").ok).toBe(false);
  });

  it("matches an address to the rules, ignoring case and +tags", () => {
    const rules = ["owner@gmail.com", "@acme.in"];
    expect(senderAllowed("Owner+bills@Gmail.com", rules)).toBe(true);
    expect(senderAllowed("priya@acme.in", rules)).toBe(true);
    expect(senderAllowed("priya@mail.acme.in", rules)).toBe(true);
    expect(senderAllowed("priya@notacme.in", rules)).toBe(false);
    expect(senderAllowed("someone@gmail.com", rules)).toBe(false);
  });
});

describe("forwarderCandidates", () => {
  it("is the sender for a manual forward", () => {
    expect(forwarderCandidates("Owner <owner@gmail.com>", {})).toEqual(["owner@gmail.com"]);
  });

  it("finds the Gmail account behind an automatic forward", () => {
    const headers = lowerHeaders({
      "X-Forwarded-For": "owner@gmail.com advertout-k7m2@bills.finai.in",
      "Return-Path": "<owner+caf_=advertout-k7m2=bills.finai.in@gmail.com>",
    });
    expect(forwarderCandidates("billing@acme.in", headers)).toEqual([
      "billing@acme.in",
      "owner@gmail.com",
    ]);
    expect(
      forwarderCandidates("billing@acme.in", {
        "return-path": "<owner+caf_=advertout-k7m2=bills.finai.in@gmail.com>",
      }),
    ).toEqual(["billing@acme.in", "owner@gmail.com"]);
  });
});

describe("recipientCandidates", () => {
  it("collects every address a forward may have left the bills address in", () => {
    expect(
      recipientCandidates([["me@gmail.com"], undefined, ["inbox@bills.finai.in"]], {
        "x-forwarded-to": "inbox2@bills.finai.in",
        "delivered-to": "inbox3@bills.finai.in",
      }),
    ).toEqual([
      "me@gmail.com",
      "inbox@bills.finai.in",
      "inbox2@bills.finai.in",
      "inbox3@bills.finai.in",
    ]);
  });
});

describe("originalSender", () => {
  it("reads Gmail's forwarded message block", () => {
    const text = [
      "Please add this.",
      "",
      "---------- Forwarded message ---------",
      "From: *Acme Supplies* <billing@acme.in>",
      "Date: Mon, 14 Dec 2026 at 10:02",
      "Subject: Invoice INV-221",
      "To: <owner@gmail.com>",
    ].join("\n");
    expect(originalSender(text)).toEqual({ name: "Acme Supplies", email: "billing@acme.in" });
  });

  it("reads Gmail's HTML forward once it's turned into text", () => {
    const html =
      '<div dir="ltr">FYI<br><div class="gmail_quote"><div dir="ltr" class="gmail_attr">---------- Forwarded message ---------<br>From: <strong class="gmail_sendername" dir="auto">Acme Supplies</strong> <span dir="auto">&lt;<a href="mailto:billing@acme.in">billing@acme.in</a>&gt;</span><br>Date: Mon, 14 Dec 2026<br>Subject: Invoice<br></div></div></div>';
    expect(originalSender(htmlToText(html))).toEqual({
      name: "Acme Supplies",
      email: "billing@acme.in",
    });
  });

  it("reads Outlook's original message header", () => {
    const text = [
      "________________________________",
      "From: Acme Supplies <billing@acme.in>",
      "Sent: Monday, December 14, 2026 10:02 AM",
      "To: Owner <owner@outlook.com>",
      "Subject: Invoice INV-221",
    ].join("\r\n");
    expect(originalSender(text)?.email).toBe("billing@acme.in");
  });

  it("reads Apple Mail's forward and a quoted header block", () => {
    expect(
      originalSender(
        "Begin forwarded message:\n\nFrom: Acme <billing@acme.in>\nSubject: Invoice\nDate: 14 December 2026",
      )?.email,
    ).toBe("billing@acme.in");
    expect(
      originalSender("> From: Acme <billing@acme.in>\n> Sent: Monday\n> Subject: Invoice")?.email,
    ).toBe("billing@acme.in");
  });

  it("gives null when nothing was forwarded", () => {
    expect(originalSender("Hi, please find the invoice attached.")).toBeNull();
    expect(originalSender("From: me\nthanks")).toBeNull();
    expect(originalSender(null)).toBeNull();
  });
});

describe("gmailForwardingConfirmation", () => {
  it("reads the code and the account asking to forward", () => {
    expect(
      gmailForwardingConfirmation(
        "Gmail Team <forwarding-noreply@google.com>",
        "(#123456789) Gmail Forwarding Confirmation - Receive Mail from owner@gmail.com",
        "owner@gmail.com has requested to automatically forward mail to your email address",
      ),
    ).toEqual({ code: "123456789", requester: "owner@gmail.com" });
    expect(
      gmailForwardingConfirmation(
        "forwarding-noreply@google.com",
        "Gmail Forwarding Confirmation",
        "owner@gmail.com has requested to automatically forward mail.\nConfirmation code: 987654321",
      ),
    ).toEqual({ code: "987654321", requester: "owner@gmail.com" });
  });

  it("ignores the same subject from anyone but Google", () => {
    expect(
      gmailForwardingConfirmation(
        "forwarding-noreply@google.com.evil.in",
        "(#123456789) Gmail Forwarding Confirmation - Receive Mail from owner@gmail.com",
        "",
      ),
    ).toBeNull();
  });
});

describe("htmlToText", () => {
  it("keeps line breaks and decodes entities", () => {
    expect(htmlToText("<p>A &amp; B</p><p>C&nbsp;&lt;d&gt;</p><style>p{}</style>")).toBe(
      "A & B\nC <d>",
    );
  });
});
