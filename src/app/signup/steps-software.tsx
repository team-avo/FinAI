"use client";

import { Check, X } from "lucide-react";
import { useState } from "react";
import { brokenPasswordRules, PASSWORD_RULES } from "@/lib/signup/password-rules";
import { trpc } from "@/lib/trpc/client";
import { cn } from "@/lib/utils";
import {
  Actions,
  Alert,
  Facts,
  Field,
  Footnote,
  Heading,
  PasswordInput,
  Primary,
  Secondary,
} from "./ui";

const ZOHO_CONNECT = "/api/zoho/connect?from=signup";
const ZOHO_SIGN_UP = "https://www.zoho.com/in/books/signup/";
/** Zoho Books opens on its organisation details page for an account with no organisation. */
const ZOHO_BOOKS_SETUP = "https://books.zoho.in/app";

const newTab = { target: "_blank", rel: "noopener noreferrer" } as const;
const linkClass = "font-semibold text-brand hover:underline";

function Steps({ items }: { items: React.ReactNode[] }) {
  return (
    <ol className="space-y-2.5">
      {items.map((item, i) => (
        <li key={i} className="flex gap-3 text-[14px] leading-relaxed text-fg-muted">
          <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent/15 text-[12px] font-semibold text-accent">
            {i + 1}
          </span>
          <span>{item}</span>
        </li>
      ))}
    </ol>
  );
}

function Allowing() {
  const items = [
    "Reads your clients, invoices and bank entries.",
    "Adds invoices as drafts. Nothing goes to a client without your yes, unless you set an amount that can go out on its own.",
    "You can disconnect at any time.",
  ];
  return (
    <div className="rounded-lg border border-border bg-bg-elevated p-5">
      <p className="text-[14px] font-semibold">What you’re allowing</p>
      <ul className="mt-3 space-y-2.5">
        {items.map((t) => (
          <li key={t} className="flex gap-2.5 text-[14px] leading-relaxed text-fg-muted">
            <Check className="mt-1 h-3.5 w-3.5 shrink-0 text-brand" />
            {t}
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ───────────── Step 3: accounting software ───────────── */

export function SoftwareStep({
  onSkip,
  skipping,
  onPick,
}: {
  onSkip: () => void;
  skipping: boolean;
  onPick: (software: string | null) => void;
}) {
  const [software, setSoftware] = useState("");
  const [hasZoho, setHasZoho] = useState<"yes" | "no">("yes");
  const [openedSignUp, setOpenedSignUp] = useState(false);

  return (
    <div>
      <Heading
        title="Connect your accounting software"
        text="pency.ai works in the books you already have, not a new set."
      />
      <Field
        label="Which software do you use?"
        hint="We need this to know where to save your invoices, bills and expenses."
      >
        {(id, note) => (
          <select
            id={id}
            aria-describedby={note}
            value={software}
            onChange={(e) => {
              setSoftware(e.target.value);
              onPick(e.target.value ? "Zoho Books" : null);
            }}
            className="h-11 w-full rounded border border-border bg-bg-elevated px-3 text-[15px] text-fg focus-visible:border-border-strong focus-visible:outline-none"
          >
            <option value="">Choose your software</option>
            <option value="zoho">Zoho Books</option>
          </select>
        )}
      </Field>

      {software === "zoho" && (
        <div className="mt-8 space-y-6">
          <fieldset>
            <legend className="text-[14px] font-semibold">Do you have a Zoho account?</legend>
            <div className="mt-3 grid gap-3">
              {(
                [
                  ["yes", "I have a Zoho account"],
                  ["no", "I don’t have a Zoho account, sign up now"],
                ] as const
              ).map(([value, label]) => (
                <label
                  key={value}
                  className={cn(
                    "flex cursor-pointer items-center gap-3 rounded-lg border px-4 py-3 text-[14px]",
                    hasZoho === value
                      ? "border-accent bg-accent/10"
                      : "border-border bg-bg-elevated",
                  )}
                >
                  <input
                    type="radio"
                    name="has-zoho"
                    value={value}
                    checked={hasZoho === value}
                    onChange={() => setHasZoho(value)}
                    className="accent-[var(--color-accent)]"
                  />
                  {label}
                </label>
              ))}
            </div>
            {hasZoho === "no" && (
              <div className="mt-4">
                <Steps
                  items={[
                    <>
                      <a
                        href={ZOHO_SIGN_UP}
                        {...newTab}
                        className={linkClass}
                        onClick={() => setOpenedSignUp(true)}
                      >
                        Sign up for Zoho Books
                      </a>{" "}
                      with your email. It opens in a new tab.
                    </>,
                    "Zoho Books then asks for your organisation details. Fill them in and save.",
                    "Come back to this tab and choose Continue to Zoho, then allow pency.ai.",
                  ]}
                />
              </div>
            )}
          </fieldset>
          <Allowing />
        </div>
      )}

      <Actions>
        {software === "zoho" ? (
          hasZoho === "no" && !openedSignUp ? (
            <Primary asChild>
              <a href={ZOHO_SIGN_UP} {...newTab} onClick={() => setOpenedSignUp(true)}>
                Sign up for Zoho Books
              </a>
            </Primary>
          ) : (
            <Primary asChild>
              <a href={ZOHO_CONNECT}>Continue to Zoho</a>
            </Primary>
          )
        ) : (
          <Primary type="button" disabled>
            Continue
          </Primary>
        )}
        <Secondary type="button" onClick={onSkip} disabled={skipping}>
          {skipping ? "Saving…" : "I’ll do this later"}
        </Secondary>
      </Actions>
      <Footnote>
        {software === "zoho"
          ? "You sign in on Zoho’s own page. We never see your Zoho password."
          : "You can connect it from your dashboard whenever you’re ready."}
      </Footnote>
    </div>
  );
}

export function ZohoFailed({ onSkip, skipping }: { onSkip: () => void; skipping: boolean }) {
  return (
    <div>
      <Heading
        title="Zoho Books didn’t connect"
        text="The Zoho window was closed, or access wasn’t allowed. Your books haven’t changed."
      />
      <Allowing />
      <Actions>
        <Primary asChild>
          <a href={ZOHO_CONNECT}>Try again</a>
        </Primary>
        <Secondary type="button" onClick={onSkip} disabled={skipping}>
          {skipping ? "Saving…" : "I’ll do this later"}
        </Secondary>
      </Actions>
      <Footnote>If someone else manages Zoho, ask them to help from the dashboard later.</Footnote>
    </div>
  );
}

/** Zoho let pency.ai in, but the Zoho account has no Zoho Books organisation yet. */
export function ZohoNoBooks({ onSkip, skipping }: { onSkip: () => void; skipping: boolean }) {
  const [opened, setOpened] = useState(false);
  return (
    <div>
      <Heading
        title="Set up your Zoho Books organisation"
        text="Your Zoho account is ready, but it doesn’t have a Zoho Books organisation yet. Add your organisation details in Zoho Books, then allow pency.ai."
      />
      <div className="rounded-lg border border-border bg-bg-elevated p-5">
        <Steps
          items={[
            <>
              <a
                href={ZOHO_BOOKS_SETUP}
                {...newTab}
                className={linkClass}
                onClick={() => setOpened(true)}
              >
                Open Zoho Books
              </a>{" "}
              in a new tab. Sign in with the Zoho login you just used.
            </>,
            "Fill in your organisation name, location and the other details, then save.",
            "Come back to this tab and choose Allow pency.ai.",
          ]}
        />
      </div>
      <Actions>
        {opened ? (
          <Primary asChild>
            <a href={ZOHO_CONNECT}>Allow pency.ai</a>
          </Primary>
        ) : (
          <Primary asChild>
            <a href={ZOHO_BOOKS_SETUP} {...newTab} onClick={() => setOpened(true)}>
              Open Zoho Books
            </a>
          </Primary>
        )}
        <Secondary type="button" onClick={onSkip} disabled={skipping}>
          {skipping ? "Saving…" : "I’ll do this later"}
        </Secondary>
      </Actions>
      <Footnote>
        Already set up your organisation?{" "}
        <a href={ZOHO_CONNECT} className={linkClass}>
          Allow pency.ai now
        </a>
      </Footnote>
    </div>
  );
}

export function ZohoConnected({ onDone }: { onDone: () => void }) {
  const summary = trpc.selfSignup.zohoSummary.useQuery(undefined, { refetchOnWindowFocus: false });
  const confirm = trpc.selfSignup.confirmZoho.useMutation();
  const choose = trpc.selfSignup.chooseZohoCompany.useMutation();
  const [picking, setPicking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const data = summary.data;

  async function next() {
    setError(null);
    try {
      await confirm.mutateAsync();
      onDone();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    }
  }

  async function pick(zohoOrgId: string) {
    setError(null);
    try {
      await choose.mutateAsync({ zohoOrgId });
      setPicking(false);
      await summary.refetch();
    } catch (err) {
      setError(err instanceof Error ? err.message : "We couldn’t switch company.");
    }
  }

  if (summary.isLoading) {
    return <Heading title="Zoho Books is connected" text="Checking your Zoho Books company…" />;
  }
  if (!data) {
    return (
      <div>
        <Heading
          title="Zoho Books didn’t connect"
          text="We couldn’t find the connection. Please try again."
        />
        <Actions>
          <Primary asChild>
            <a href={ZOHO_CONNECT}>Try again</a>
          </Primary>
        </Actions>
      </div>
    );
  }

  const subtitle =
    data.gstinMatches === true
      ? "We checked that it’s the same business."
      : data.gstinMatches === false
        ? "The GSTIN in this Zoho Books company is different from your business’s. Check you picked the right company."
        : "Check this is the right company.";
  const clients =
    data.clients === null
      ? null
      : data.moreClients
        ? `${data.clients}+ clients found`
        : `${data.clients} client${data.clients === 1 ? "" : "s"} found`;
  const others = data.companies.filter((c) => c.id !== data.zohoOrgId);

  return (
    <div>
      <Heading title="Zoho Books is connected" text={subtitle} />
      {error && <Alert>{error}</Alert>}
      <Facts
        title={data.orgName}
        rows={[
          ...(data.gstin
            ? [
                {
                  label: "GSTIN",
                  value: (
                    <span className="inline-flex flex-wrap items-center gap-2">
                      <span className="font-mono">{data.gstin}</span>
                      {data.gstinMatches === true && (
                        <span className="inline-flex items-center gap-1 text-[13px] text-brand">
                          <Check className="h-3.5 w-3.5" /> matches your business
                        </span>
                      )}
                      {data.gstinMatches === false && (
                        <span className="inline-flex items-center gap-1 text-[13px] text-negative">
                          <X className="h-3.5 w-3.5" /> doesn’t match
                        </span>
                      )}
                    </span>
                  ),
                },
              ]
            : []),
          { label: "Your Zoho Org ID", value: <span className="font-mono">{data.zohoOrgId}</span> },
          ...(clients ? [{ label: "Clients", value: clients }] : []),
        ]}
      />
      {clients && data.clients !== 0 && (
        <p className="mt-4 text-[14px] text-fg-muted">
          Your clients are ready to use, so you won’t have to add them again.
        </p>
      )}

      {picking && (
        <div className="mt-6 rounded-lg border border-border bg-bg-elevated p-5">
          <p className="text-[14px] font-semibold">Choose the company to use</p>
          {others.length > 0 ? (
            <ul className="mt-3 space-y-2">
              {others.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    onClick={() => pick(c.id)}
                    disabled={choose.isPending}
                    className="w-full rounded-md border border-border px-4 py-3 text-left text-[14px] hover:border-border-strong hover:bg-bg-subtle"
                  >
                    {c.name} <span className="font-mono text-[12px] text-fg-subtle">{c.id}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-2 text-[14px] leading-relaxed text-fg-muted">
              This Zoho account has only one company. To use another, connect with the Zoho login
              that has it.{" "}
              <a href={ZOHO_CONNECT} className="font-semibold text-brand hover:underline">
                Connect another Zoho account
              </a>
            </p>
          )}
        </div>
      )}

      <Actions>
        <Primary type="button" onClick={next} busy={confirm.isPending} busyText="Saving…">
          Continue
        </Primary>
        <Secondary type="button" onClick={() => setPicking((v) => !v)}>
          Choose another company
        </Secondary>
      </Actions>
      <Footnote>Nothing in your Zoho Books has changed.</Footnote>
    </div>
  );
}

/* ───────────── Last: password ───────────── */

export function PasswordStep({
  person,
  onDone,
}: {
  person: { name: string; email: string; phone: string };
  onDone: () => void;
}) {
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [tried, setTried] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = trpc.selfSignup.setPassword.useMutation();

  const broken = brokenPasswordRules(password, person);
  const mismatch = again.length > 0 && again !== password;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setTried(true);
    setError(null);
    if (broken.length || password !== again) return;
    try {
      await save.mutateAsync({ password });
      onDone();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "We couldn’t save your password. Please try again.",
      );
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <Heading
        title="Last thing: set a password"
        text="You’ll use it with your email to open your dashboard."
      />
      {error && <Alert>{error}</Alert>}
      <div className="space-y-6">
        <Field label="Password">
          {(id, note) => (
            <PasswordInput
              id={id}
              aria-describedby={note}
              autoComplete="new-password"
              value={password}
              invalid={tried && broken.length > 0}
              onChange={(e) => setPassword(e.target.value)}
              maxLength={128}
            />
          )}
        </Field>
        <ul className="space-y-1.5" aria-label="Password rules">
          {PASSWORD_RULES.map((rule) => {
            const ok = password.length > 0 && !broken.includes(rule.id);
            const bad = tried && !ok;
            return (
              <li
                key={rule.id}
                className={cn(
                  "flex items-center gap-2 text-[13px]",
                  ok ? "text-brand" : bad ? "text-negative" : "text-fg-subtle",
                )}
              >
                {ok ? (
                  <Check className="h-3.5 w-3.5" />
                ) : (
                  <span className="h-1.5 w-1.5 rounded-full bg-current mx-1" />
                )}
                {rule.text}
              </li>
            );
          })}
        </ul>
        <Field
          label="Re-enter password"
          error={
            (tried || mismatch) && again !== password ? "The two passwords don’t match." : null
          }
        >
          {(id, note) => (
            <PasswordInput
              id={id}
              aria-describedby={note}
              autoComplete="new-password"
              value={again}
              invalid={(tried || mismatch) && again !== password}
              onChange={(e) => setAgain(e.target.value)}
              maxLength={128}
            />
          )}
        </Field>
      </div>
      <div className="mt-8">
        <Primary type="submit" busy={save.isPending} busyText="Opening your dashboard…">
          Open my dashboard
        </Primary>
      </div>
      <Footnote>Your password is stored scrambled, so nobody at pency.ai can read it.</Footnote>
    </form>
  );
}
