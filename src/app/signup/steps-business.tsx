"use client";

import { useState } from "react";
import { checkGstin, normalizeGstin } from "@/lib/gst/gstin";
import { PAN, STATES } from "@/lib/signups/rules";
import { trpc } from "@/lib/trpc/client";
import {
  Actions,
  Alert,
  Facts,
  Field,
  Footnote,
  Heading,
  Notice,
  Primary,
  Secondary,
  TextInput,
} from "./ui";

export interface BusinessDraft {
  name: string;
  gstin: string | null;
  pan: string | null;
  address: string;
}

type Found = {
  gstin: string;
  pan: string;
  state: string;
  legalName: string;
  status: string;
  active: boolean;
  address: string;
};

type View =
  | { at: "gstin"; error?: string }
  | { at: "found"; record: Found }
  | { at: "cancelled"; record: Found }
  | { at: "manual"; gstin: string; pan: string; state: string; why: "not_set_up" | "error" }
  | { at: "taken"; gstin: string }
  | { at: "nogst" };

const NOT_FOUND = "We can’t find this GSTIN. Check the last few characters.";

/**
 * Step 2. With a GSTIN we fill in the business from its GST record (or ask
 * for the name and address when the record can't be read). Without one, the
 * PAN, name and address are typed in.
 */
export function BusinessStep({
  person,
  lookup,
  onDraft,
  onSaved,
}: {
  person: { name: string; phone: string };
  /** A GST lookup is set up, so the record fills in more than the PAN and state. */
  lookup: boolean;
  /** What's on screen, so the sample invoice can show it. */
  onDraft: (b: BusinessDraft) => void;
  onSaved: () => void;
}) {
  const [view, setView] = useState<View>({ at: "gstin" });
  const [gstin, setGstin] = useState("");
  const check = trpc.selfSignup.checkGstin.useMutation();

  function show(next: View) {
    setView(next);
    if (next.at === "found" || next.at === "cancelled") {
      onDraft({
        name: next.record.legalName,
        gstin: next.record.gstin,
        pan: next.record.pan,
        address: next.record.address,
      });
    } else if (next.at === "manual") {
      onDraft({ name: "", gstin: next.gstin, pan: next.pan, address: "" });
    } else {
      onDraft({ name: "", gstin: null, pan: null, address: "" });
    }
  }

  async function lookUp(e?: React.FormEvent) {
    e?.preventDefault();
    const typed = normalizeGstin(gstin);
    const local = checkGstin(typed);
    if (!local.ok) {
      setView({
        at: "gstin",
        error:
          local.reason === "length"
            ? "A GSTIN has 15 characters. Check you’ve typed all of them."
            : NOT_FOUND,
      });
      return;
    }
    try {
      const res = await check.mutateAsync({ gstin: typed });
      if (res.kind === "invalid" || res.kind === "not_found")
        show({ at: "gstin", error: NOT_FOUND });
      else if (res.kind === "taken") show({ at: "taken", gstin: res.gstin });
      else if (res.kind === "unavailable") show({ at: "manual", ...res.derived, why: res.why });
      else {
        const record = { ...res.derived, ...res.record };
        show(res.record.active ? { at: "found", record } : { at: "cancelled", record });
      }
    } catch (err) {
      setView({
        at: "gstin",
        error: err instanceof Error ? err.message : "Something went wrong. Please try again.",
      });
    }
  }

  const anotherGstin = () => {
    setGstin("");
    show({ at: "gstin" });
  };

  if (view.at === "nogst") {
    return (
      <NoGstForm onDraft={onDraft} onSaved={onSaved} onHaveGstin={() => show({ at: "gstin" })} />
    );
  }
  if (view.at === "manual") {
    return (
      <ManualGstForm
        view={view}
        onDraft={onDraft}
        onSaved={onSaved}
        onRetry={async () => {
          await lookUp();
        }}
        onAnother={anotherGstin}
        retrying={check.isPending}
      />
    );
  }
  if (view.at === "found") {
    return <ConfirmFound record={view.record} onSaved={onSaved} onAnother={anotherGstin} />;
  }
  if (view.at === "cancelled") {
    return (
      <div>
        <Heading title="Add your business" />
        <Alert>
          This GSTIN is {view.record.status.toLowerCase()}, so it can’t be used on an invoice.
        </Alert>
        <Facts title="From your GST record" rows={recordRows(view.record)} />
        <Actions>
          <Primary type="button" onClick={anotherGstin}>
            Use another GSTIN
          </Primary>
          <Secondary type="button" onClick={() => show({ at: "nogst" })}>
            I’m not registered for GST
          </Secondary>
        </Actions>
        <Footnote>
          Think this is a mistake? Check your status on the GST portal, then come back. Your
          progress is saved.
        </Footnote>
      </div>
    );
  }
  if (view.at === "taken") {
    return <BusinessTaken gstin={view.gstin} person={person} onAnother={anotherGstin} />;
  }

  const failed = !!view.error;
  return (
    <form onSubmit={lookUp} noValidate>
      <Heading
        title="Add your business"
        text={
          lookup
            ? "Enter your GSTIN and we’ll fill in the rest, so you don’t have to type it."
            : "Enter your GSTIN and we’ll fill in your PAN and state from it."
        }
      />
      <Field
        label="GSTIN"
        hint="15 characters, on your GST certificate. We use it to put the right name, address and tax on your invoices."
        error={view.error}
      >
        {(id, note) => (
          <TextInput
            id={id}
            aria-describedby={note}
            placeholder="e.g. 29ABCDE1234F1Z5"
            autoComplete="off"
            spellCheck={false}
            value={gstin}
            invalid={failed}
            maxLength={18}
            onChange={(e) => {
              setGstin(e.target.value.toUpperCase());
              if (failed) setView({ at: "gstin" });
            }}
            className="font-mono uppercase tracking-wider placeholder:normal-case placeholder:tracking-normal"
          />
        )}
      </Field>
      {!failed && (
        <div className="mt-6">
          <Facts
            dashed
            title="These fill in automatically"
            rows={(lookup
              ? ["Legal name", "PAN", "GST status", "State", "Registered address"]
              : ["PAN", "State"]
            ).map((label) => ({
              label,
              value: <span className="text-fg-subtle">—</span>,
            }))}
          />
        </div>
      )}
      <Actions>
        <Primary type="submit" busy={check.isPending} busyText="Looking it up…">
          {failed ? "Try again" : "Get my details"}
        </Primary>
        <Secondary type="button" onClick={() => show({ at: "nogst" })}>
          I’m not registered for GST
        </Secondary>
      </Actions>
      <Footnote>
        {failed
          ? "Nothing is saved until you confirm the details are yours."
          : lookup
            ? "We only look up your public GST record. We can’t see your returns or your GST portal login."
            : "We never see your GST returns or your GST portal login."}
      </Footnote>
    </form>
  );
}

function recordRows(r: Found) {
  return [
    { label: "Legal name", value: r.legalName },
    { label: "GSTIN", value: <span className="font-mono">{r.gstin}</span> },
    { label: "PAN", value: <span className="font-mono">{r.pan}</span> },
    {
      label: "GST status",
      value: <span className={r.active ? "text-brand" : "text-negative"}>{r.status}</span>,
    },
    { label: "State", value: r.state },
    { label: "Registered address", value: r.address },
  ];
}

function ConfirmFound({
  record,
  onSaved,
  onAnother,
}: {
  record: Found;
  onSaved: () => void;
  onAnother: () => void;
}) {
  const save = trpc.selfSignup.saveBusiness.useMutation();
  const [error, setError] = useState<string | null>(null);
  async function confirm() {
    setError(null);
    try {
      await save.mutateAsync({
        kind: "gst",
        gstin: record.gstin,
        legalName: record.legalName,
        address: record.address,
      });
      onSaved();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "We couldn’t save your business. Please try again.",
      );
    }
  }
  return (
    <div>
      <Heading title="Is this your business?" text="Here’s what your GST record says." />
      {error && <Alert>{error}</Alert>}
      <Facts title="From your GST record" rows={recordRows(record)} />
      <Actions>
        <Primary type="button" onClick={confirm} busy={save.isPending} busyText="Saving…">
          Yes, this is my business
        </Primary>
        <Secondary type="button" onClick={onAnother}>
          Use another GSTIN
        </Secondary>
      </Actions>
      <Footnote>These details go on your invoices and into your books.</Footnote>
    </div>
  );
}

/** When the GST record can't be read: the person types the name and address. */
function ManualGstForm({
  view,
  onDraft,
  onSaved,
  onRetry,
  onAnother,
  retrying,
}: {
  view: { gstin: string; pan: string; state: string; why: "not_set_up" | "error" };
  onDraft: (b: BusinessDraft) => void;
  onSaved: () => void;
  onRetry: () => Promise<void>;
  onAnother: () => void;
  retrying: boolean;
}) {
  const [legalName, setLegalName] = useState("");
  const [address, setAddress] = useState("");
  const [errors, setErrors] = useState<{ name?: string; address?: string }>({});
  const [error, setError] = useState<string | null>(null);
  const save = trpc.selfSignup.saveBusiness.useMutation();

  const draft = (name: string, addr: string) =>
    onDraft({ name, gstin: view.gstin, pan: view.pan, address: addr });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const next: typeof errors = {};
    if (legalName.trim().length < 2) next.name = "Enter the legal name on your GST certificate.";
    if (address.trim().length < 5) next.address = "Enter your registered address.";
    setErrors(next);
    if (Object.keys(next).length) return;
    try {
      await save.mutateAsync({ kind: "gst", gstin: view.gstin, legalName, address });
      onSaved();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "We couldn’t save your business. Please try again.",
      );
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <Heading
        title="Add your business"
        text={
          view.why === "error"
            ? "The GST lookup isn’t answering right now. Type your details instead."
            : "Type your business details as they appear on your GST certificate."
        }
      />
      {error && <Alert>{error}</Alert>}
      <div className="space-y-6">
        <Facts
          title="From your GSTIN"
          rows={[
            { label: "GSTIN", value: <span className="font-mono">{view.gstin}</span> },
            { label: "PAN", value: <span className="font-mono">{view.pan}</span> },
            { label: "State", value: view.state },
          ]}
        />
        <Field label="Legal name" hint="Exactly as on your GST certificate." error={errors.name}>
          {(id, note) => (
            <TextInput
              id={id}
              aria-describedby={note}
              autoComplete="organization"
              value={legalName}
              invalid={!!errors.name}
              maxLength={200}
              onChange={(e) => {
                setLegalName(e.target.value);
                draft(e.target.value, address);
              }}
            />
          )}
        </Field>
        <Field label="Registered address" error={errors.address}>
          {(id, note) => (
            <textarea
              id={id}
              aria-describedby={note}
              rows={3}
              autoComplete="street-address"
              value={address}
              maxLength={500}
              onChange={(e) => {
                setAddress(e.target.value);
                draft(legalName, e.target.value);
              }}
              className={`w-full rounded border bg-bg-elevated px-3 py-2.5 text-[15px] text-fg placeholder:text-fg-subtle focus-visible:border-border-strong focus-visible:outline-none ${errors.address ? "border-negative" : "border-border"}`}
            />
          )}
        </Field>
      </div>
      <Actions>
        <Primary type="submit" busy={save.isPending} busyText="Saving…">
          Continue
        </Primary>
        {view.why === "error" ? (
          <Secondary type="button" onClick={() => void onRetry()} disabled={retrying}>
            {retrying ? "Trying…" : "Try the lookup again"}
          </Secondary>
        ) : (
          <Secondary type="button" onClick={onAnother}>
            Use another GSTIN
          </Secondary>
        )}
      </Actions>
      <Footnote>These details go on your invoices and into your books.</Footnote>
    </form>
  );
}

function NoGstForm({
  onDraft,
  onSaved,
  onHaveGstin,
}: {
  onDraft: (b: BusinessDraft) => void;
  onSaved: () => void;
  onHaveGstin: () => void;
}) {
  const [pan, setPan] = useState("");
  const [name, setName] = useState("");
  const [address, setAddress] = useState("");
  const [state, setState] = useState("");
  const [errors, setErrors] = useState<
    Partial<Record<"pan" | "name" | "address" | "state", string>>
  >({});
  const [error, setError] = useState<string | null>(null);
  const save = trpc.selfSignup.saveBusiness.useMutation();

  const draft = (p: { pan?: string; name?: string; address?: string }) =>
    onDraft({
      name: p.name ?? name,
      gstin: null,
      pan: (p.pan ?? pan) || null,
      address: p.address ?? address,
    });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const next: typeof errors = {};
    if (!PAN.test(pan.trim().toUpperCase()))
      next.pan = "A PAN looks like ABCDE1234F: 5 letters, 4 numbers, 1 letter.";
    if (name.trim().length < 2) next.name = "Enter the name to show on your invoices.";
    if (address.trim().length < 5) next.address = "Enter your business address.";
    if (!state) next.state = "Choose your state.";
    setErrors(next);
    if (Object.keys(next).length) return;
    try {
      await save.mutateAsync({
        kind: "pan",
        pan: pan.trim().toUpperCase(),
        businessName: name,
        address,
        state: state as (typeof STATES)[number],
      });
      onSaved();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "We couldn’t save your business. Please try again.",
      );
    }
  }

  return (
    <form onSubmit={submit} noValidate>
      <Heading
        title="Add your business"
        text="No GST registration needed. We’ll use your PAN instead."
      />
      {error && <Alert>{error}</Alert>}
      <div className="space-y-6">
        <Field
          label="PAN"
          hint="Goes on your invoices so clients can tell it’s your business."
          error={errors.pan}
        >
          {(id, note) => (
            <TextInput
              id={id}
              aria-describedby={note}
              placeholder="ABCDE1234F"
              autoComplete="off"
              spellCheck={false}
              value={pan}
              maxLength={10}
              invalid={!!errors.pan}
              onChange={(e) => {
                const v = e.target.value.toUpperCase();
                setPan(v);
                draft({ pan: v });
              }}
              className="font-mono uppercase tracking-wider placeholder:normal-case placeholder:tracking-normal"
            />
          )}
        </Field>
        <Field
          label="Business name"
          hint="Shown on your invoices. Use your own name if you work alone."
          error={errors.name}
        >
          {(id, note) => (
            <TextInput
              id={id}
              aria-describedby={note}
              autoComplete="organization"
              value={name}
              maxLength={200}
              invalid={!!errors.name}
              onChange={(e) => {
                setName(e.target.value);
                draft({ name: e.target.value });
              }}
            />
          )}
        </Field>
        <Field label="Address" error={errors.address}>
          {(id, note) => (
            <textarea
              id={id}
              aria-describedby={note}
              rows={3}
              autoComplete="street-address"
              value={address}
              maxLength={500}
              onChange={(e) => {
                setAddress(e.target.value);
                draft({ address: e.target.value });
              }}
              className={`w-full rounded border bg-bg-elevated px-3 py-2.5 text-[15px] text-fg placeholder:text-fg-subtle focus-visible:border-border-strong focus-visible:outline-none ${errors.address ? "border-negative" : "border-border"}`}
            />
          )}
        </Field>
        <Field label="State" error={errors.state}>
          {(id, note) => (
            <select
              id={id}
              aria-describedby={note}
              value={state}
              onChange={(e) => setState(e.target.value)}
              className={`h-11 w-full rounded border bg-bg-elevated px-3 text-[15px] text-fg focus-visible:border-border-strong focus-visible:outline-none ${errors.state ? "border-negative" : "border-border"}`}
            >
              <option value="">Choose your state</option>
              {STATES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          )}
        </Field>
      </div>
      <Actions>
        <Primary type="submit" busy={save.isPending} busyText="Saving…">
          Continue
        </Primary>
        <Secondary type="button" onClick={onHaveGstin}>
          I have a GSTIN
        </Secondary>
      </Actions>
    </form>
  );
}

function BusinessTaken({
  gstin,
  person,
  onAnother,
}: {
  gstin: string;
  person: { name: string; phone: string };
  onAnother: () => void;
}) {
  const ask = trpc.selfSignup.askToJoin.useMutation();
  const [error, setError] = useState<string | null>(null);
  async function askNow() {
    setError(null);
    try {
      await ask.mutateAsync({ gstin });
    } catch (err) {
      setError(err instanceof Error ? err.message : "We couldn’t send that. Please try again.");
    }
  }
  return (
    <div>
      <Heading
        title="This business is already on pency.ai"
        text="To protect its books, only the account owner can let new people in."
      />
      {error && <Alert>{error}</Alert>}
      {ask.data?.sent && (
        <Notice>
          We’ve told the owner. If they know you, they’ll add you from their Team page and you’ll
          get an invite by email.
        </Notice>
      )}
      <div className="rounded-lg border border-border bg-bg-elevated p-5">
        <p className="text-[13px] text-fg-subtle">GSTIN</p>
        <p className="mt-1 font-mono text-[15px]">{gstin}</p>
        <p className="mt-4 text-[14px] leading-relaxed text-fg-muted">
          We can tell the owner that {person.name || "you"}
          {person.phone ? ` (${person.phone})` : ""} {person.name ? "is" : "are"} asking to join.
        </p>
      </div>
      <Actions>
        <Primary
          type="button"
          onClick={askNow}
          busy={ask.isPending}
          busyText="Asking…"
          disabled={!!ask.data?.sent}
        >
          {ask.data?.sent ? "Asked" : "Ask to join"}
        </Primary>
        <Secondary type="button" onClick={onAnother}>
          Use another GSTIN
        </Secondary>
      </Actions>
      <Footnote>
        We don’t show who the owner is, and we won’t share your details without asking you.
      </Footnote>
    </div>
  );
}
