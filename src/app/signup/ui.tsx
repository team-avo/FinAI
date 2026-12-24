"use client";

import { Check, Eye, EyeOff, ShieldCheck } from "lucide-react";
import Link from "next/link";
import { type ReactNode, useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import s from "./signup.module.css";

/** The three steps in the header. Setting a password comes after the last one. */
export type Stage = 1 | 2 | 3 | "done";

export interface SampleInvoice {
  person: { name: string; email: string; phone: string };
  business: { name: string; gstin: string | null; pan: string | null; address: string };
  software: string | null;
}

const ASIDE: Record<string, { title: string; text: string }> = {
  "1": {
    title: "This is where your details go",
    text: "Here’s a sample of an invoice pency.ai can draft for you. It fills in as you go.",
  },
  "2": {
    title: "Your invoices, with the right details",
    text: "Clients need your registered name and address on every invoice. That’s why we ask.",
  },
  "3": {
    title: "Your books stay where they are",
    text: "pency.ai drafts the invoice. Once you say yes, it’s saved in your own accounting software.",
  },
  done: {
    title: "You’re ready for your first invoice",
    text: "Send pency.ai a message and it drafts one like this for you to approve.",
  },
};

function Stepper({ stage }: { stage: Stage }) {
  const steps = ["You", "Your business", "Accounting software"];
  const at = stage === "done" ? 4 : stage;
  return (
    <ol className="flex items-center gap-2 sm:gap-3" aria-label="Sign-up steps">
      {steps.map((label, i) => {
        const n = i + 1;
        const done = n < at;
        const current = n === at;
        return (
          <li key={label} className="flex items-center gap-2 sm:gap-3">
            {i > 0 && <span className="hidden h-px w-6 bg-border-strong sm:block" aria-hidden />}
            <span
              className={cn(
                "flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-[12px] font-semibold",
                done && "bg-accent text-white",
                current && "bg-brand/15 text-brand ring-1 ring-brand/50",
                !done && !current && "bg-bg-subtle text-fg-subtle",
              )}
              aria-current={current ? "step" : undefined}
            >
              {done ? <Check className="h-3.5 w-3.5" /> : n}
            </span>
            <span
              className={cn(
                "hidden text-[13px] md:inline",
                current ? "font-semibold text-fg" : "text-fg-muted",
              )}
            >
              {label}
            </span>
          </li>
        );
      })}
    </ol>
  );
}

function Row({ label, children, live }: { label: string; children: ReactNode; live?: boolean }) {
  return (
    <div className={cn("px-3 py-2.5", live && s.live)}>
      <p className="text-[11px] font-medium uppercase tracking-widest text-fg-subtle">{label}</p>
      <div className="mt-1 text-[13px] leading-relaxed text-fg">{children}</div>
    </div>
  );
}

function Blank({ children }: { children: ReactNode }) {
  return <span className="text-fg-subtle">{children}</span>;
}

/** The sample invoice in the right-hand column, filled in from what's been typed. */
function Invoice({ stage, sample }: { stage: Stage; sample: SampleInvoice }) {
  const { person, business, software } = sample;
  const noGst = !business.gstin && !!business.pan;
  return (
    <div className={`${s.invoice} p-4 sm:p-5`}>
      <div className="flex items-baseline justify-between px-3">
        <p className="text-[15px] font-bold tracking-tight">{noGst ? "Invoice" : "Tax invoice"}</p>
        <p className="font-mono text-[12px] text-fg-subtle">INV-0001</p>
      </div>
      <div className="mt-3 space-y-1">
        <Row label="From" live={stage === 2}>
          <p className="font-semibold">{business.name || <Blank>Your business name</Blank>}</p>
          <p className="font-mono text-[12px] text-fg-muted">
            {business.gstin ? (
              `GSTIN ${business.gstin}`
            ) : business.pan ? (
              `PAN ${business.pan}`
            ) : (
              <Blank>GSTIN</Blank>
            )}
          </p>
          <p className="text-fg-muted">{business.address || <Blank>Registered address</Blank>}</p>
        </Row>
        <Row label="Contact" live={stage === 1}>
          <p>{person.name || <Blank>Your name</Blank>}</p>
          <p className="text-fg-muted">{person.email || <Blank>you@company.com</Blank>}</p>
          <p className="text-fg-muted">{person.phone || <Blank>+91 WhatsApp number</Blank>}</p>
        </Row>
        <div className="mx-3 my-2 border-t border-border" />
        <div className="flex items-center justify-between px-3 py-1 text-[13px]">
          <span>Brand design, December</span>
          <span className="font-mono font-semibold">₹25,000</span>
        </div>
        <div className="mx-3 my-2 border-t border-border" />
        <Row label="Saved in" live={stage === 3}>
          {software ?? <Blank>Your accounting software</Blank>}
        </Row>
      </div>
    </div>
  );
}

/** Header, the step's form on the left and the sample invoice on the right. */
export function Shell({
  stage,
  sample,
  children,
}: {
  stage: Stage;
  sample: SampleInvoice;
  children: ReactNode;
}) {
  const aside = ASIDE[String(stage)];
  return (
    <main className={`${s.theme} min-h-screen`}>
      <header className="flex items-center justify-between gap-4 border-b border-border px-5 py-4 sm:px-8">
        <Link href="/" className="font-mono text-xl font-bold tracking-tight text-fg">
          pency<span className="text-accent">.ai</span>
        </Link>
        <Stepper stage={stage} />
        <div className="hidden text-right text-[13px] text-fg-muted sm:block">
          {stage === 1 ? (
            <>
              Already have an account?{" "}
              <Link href="/login" className="font-semibold text-brand hover:underline">
                Sign in
              </Link>
            </>
          ) : (
            <span className="inline-flex items-center gap-1.5">
              <Check className="h-3.5 w-3.5 text-brand" />
              Saved. You can finish later.
            </span>
          )}
        </div>
      </header>

      <div className="grid min-h-[calc(100vh-65px)] grid-cols-1 lg:grid-cols-[minmax(0,1fr)_minmax(0,460px)] xl:grid-cols-[minmax(0,1fr)_minmax(0,520px)]">
        <section className="px-5 py-10 sm:px-8 lg:px-16 lg:py-14">
          <div className="mx-auto w-full max-w-[540px]">{children}</div>
        </section>
        <aside className={`${s.aside} px-5 pb-12 sm:px-8 lg:px-10 lg:py-14`}>
          <div className="mx-auto max-w-[440px]">
            <h2 className="text-lg font-bold tracking-tight">{aside.title}</h2>
            <p className="mt-1.5 text-[14px] leading-relaxed text-fg-muted">{aside.text}</p>
            <div className="mt-6">
              <Invoice stage={stage} sample={sample} />
            </div>
            <div className="mt-6 flex gap-3 rounded-lg border border-border bg-bg-elevated p-4">
              <ShieldCheck className="mt-0.5 h-5 w-5 shrink-0 text-brand" />
              <div>
                <p className="text-[14px] font-semibold">Your information is protected</p>
                <Link
                  href="/signup/security"
                  target="_blank"
                  className="mt-1 inline-block text-[13px] font-medium text-brand hover:underline"
                >
                  See what we collect and why
                </Link>
              </div>
            </div>
          </div>
        </aside>
      </div>
    </main>
  );
}

export function Heading({ title, text }: { title: string; text?: ReactNode }) {
  return (
    <div className="mb-8">
      <h1 className="text-[28px] font-bold leading-tight tracking-tight sm:text-[32px]">{title}</h1>
      {text && <p className="mt-2 text-[15px] leading-relaxed text-fg-muted">{text}</p>}
    </div>
  );
}

/** A labelled field with a line under it saying why we ask, or what's wrong. */
export function Field({
  label,
  hint,
  error,
  children,
  id,
  optional,
}: {
  label: string;
  hint?: ReactNode;
  error?: string | null;
  children: (id: string, describedBy: string) => ReactNode;
  id?: string;
  optional?: boolean;
}) {
  const auto = useId();
  const fieldId = id ?? auto;
  const noteId = `${fieldId}-note`;
  return (
    <div className="space-y-2">
      <label htmlFor={fieldId} className="block text-[14px] font-semibold text-fg">
        {label}
        {optional && <span className="ml-1.5 font-normal text-fg-subtle">(optional)</span>}
      </label>
      {children(fieldId, noteId)}
      {error ? (
        <p id={noteId} role="alert" className="text-[13px] leading-relaxed text-negative">
          {error}
        </p>
      ) : hint ? (
        <p id={noteId} className="text-[13px] leading-relaxed text-fg-subtle">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

export function TextInput(props: React.ComponentProps<typeof Input> & { invalid?: boolean }) {
  const { invalid, className, ...rest } = props;
  return (
    <Input
      {...rest}
      aria-invalid={invalid || undefined}
      className={cn(s.field, invalid && "border-negative", className)}
    />
  );
}

export function PasswordInput(
  props: Omit<React.ComponentProps<typeof Input>, "type"> & { invalid?: boolean },
) {
  const [shown, setShown] = useState(false);
  const { invalid, className, ...rest } = props;
  return (
    <div className="relative">
      <Input
        {...rest}
        type={shown ? "text" : "password"}
        aria-invalid={invalid || undefined}
        className={cn(s.field, "pr-12", invalid && "border-negative", className)}
      />
      <button
        type="button"
        onClick={() => setShown((v) => !v)}
        className="absolute inset-y-0 right-0 flex w-11 items-center justify-center text-fg-subtle hover:text-fg"
        aria-label={shown ? "Hide password" : "Show password"}
      >
        {shown ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
}

export function Primary({
  children,
  busy,
  busyText,
  ...props
}: React.ComponentProps<typeof Button> & { busy?: boolean; busyText?: string }) {
  return (
    <Button
      {...props}
      disabled={busy || props.disabled}
      className={cn("w-full", s.submit, props.className)}
    >
      {busy ? (busyText ?? "One moment…") : children}
    </Button>
  );
}

export function Secondary(props: React.ComponentProps<typeof Button>) {
  return (
    <Button variant="secondary" {...props} className={cn("w-full", s.second, props.className)} />
  );
}

/** The pair of buttons at the bottom of a step. */
export function Actions({ children }: { children: ReactNode }) {
  return <div className="mt-8 grid gap-3 sm:grid-cols-2">{children}</div>;
}

export function Footnote({ children }: { children: ReactNode }) {
  return <p className="mt-6 text-[13px] leading-relaxed text-fg-subtle">{children}</p>;
}

export function Alert({ children }: { children: ReactNode }) {
  return (
    <div
      role="alert"
      className="mb-6 rounded-lg border border-negative/40 bg-negative/10 px-4 py-3 text-[14px] leading-relaxed text-fg"
    >
      {children}
    </div>
  );
}

export function Notice({ children }: { children: ReactNode }) {
  return (
    <div
      role="status"
      className="mb-6 rounded-lg border border-brand/40 bg-brand/10 px-4 py-3 text-[14px] leading-relaxed text-fg"
    >
      {children}
    </div>
  );
}

/** A box of values, like the details from a GST record. */
export function Facts({
  title,
  rows,
  dashed,
}: {
  title: string;
  rows: { label: string; value: ReactNode }[];
  dashed?: boolean;
}) {
  return (
    <div
      className={cn("p-5", dashed ? s.dashed : "rounded-lg border border-border bg-bg-elevated")}
    >
      <p className="text-[13px] font-semibold text-fg-muted">{title}</p>
      <dl className="mt-3 grid grid-cols-[minmax(0,140px)_minmax(0,1fr)] gap-x-4 gap-y-2.5 text-[14px]">
        {rows.map((r) => (
          <div key={r.label} className="contents">
            <dt className="text-fg-subtle">{r.label}</dt>
            <dd className="min-w-0 break-words text-fg">{r.value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export function TextLink({ children, onClick }: { children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" onClick={onClick} className="font-semibold text-brand hover:underline">
      {children}
    </button>
  );
}

export const codeInputClass = s.code;
