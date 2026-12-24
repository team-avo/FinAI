"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { indianMobile } from "@/lib/signup/phone";
import { EMAIL } from "@/lib/signups/rules";
import { trpc } from "@/lib/trpc/client";
import {
  Actions,
  Alert,
  codeInputClass,
  Field,
  Footnote,
  Heading,
  Primary,
  Secondary,
  TextInput,
  TextLink,
} from "./ui";

export interface Person {
  name: string;
  email: string;
  phone: string;
  consent: boolean;
}

export interface SentCode {
  codeId: string;
  to: string;
  resendAt: number;
}

/* ───────────── Step 1: name, email, WhatsApp number ───────────── */

export function YouStep({
  person,
  onChange,
  plan,
  phoneProblem,
  onSent,
  onExisting,
}: {
  person: Person;
  onChange: (p: Person) => void;
  plan: "basic" | "pro" | "exclusive" | undefined;
  /** WhatsApp said the last number can't get messages. */
  phoneProblem: boolean;
  onSent: (sent: SentCode) => void;
  onExisting: () => void;
}) {
  const [errors, setErrors] = useState<Partial<Record<keyof Person, string>>>({});
  const [formError, setFormError] = useState<string | null>(null);
  const send = trpc.selfSignup.sendCode.useMutation();
  const set = (patch: Partial<Person>) => onChange({ ...person, ...patch });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    const next: typeof errors = {};
    if (!person.name.trim()) next.name = "Enter your full name.";
    if (!EMAIL.test(person.email.trim()))
      next.email = "Enter an email address like you@company.com.";
    if (!indianMobile(person.phone)) next.phone = "Enter a 10-digit Indian mobile number.";
    if (!person.consent) next.consent = "Tick the box to agree before we send a code.";
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    try {
      const res = await send.mutateAsync({
        name: person.name.trim(),
        email: person.email.trim().toLowerCase(),
        phone: person.phone,
        consent: true,
        plan,
      });
      if (!res) return;
      if (res.kind === "existing") onExisting();
      else onSent({ codeId: res.codeId, to: res.to, resendAt: res.resendAt });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    }
  }

  const phoneError =
    errors.phone ??
    (phoneProblem
      ? "We can’t find this number on WhatsApp. pency.ai works in WhatsApp, so please use a number that has it."
      : null);

  return (
    <form onSubmit={submit} noValidate>
      <Heading
        title="Let’s get your books on WhatsApp"
        text="Three short steps. Keep your phone nearby, and your GSTIN and accounting login if you have them."
      />
      {formError && <Alert>{formError}</Alert>}
      <div className="space-y-6">
        <Field
          label="Full name"
          hint="So your team and clients know who approved an invoice."
          error={errors.name}
        >
          {(id, note) => (
            <TextInput
              id={id}
              aria-describedby={note}
              autoComplete="name"
              placeholder="Meera Nair"
              value={person.name}
              invalid={!!errors.name}
              onChange={(e) => set({ name: e.target.value })}
              maxLength={120}
            />
          )}
        </Field>
        <Field
          label="Email"
          hint="For signing in and account updates. We’ll send a link to confirm it later."
          error={errors.email}
        >
          {(id, note) => (
            <TextInput
              id={id}
              aria-describedby={note}
              type="email"
              autoComplete="email"
              placeholder="you@company.com"
              value={person.email}
              invalid={!!errors.email}
              onChange={(e) => set({ email: e.target.value })}
              maxLength={255}
            />
          )}
        </Field>
        <Field
          label="WhatsApp number"
          hint="Use the number you’ll chat with pency.ai from. Only numbers you approve can ask about your books."
          error={phoneError}
        >
          {(id, note) => (
            <div className="flex">
              <span className="flex h-11 items-center rounded-l border border-r-0 border-border bg-bg-subtle px-3 font-mono text-[15px] text-fg-muted">
                +91
              </span>
              <TextInput
                id={id}
                aria-describedby={note}
                type="tel"
                inputMode="numeric"
                autoComplete="tel-national"
                placeholder="98765 43210"
                value={person.phone}
                invalid={!!phoneError}
                onChange={(e) => set({ phone: e.target.value.replace(/[^\d\s+]/g, "") })}
                maxLength={16}
                className="rounded-l-none font-mono"
              />
            </div>
          )}
        </Field>
        {phoneProblem && !errors.phone && (
          <p className="-mt-3 text-[13px] text-fg-subtle">
            Your other details are saved. You only need to change the number.
          </p>
        )}
        <div className="space-y-2">
          <label className="flex items-start gap-3 text-[14px] leading-relaxed text-fg-muted">
            <input
              type="checkbox"
              checked={person.consent}
              onChange={(e) => set({ consent: e.target.checked })}
              className="mt-1 h-4 w-4 shrink-0 accent-[var(--color-accent)]"
            />
            <span>
              I agree to the{" "}
              <Link
                href="/privacy"
                target="_blank"
                className="font-semibold text-brand hover:underline"
              >
                Privacy Policy
              </Link>
              , and to pency.ai using these details to set up my account.
            </span>
          </label>
          {errors.consent && (
            <p role="alert" className="text-[13px] text-negative">
              {errors.consent}
            </p>
          )}
        </div>
      </div>
      <div className="mt-8">
        <Primary type="submit" busy={send.isPending} busyText="Sending code…">
          Send code on WhatsApp
        </Primary>
      </div>
      <Footnote>
        We use your number for sign-in codes and your pency.ai chat, nothing else.
      </Footnote>
      <p className="mt-4 text-[14px] text-fg-muted sm:hidden">
        Already have an account?{" "}
        <Link href="/login" className="font-semibold text-brand hover:underline">
          Sign in
        </Link>
      </p>
    </form>
  );
}

/* ───────────── The 6-digit code ───────────── */

function useCountdown(until: number) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (until <= Date.now()) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [until]);
  return Math.max(0, Math.ceil((until - now) / 1000));
}

const CODE_FIELD = "signup-code";

type VerifyError = { message: string; kind?: string; triesLeft?: number };

async function verifyCode(codeId: string, code: string): Promise<VerifyError | null> {
  try {
    const res = await fetch("/api/auth/whatsapp-code/verify", {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({ codeId, code }),
    });
    if (res.ok) return null;
    const body = (await res.json().catch(() => null)) as {
      message?: string;
      code?: string;
      triesLeft?: number;
    } | null;
    return {
      message: body?.message || "That didn’t work. Please try again.",
      kind: body?.code,
      triesLeft: body?.triesLeft,
    };
  } catch {
    return { message: "We couldn’t reach pency.ai. Check your connection and try again." };
  }
}

export function CodeStep({
  sent,
  onResend,
  onChangeNumber,
  onVerified,
  onNotOnWhatsApp,
  onExisting,
  signIn,
}: {
  sent: SentCode;
  /** A sign-in code rather than a sign-up one. */
  signIn?: boolean;
  /** Send a new code; returns it, or throws with a message to show. */
  onResend: () => Promise<SentCode>;
  onChangeNumber: () => void;
  onVerified: () => void;
  onNotOnWhatsApp: () => void;
  onExisting?: () => void;
}) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<VerifyError | null>(null);
  const [help, setHelp] = useState(false);
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [resent, setResent] = useState(false);
  const focusCode = () => document.getElementById(CODE_FIELD)?.focus();
  const wait = useCountdown(sent.resendAt);

  // WhatsApp tells us within seconds if the number can't get messages.
  const status = trpc.selfSignup.codeStatus.useQuery(
    { codeId: sent.codeId },
    {
      refetchInterval: (q) => (q.state.data?.error ? false : 3000),
      refetchIntervalInBackground: false,
    },
  );
  const deliveryError = status.data?.error ?? null;
  useEffect(() => {
    if (deliveryError === "not_on_whatsapp") onNotOnWhatsApp();
  }, [deliveryError, onNotOnWhatsApp]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!/^\d{6}$/.test(code)) {
      setError({ message: "Enter the 6 digits from the WhatsApp message." });
      return;
    }
    setBusy(true);
    setError(null);
    const err = await verifyCode(sent.codeId, code);
    if (!err) {
      onVerified();
      return;
    }
    setBusy(false);
    if (err.kind === "existing" && onExisting) {
      onExisting();
      return;
    }
    setError(err);
  }

  async function resend() {
    setResending(true);
    setError(null);
    try {
      await onResend();
      setCode("");
      setHelp(false);
      setResent(true);
      focusCode();
    } catch (err) {
      setError({ message: err instanceof Error ? err.message : "We couldn’t send a new code." });
    } finally {
      setResending(false);
    }
  }

  const wrong = error?.kind === "wrong";
  const paused = error?.kind === "paused";

  return (
    <form onSubmit={submit} noValidate>
      <Heading
        title="Check your WhatsApp"
        text={
          <>
            We sent a 6-digit code to <span className="font-mono text-fg">{sent.to}</span>.
          </>
        }
      />
      {deliveryError === "failed" && (
        <Alert>WhatsApp couldn’t deliver the code. Check the number, or send a new code.</Alert>
      )}
      {error && !wrong && <Alert>{error.message}</Alert>}
      {wrong && (
        <Alert>
          <p>{error.message}</p>
        </Alert>
      )}
      {resent && !error && (
        <p role="status" className="mb-6 text-[14px] text-brand">
          We sent a new code. Use the latest one.
        </p>
      )}

      <Field
        id={CODE_FIELD}
        label="6-digit code"
        hint="This confirms the number is yours, so nobody else can link their phone to your books."
      >
        {(id, note) => (
          <TextInput
            id={id}
            aria-describedby={note}
            inputMode="numeric"
            autoComplete="one-time-code"
            autoFocus
            placeholder="••••••"
            maxLength={6}
            value={code}
            invalid={wrong}
            disabled={paused}
            onChange={(e) => {
              setCode(e.target.value.replace(/\D/g, "").slice(0, 6));
              if (wrong) setError(null);
            }}
            className={codeInputClass}
          />
        )}
      </Field>

      {wrong ? (
        <Actions>
          <Primary
            type="button"
            onClick={() => {
              setCode("");
              setError(null);
              focusCode();
            }}
          >
            Try again
          </Primary>
          <Secondary type="button" onClick={resend} disabled={wait > 0 || resending}>
            {wait > 0 ? `Send a new code (0:${String(wait).padStart(2, "0")})` : "Send a new code"}
          </Secondary>
        </Actions>
      ) : (
        <Actions>
          <Primary type="submit" busy={busy} busyText="Checking…" disabled={paused}>
            {signIn ? "Sign in" : "Confirm number"}
          </Primary>
          <Secondary type="button" onClick={onChangeNumber}>
            {signIn ? "Back" : "Change number"}
          </Secondary>
        </Actions>
      )}

      <div className="mt-6 flex flex-col gap-2 text-[14px] text-fg-muted">
        <p>
          Didn’t get it?{" "}
          {wait > 0 ? (
            <>You can resend in 0:{String(wait).padStart(2, "0")}.</>
          ) : (
            <TextLink onClick={resend}>{resending ? "Sending…" : "Send a new code"}</TextLink>
          )}
        </p>
        {!help && (
          <p>
            <TextLink onClick={() => setHelp(true)}>I have a problem with the code</TextLink>
          </p>
        )}
      </div>

      {help && (
        <div className="mt-6 rounded-lg border border-border bg-bg-elevated p-5">
          <p className="text-[14px] font-semibold">Still nothing on WhatsApp?</p>
          <p className="mt-1.5 text-[14px] leading-relaxed text-fg-muted">
            Check that WhatsApp is set up on {sent.to} and your phone is online. Codes usually
            arrive within a minute, and each new code replaces the last one.
          </p>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <Secondary type="button" onClick={resend} disabled={wait > 0 || resending}>
              Send a new code
            </Secondary>
            <Secondary type="button" onClick={onChangeNumber}>
              Change number
            </Secondary>
          </div>
        </div>
      )}

      <Footnote>
        {wrong || paused
          ? "After 5 wrong tries we pause sign-up for 15 minutes to protect your number."
          : "pency.ai will never call you to ask for this code."}
      </Footnote>
    </form>
  );
}

/* ───────────── Already has an account ───────────── */

export function ExistingStep({
  initialWho,
  signInOnly,
  onSent,
  onStartOver,
}: {
  initialWho: string;
  /** Came from "Get a sign-in code on WhatsApp", not from sign-up. */
  signInOnly: boolean;
  onSent: (sent: SentCode) => void;
  onStartOver: () => void;
}) {
  const [who, setWho] = useState(initialWho);
  const [error, setError] = useState<string | null>(null);
  const [noNumber, setNoNumber] = useState(false);
  const send = trpc.selfSignup.sendSignInCode.useMutation();

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNoNumber(false);
    try {
      const res = await send.mutateAsync({ who: who.trim() });
      if (!res) return;
      if (res.kind === "no_number") setNoNumber(true);
      else onSent({ codeId: res.codeId, to: res.to, resendAt: res.resendAt });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong. Please try again.");
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <Heading
        title={signInOnly ? "Sign in with WhatsApp" : "Welcome back"}
        text={
          signInOnly
            ? "Enter your email or WhatsApp number and we’ll send a sign-in code to your WhatsApp."
            : "This email or number already has a pency.ai account. Sign in and carry on from where you stopped."
        }
      />
      {error && <Alert>{error}</Alert>}
      {noNumber && (
        <Alert>
          We can’t send a code for these details. Sign in with your password, or check what you
          typed.
        </Alert>
      )}
      <Field label="Email or WhatsApp number">
        {(id, note) => (
          <TextInput
            id={id}
            aria-describedby={note}
            autoComplete="username"
            placeholder="you@company.com or 98765 43210"
            value={who}
            onChange={(e) => setWho(e.target.value)}
            maxLength={255}
          />
        )}
      </Field>
      <Actions>
        <Primary type="submit" busy={send.isPending} busyText="Sending code…">
          Send me a code
        </Primary>
        <Secondary asChild>
          <Link href="/login">Use my password</Link>
        </Secondary>
      </Actions>
      <p className="mt-6 text-[14px] text-fg-muted">
        <TextLink onClick={onStartOver}>
          {signInOnly ? "New to pency.ai? Sign up" : "Sign up with different details"}
        </TextLink>
      </p>
      <Footnote>We don’t show whose account it is until you’ve signed in.</Footnote>
    </form>
  );
}
