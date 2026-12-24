import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Privacy policy",
  description: "How pency.ai handles the messages and business details you share with it.",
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
        <h1 className="text-2xl font-semibold">pency.ai privacy policy</h1>
        <p className="text-sm text-fg-muted">Last updated 18 December 2026</p>
        <p>
          pency.ai is an invoicing assistant run by Advertout. You can use it on WhatsApp or on the web
          to add clients and create invoices in Zoho Books. This page explains what pency.ai collects,
          why, and how to have it deleted.
        </p>
      </header>

      <Section title="What pency.ai collects">
        <ul className="list-disc space-y-1 pl-5">
          <li>Your WhatsApp number and profile name, when you message pency.ai on WhatsApp.</li>
          <li>The messages, photos and voice notes you send to pency.ai, and its replies.</li>
          <li>
            Business details you give it: client names, GSTINs, addresses, email addresses, and
            invoice items and amounts.
          </li>
          <li>Your name and email address, if you sign in to the pency.ai web app.</li>
          <li>The connection to your Zoho Books organisation, if you link it.</li>
          <li>Vendor invoices found in your Gmail, if you connect it (see below).</li>
        </ul>
      </Section>

      <Section title="How pency.ai uses it">
        <p>
          Only to do what you ask: answer your messages, create clients and invoices in Zoho Books,
          email an invoice after you approve it, and record expenses from bill photos. pency.ai does
          not sell your data or use it for advertising.
        </p>
      </Section>

      <Section title="Services that process it">
        <ul className="list-disc space-y-1 pl-5">
          <li>Meta (WhatsApp), to receive and send WhatsApp messages.</li>
          <li>Anthropic (Claude), to understand your messages and photos and write replies.</li>
          <li>Zoho Books, where your clients and invoices are created.</li>
          <li>Google (Gmail), if you connect it, to find vendor invoices in your email.</li>
          <li>Our hosting and database providers, to run pency.ai and store its records.</li>
        </ul>
        <p>Each of these handles the data under its own privacy terms.</p>
      </Section>

      <Section title="Gmail, if you connect it">
        <p>
          In Settings → Integrations you can let pency.ai read your Gmail to find vendor invoices, so
          you don't have to forward them. pency.ai asks Google for read-only access: it can't send,
          change or delete your email.
        </p>
        <ul className="list-disc space-y-1 pl-5">
          <li>
            pency.ai looks only at email that arrives after you connect, and opens only emails that
            look like bills: an invoice PDF or photo, or invoice, receipt or bill in the subject. It
            never opens the rest of your inbox.
          </li>
          <li>
            Claude (Anthropic) reads those emails and their attachments to find the invoice details.
            For an invoice, pency.ai keeps the details, the email's subject and the invoice file (until
            you answer YES or NO on WhatsApp). For anything else it keeps only a note that the email
            was checked, without its subject or content.
          </li>
          <li>
            Gmail data is used only to find and record your bills. It isn't sold, used for
            advertising, or used to train AI models.
          </li>
          <li>
            Disconnect at any time in Settings → Integrations, or in your Google Account under
            Security → Third-party connections. pency.ai then deletes its access.
          </li>
        </ul>
        <p>
          pency.ai's use and transfer of information received from Google APIs adheres to the{" "}
          <a
            className="underline"
            href="https://developers.google.com/terms/api-services-user-data-policy"
          >
            Google API Services User Data Policy
          </a>
          , including the Limited Use requirements.
        </p>
      </Section>

      <Section title="How long it's kept">
        <p>
          Conversations and records are kept while your business uses pency.ai, so it can follow up on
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
          from the address you use with pency.ai, or include the WhatsApp number you message it from,
          and ask us to delete your data. We'll delete your pency.ai conversations and records and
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
