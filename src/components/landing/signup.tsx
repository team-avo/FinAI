"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { ArrowRight, Check, Crown, Rocket, Sprout, X } from "lucide-react";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { PlanId } from "@/lib/signups/rules";
import c from "./signup.module.css";

/* ───────── plans ───────── */

type Plan = {
  id: PlanId;
  name: string;
  icon: typeof Sprout;
  tone: string;
  // Fill these in when the plan details are ready. Until then the cards and the
  // details pop-up show placeholders.
  summary?: string;
  price?: string;
  features?: string[];
};

const PLAN_BY_ID: Record<PlanId, Plan> = {
  basic: { id: "basic", name: "Basic", icon: Sprout, tone: c.toneBasic },
  pro: { id: "pro", name: "Pro", icon: Rocket, tone: c.tonePro },
  exclusive: { id: "exclusive", name: "Exclusive", icon: Crown, tone: c.toneExclusive },
};

const PLANS = Object.values(PLAN_BY_ID);

/* ───────── shared controller ───────── */

type SignupApi = {
  openSignup: (plan?: PlanId) => void;
  openPlan: (plan: PlanId) => void;
};

const SignupContext = createContext<SignupApi | null>(null);

function useSignup() {
  const api = useContext(SignupContext);
  if (!api) throw new Error("useSignup must be used inside <SignupProvider>");
  return api;
}

/** Sign-up has its own page now: /signup, with the plan picked here passed along. */
function goToSignup(plan?: PlanId) {
  window.location.assign(plan ? `/signup?plan=${plan}` : "/signup");
}

// Owns the plan details pop-up so any button on the page can open it. The
// pop-up renders inside the landing page's wrapper so it picks up its colours
// and fonts.
export function SignupProvider({ children }: { children: ReactNode }) {
  // The button that opened the pop-up. Radix only returns focus to a
  // <Dialog.Trigger>, and this pop-up is opened from code, so focus is put
  // back here by hand when it closes.
  const opener = useRef<HTMLElement | null>(null);
  const [detailsPlan, setDetailsPlan] = useState<PlanId | null>(null);

  const api = useMemo<SignupApi>(
    () => ({
      openSignup: goToSignup,
      openPlan: (plan) => {
        opener.current =
          document.activeElement instanceof HTMLElement ? document.activeElement : null;
        setDetailsPlan(plan);
      },
    }),
    [],
  );

  const restoreFocus = useCallback((e: Event) => {
    e.preventDefault();
    if (opener.current?.isConnected) opener.current.focus();
  }, []);

  // Old links to /?signup (or ?signup=<plan>) go to the sign-up page.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("signup")) return;
    const asked = url.searchParams.get("signup");
    goToSignup(asked && asked in PLAN_BY_ID ? (asked as PlanId) : undefined);
  }, []);

  return (
    <SignupContext.Provider value={api}>
      {children}
      <PlanDetails
        plan={detailsPlan}
        onClose={() => setDetailsPlan(null)}
        onPurchase={goToSignup}
        onCloseAutoFocus={restoreFocus}
      />
    </SignupContext.Provider>
  );
}

// Goes to the sign-up page with no plan chosen.
export function SignupButton({ className, children }: { className?: string; children: ReactNode }) {
  const { openSignup } = useSignup();
  return (
    <button type="button" className={className} onClick={() => openSignup()}>
      {children}
    </button>
  );
}

/* ───────── plan cards ───────── */

export function PlanCards() {
  const { openSignup, openPlan } = useSignup();
  return (
    <div className={c.plans}>
      {PLANS.map((p) => {
        const Icon = p.icon;
        return (
          <article key={p.id} className={`${c.plan} ${p.tone}`}>
            <span className={c.planIcon}>
              <Icon size={22} />
            </span>
            <h3 className={c.planName}>{p.name}</h3>
            <p className={c.planSummary}>{p.summary ?? "Details coming soon."}</p>
            <p className={c.planPrice}>{p.price ?? "Pricing soon"}</p>
            <button
              type="button"
              className={c.planMore}
              onClick={() => openPlan(p.id)}
              aria-label={`View ${p.name} plan details`}
            >
              View details <ArrowRight size={15} />
            </button>
            <button
              type="button"
              className={c.btnBuy}
              onClick={() => openSignup(p.id)}
              aria-label={`Purchase ${p.name} plan`}
            >
              Purchase
            </button>
          </article>
        );
      })}
    </div>
  );
}

/* ───────── plan details pop-up ───────── */

function PlanDetails({
  plan,
  onClose,
  onPurchase,
  onCloseAutoFocus,
}: {
  plan: PlanId | null;
  onClose: () => void;
  onPurchase: (plan: PlanId) => void;
  onCloseAutoFocus: (e: Event) => void;
}) {
  // Keep showing the last plan while the pop-up closes.
  const last = useRef<PlanId>("basic");
  if (plan) last.current = plan;
  const p = PLAN_BY_ID[last.current];
  const Icon = p.icon;

  return (
    <Dialog.Root
      open={plan !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Overlay className={c.overlay} />
      <Dialog.Content
        className={`${c.dialog} ${c.dialogSm} ${p.tone}`}
        onCloseAutoFocus={onCloseAutoFocus}
      >
        <div className={c.dHead}>
          <span className={c.planIcon}>
            <Icon size={22} />
          </span>
          <div className={c.dHeadText}>
            <Dialog.Title className={c.dTitle}>{p.name} plan</Dialog.Title>
            <Dialog.Description className={c.dSub}>
              {p.summary ?? "Full details for this plan are on their way."}
            </Dialog.Description>
          </div>
          <Dialog.Close className={c.close} aria-label="Close">
            <X size={18} />
          </Dialog.Close>
        </div>

        <div className={c.dBody}>
          <p className={c.detailPrice}>{p.price ?? "Pricing coming soon"}</p>
          {p.features?.length ? (
            <ul className={c.features}>
              {p.features.map((f) => (
                <li key={f}>
                  <Check size={16} />
                  {f}
                </li>
              ))}
            </ul>
          ) : (
            <div className={c.placeholder}>What's included in {p.name} will be listed here.</div>
          )}
        </div>

        <div className={c.dFoot}>
          <Dialog.Close className={c.btnGhost}>Close</Dialog.Close>
          <button type="button" className={c.btnBuy} onClick={() => onPurchase(p.id)}>
            Purchase <ArrowRight size={16} />
          </button>
        </div>
      </Dialog.Content>
    </Dialog.Root>
  );
}
