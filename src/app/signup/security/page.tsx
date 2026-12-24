import { ArrowLeft, CheckCircle2, KeyRound, Lock, Trash2 } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "What we collect and why",
};

// Only what's true today. "Encrypted when stored" and "our team can't open
// your books" wait for the checks noted on the sign-up design.
const CLAIMS = [
  {
    icon: Lock,
    title: "Sent securely",
    text: "Everything between you and pency.ai travels over an encrypted connection.",
  },
  {
    icon: KeyRound,
    title: "Passwords scrambled",
    text: "Your password is stored scrambled, so nobody at pency.ai can read it.",
  },
  {
    icon: CheckCircle2,
    title: "You approve what goes out",
    text: "Invoices wait for your yes, unless you set an amount under which they can go out on their own.",
  },
  {
    icon: Trash2,
    title: "Yours to remove",
    text: "Disconnect your accounting software at any time, or ask us to delete your account and data.",
  },
];

const TABLE = [
  {
    what: "Name, email, WhatsApp number",
    why: "To sign you in, chat with you on WhatsApp, and show who approved what.",
    who: "You and your team",
  },
  {
    what: "GSTIN, business name and address",
    why: "To put the right details and tax on your invoices.",
    who: "You, your team, and the clients you invoice",
  },
  {
    what: "PAN",
    why: "To identify your business when it has no GSTIN.",
    who: "You, your team, and the clients you invoice",
  },
  {
    what: "Accounting software",
    why: "To save your invoices, bills and expenses in your own books.",
    who: "You, and the people you give access to",
  },
];

export default function SecurityPage() {
  return (
    <main className="min-h-screen bg-bg text-fg">
      <header className="flex items-center justify-between gap-4 border-b border-border px-5 py-4 sm:px-8">
        <Link href="/" className="font-mono text-xl font-bold tracking-tight">
          pency<span className="text-accent">.ai</span>
        </Link>
        <Link
          href="/signup"
          className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-brand hover:underline"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to sign-up
        </Link>
      </header>

      <div className="mx-auto max-w-4xl px-5 py-12 sm:px-8 sm:py-16">
        <h1 className="text-[30px] font-bold leading-tight tracking-tight sm:text-[36px]">
          What we collect, why, and who sees it
        </h1>
        <p className="mt-3 max-w-2xl text-[15px] leading-relaxed text-fg-muted">
          pency.ai only asks for what it needs to keep your books and send your invoices.
        </p>

        <div className="mt-10 grid gap-4 sm:grid-cols-2">
          {CLAIMS.map(({ icon: Icon, title, text }) => (
            <div key={title} className="rounded-lg border border-border bg-bg-elevated p-5">
              <Icon className="h-5 w-5 text-brand" />
              <p className="mt-3 text-[15px] font-semibold">{title}</p>
              <p className="mt-1.5 text-[14px] leading-relaxed text-fg-muted">{text}</p>
            </div>
          ))}
        </div>

        <div className="mt-12 overflow-x-auto rounded-lg border border-border">
          <table className="w-full min-w-[640px] text-left text-[14px]">
            <thead className="bg-bg-elevated text-[12px] uppercase tracking-widest text-fg-subtle">
              <tr>
                <th className="px-5 py-3 font-medium">What we ask for</th>
                <th className="px-5 py-3 font-medium">Why we need it</th>
                <th className="px-5 py-3 font-medium">Who can see it</th>
              </tr>
            </thead>
            <tbody>
              {TABLE.map((row) => (
                <tr key={row.what} className="border-t border-border align-top">
                  <td className="px-5 py-4 font-semibold">{row.what}</td>
                  <td className="px-5 py-4 text-fg-muted">{row.why}</td>
                  <td className="px-5 py-4 text-fg-muted">{row.who}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        <p className="mt-8 text-[14px] text-fg-muted">
          More in our{" "}
          <Link href="/privacy" className="font-semibold text-brand hover:underline">
            Privacy Policy
          </Link>
          .
        </p>
      </div>
    </main>
  );
}
