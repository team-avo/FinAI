import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Privacy policy",
  description: "How FinAI handles the messages and business details you share with it.",
};

const CONTACT = "business@advertoutdigital.com";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">{title}</h2>
      {children}
    </section>
  );
}

export default function PrivacyPage() {
  return (
    <main className="mx-auto max-w-2xl space-y-8 px-4 py-12 leading-relaxed text-fg">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold">FinAI privacy policy</h1>
        <p className="text-sm text-fg-muted">Last updated 9 December 2026</p>
        <p>
          FinAI is an invoicing assistant run by Advertout. You can use it on WhatsApp or on the web
          to add clients and create invoices in Zoho Books. This page explains what FinAI collects,
          why, and how to have it deleted.
        </p>
      </header>

      <Section title="What FinAI collects">
        <ul className="list-disc space-y-1 pl-5">
          <li>Your WhatsApp number and profile name, when you message FinAI on WhatsApp.</li>
          <li>The messages, photos and voice notes you send to FinAI, and its replies.</li>
          <li>
            Business details you give it: client names, GSTINs, addresses, email addresses, and
            invoice items and amounts.
          </li>
          <li>Your name and email address, if you sign in to the FinAI web app.</li>
          <li>The connection to your Zoho Books organisation, if you link it.</li>
        </ul>
      </Section>

      <Section title="How FinAI uses it">
        <p>
          Only to do what you ask: answer your messages, create clients and invoices in Zoho Books,
          email an invoice after you approve it, and record expenses from bill photos. FinAI does
          not sell your data or use it for advertising.
        </p>
      </Section>

      <Section title="Services that process it">
        <ul className="list-disc space-y-1 pl-5">
          <li>Meta (WhatsApp), to receive and send WhatsApp messages.</li>
          <li>Anthropic (Claude), to understand your messages and photos and write replies.</li>
          <li>Zoho Books, where your clients and invoices are created.</li>
          <li>Our hosting and database providers, to run FinAI and store its records.</li>
        </ul>
        <p>Each of these handles the data under its own privacy terms.</p>
      </Section>

      <Section title="How long it's kept">
        <p>
          Conversations and records are kept while your business uses FinAI, so it can follow up on
          earlier messages and keep your invoice history. Invoices created in Zoho Books stay in
          your Zoho account.
        </p>
      </Section>

      <Section title="Deleting your data">
        <p id="delete">
          Email{" "}
          <a className="underline" href={`mailto:${CONTACT}`}>
            {CONTACT}
          </a>{" "}
          from the address you use with FinAI, or include the WhatsApp number you message it from,
          and ask us to delete your data. We'll delete your FinAI conversations and records and
          confirm by email. Invoices already in your Zoho Books account are yours to keep or delete
          there.
        </p>
      </Section>

      <Section title="Contact">
        <p>
          Questions about this policy:{" "}
          <a className="underline" href={`mailto:${CONTACT}`}>
            {CONTACT}
          </a>
          .
        </p>
      </Section>
    </main>
  );
}
