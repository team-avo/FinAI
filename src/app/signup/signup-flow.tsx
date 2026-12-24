"use client";

import { useCallback, useEffect, useState } from "react";
import { indianMobile, prettyIndianMobile } from "@/lib/signup/phone";
import { trpc } from "@/lib/trpc/client";
import { type BusinessDraft, BusinessStep } from "./steps-business";
import {
  PasswordStep,
  SoftwareStep,
  ZohoConnected,
  ZohoFailed,
  ZohoNoBooks,
} from "./steps-software";
import { CodeStep, ExistingStep, type Person, type SentCode, YouStep } from "./steps-you";
import { Heading, type SampleInvoice, Shell } from "./ui";

export interface SignupStart {
  /** Signed in with a sign-up still to finish. */
  signedIn: boolean;
  plan?: "basic" | "pro" | "exclusive";
  /** Came from "Get a sign-in code on WhatsApp" on the sign-in page. */
  signInOnly: boolean;
  /** Back from Zoho's sign-in page. */
  zoho: "connected" | "failed" | "no_books" | null;
}

/** Before the WhatsApp number is confirmed: no account yet. */
type Before =
  | { at: "you"; phoneProblem?: boolean }
  | { at: "code"; sent: SentCode }
  | { at: "existing" }
  | { at: "signinCode"; sent: SentCode };

const EMPTY_BUSINESS: BusinessDraft = { name: "", gstin: null, pan: null, address: "" };

export function SignupFlow({ start }: { start: SignupStart }) {
  const [signedIn, setSignedIn] = useState(start.signedIn);
  const [before, setBefore] = useState<Before>(
    start.signInOnly ? { at: "existing" } : { at: "you" },
  );
  const [person, setPerson] = useState<Person>({ name: "", email: "", phone: "", consent: false });
  const [draft, setDraft] = useState<BusinessDraft>(EMPTY_BUSINESS);
  const [software, setSoftware] = useState<string | null>(null);
  const [zoho, setZoho] = useState(start.zoho);

  const state = trpc.selfSignup.state.useQuery(undefined, {
    enabled: signedIn,
    refetchOnWindowFocus: false,
  });
  const utils = trpc.useUtils();
  const skip = trpc.selfSignup.skipSoftware.useMutation();
  const send = trpc.selfSignup.sendCode.useMutation();
  const sendSignIn = trpc.selfSignup.sendSignInCode.useMutation();

  // Zoho's ?zoho=… has been read; keep the address bar clean.
  useEffect(() => {
    if (window.location.search) window.history.replaceState(null, "", "/signup");
  }, []);

  // The person's details come from the account once they're signed in.
  const known = state.data?.person;
  const typedPhone = indianMobile(person.phone);
  const shownPerson = known
    ? { name: known.name, email: known.email, phone: known.phone }
    : {
        name: person.name,
        email: person.email,
        phone: typedPhone ? prettyIndianMobile(typedPhone) : "",
      };

  const refresh = useCallback(async () => {
    setDraft(EMPTY_BUSINESS);
    await utils.selfSignup.state.invalidate();
  }, [utils]);

  const notOnWhatsApp = useCallback(() => setBefore({ at: "you", phoneProblem: true }), []);

  // Finished: a full page load so the dashboard reads the new session.
  const finish = () => {
    window.location.href = "/dashboard";
  };

  async function skipSoftware() {
    await skip.mutateAsync();
    setZoho(null);
    await refresh();
  }

  // ── Before the number is confirmed ──
  if (!signedIn) {
    const sample: SampleInvoice = { person: shownPerson, business: EMPTY_BUSINESS, software: null };
    let body: React.ReactNode;
    if (before.at === "you") {
      body = (
        <YouStep
          person={person}
          onChange={setPerson}
          plan={start.plan}
          phoneProblem={!!before.phoneProblem}
          onSent={(sent) => setBefore({ at: "code", sent })}
          onExisting={() => setBefore({ at: "existing" })}
        />
      );
    } else if (before.at === "code") {
      body = (
        <CodeStep
          key={before.sent.codeId}
          sent={before.sent}
          onResend={async () => {
            const res = await send.mutateAsync({
              name: person.name.trim(),
              email: person.email.trim().toLowerCase(),
              phone: person.phone,
              consent: true,
              plan: start.plan,
            });
            if (!res || res.kind !== "sent") {
              setBefore({ at: "existing" });
              throw new Error("This email or number already has an account.");
            }
            const sent = { codeId: res.codeId, to: res.to, resendAt: res.resendAt };
            setBefore({ at: "code", sent });
            return sent;
          }}
          onChangeNumber={() => setBefore({ at: "you" })}
          onVerified={() => setSignedIn(true)}
          onNotOnWhatsApp={notOnWhatsApp}
          onExisting={() => setBefore({ at: "existing" })}
        />
      );
    } else if (before.at === "existing") {
      body = (
        <ExistingStep
          initialWho={person.email || person.phone}
          signInOnly={start.signInOnly}
          onSent={(sent) => setBefore({ at: "signinCode", sent })}
          onStartOver={() => setBefore({ at: "you" })}
        />
      );
    } else {
      body = (
        <CodeStep
          key={before.sent.codeId}
          sent={before.sent}
          onResend={async () => {
            const res = await sendSignIn.mutateAsync({ who: person.email || person.phone });
            if (!res || res.kind !== "sent")
              throw new Error("We can’t send a code for these details.");
            const sent = { codeId: res.codeId, to: res.to, resendAt: res.resendAt };
            setBefore({ at: "signinCode", sent });
            return sent;
          }}
          signIn
          onChangeNumber={() => setBefore({ at: "existing" })}
          onVerified={() => {
            window.location.href = "/login/continue";
          }}
          onNotOnWhatsApp={() => setBefore({ at: "existing" })}
        />
      );
    }
    return (
      <Shell stage={1} sample={sample}>
        {body}
      </Shell>
    );
  }

  // ── Signed in: business, software, password ──
  const s = state.data;
  if (state.isLoading || !s) {
    const sample: SampleInvoice = { person: shownPerson, business: EMPTY_BUSINESS, software: null };
    return (
      <Shell stage={2} sample={sample}>
        {state.isLoading ? (
          <Heading title="One moment…" />
        ) : (
          <Heading
            title="Your sign-up is finished"
            text={
              <a href="/login/continue" className="font-semibold text-brand hover:underline">
                Open your dashboard
              </a>
            }
          />
        )}
      </Shell>
    );
  }

  const business: BusinessDraft = s.business
    ? {
        name: s.business.name,
        gstin: s.business.gstin,
        pan: s.business.pan,
        address: s.business.address,
      }
    : draft;

  if (s.step === "business") {
    return (
      <Shell stage={2} sample={{ person: shownPerson, business, software: null }}>
        <BusinessStep
          person={shownPerson}
          lookup={s.gstLookup}
          onDraft={setDraft}
          onSaved={refresh}
        />
      </Shell>
    );
  }

  if (s.step === "software") {
    const connected = zoho === "connected" || !!s.zoho;
    return (
      <Shell
        stage={3}
        sample={{ person: shownPerson, business, software: connected ? "Zoho Books" : software }}
      >
        {connected ? (
          <ZohoConnected onDone={refresh} />
        ) : zoho === "failed" ? (
          <ZohoFailed onSkip={skipSoftware} skipping={skip.isPending} />
        ) : zoho === "no_books" ? (
          <ZohoNoBooks onSkip={skipSoftware} skipping={skip.isPending} />
        ) : (
          <SoftwareStep onSkip={skipSoftware} skipping={skip.isPending} onPick={setSoftware} />
        )}
      </Shell>
    );
  }

  return (
    <Shell
      stage="done"
      sample={{
        person: shownPerson,
        business,
        software: s.softwareSkipped ? null : s.zoho ? "Zoho Books" : null,
      }}
    >
      <PasswordStep person={shownPerson} onDone={finish} />
    </Shell>
  );
}
