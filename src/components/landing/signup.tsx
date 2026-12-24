"use client";

import * as Dialog from "@radix-ui/react-dialog";
import * as Select from "@radix-ui/react-select";
import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  CircleCheckBig,
  Crown,
  Pencil,
  Rocket,
  Sprout,
  X,
} from "lucide-react";
import {
  createContext,
  type FormEvent,
  type ReactNode,
  type Ref,
  useCallback,
  useContext,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  BOOKS,
  BUSINESS_TYPES,
  EMAIL,
  GSTIN,
  INVOICE_VOLUMES,
  MOBILE,
  PAN,
  PIN,
  type PlanId,
  type SignupInput,
  STATES,
  TEAM_SIZES,
  TURNOVER,
} from "@/lib/signups/rules";
import { trpc } from "@/lib/trpc/client";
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

// Owns the plan details pop-up and the sign-up form so any button on the page
// can open them. The pop-ups render inside the landing page's wrapper so they
// pick up its colours and fonts.
export function SignupProvider({ children }: { children: ReactNode }) {
  const signupRef = useRef<SignupHandle>(null);
  const handingOff = useRef(false);
  // The button that opened a pop-up. Radix only returns focus to a
  // <Dialog.Trigger>, and these pop-ups are opened from code, so focus is put
  // back here by hand when they close.
  const opener = useRef<HTMLElement | null>(null);
  const [detailsPlan, setDetailsPlan] = useState<PlanId | null>(null);

  const api = useMemo<SignupApi>(() => {
    const remember = () => {
      opener.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    };
    return {
      openSignup: (plan) => {
        remember();
        signupRef.current?.open(plan);
      },
      openPlan: (plan) => {
        remember();
        handingOff.current = false;
        setDetailsPlan(plan);
      },
    };
  }, []);

  const restoreFocus = useCallback((e: Event) => {
    e.preventDefault();
    if (opener.current?.isConnected) opener.current.focus();
  }, []);

  // /?signup opens the form straight away: the sign-in page's "Sign up" link
  // lands here. ?signup=<plan> picks that plan. The flag is taken off the
  // address so a reload doesn't open the form again.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (!url.searchParams.has("signup")) return;
    const asked = url.searchParams.get("signup");
    url.searchParams.delete("signup");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
    signupRef.current?.open(asked && asked in PLAN_BY_ID ? (asked as PlanId) : undefined);
  }, []);

  // Purchase inside the details pop-up: close it and open the form. Focus goes
  // straight to the form, and back to the card's button once the form closes.
  const purchaseFromDetails = useCallback((plan: PlanId) => {
    handingOff.current = true;
    setDetailsPlan(null);
    signupRef.current?.open(plan);
  }, []);

  return (
    <SignupContext.Provider value={api}>
      {children}
      <PlanDetails
        plan={detailsPlan}
        onClose={() => setDetailsPlan(null)}
        onPurchase={purchaseFromDetails}
        onCloseAutoFocus={(e) => {
          if (handingOff.current) {
            e.preventDefault();
            handingOff.current = false;
          } else {
            restoreFocus(e);
          }
        }}
      />
      <SignupDialog ref={signupRef} onCloseAutoFocus={restoreFocus} />
    </SignupContext.Provider>
  );
}

// Opens the sign-up form with no plan chosen (or the one chosen last time).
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

/* ───────── sign-up form ───────── */

type SignupData = {
  plan: PlanId | "";
  companyName: string;
  businessType: string;
  industry: string;
  gstin: string;
  pan: string;
  turnover: string;
  fullName: string;
  role: string;
  email: string;
  phone: string;
  address: string;
  city: string;
  state: string;
  pin: string;
  books: string;
  users: string;
  invoices: string;
  consent: boolean;
};

type Field = keyof SignupData;
type TextField = Exclude<Field, "plan" | "consent">;
type Errors = Partial<Record<Field, string>>;

const EMPTY: SignupData = {
  plan: "",
  companyName: "",
  businessType: "",
  industry: "",
  gstin: "",
  pan: "",
  turnover: "",
  fullName: "",
  role: "",
  email: "",
  phone: "",
  address: "",
  city: "",
  state: "",
  pin: "",
  books: "",
  users: "",
  invoices: "",
  consent: false,
};

const STEPS = [
  { label: "Plan", heading: "Choose a plan", sub: "You can change it any time before you submit." },
  {
    label: "Company",
    heading: "About your company",
    sub: "As it appears on your GST registration, if you have one.",
  },
  {
    label: "Contact",
    heading: "Who should we talk to?",
    sub: "We'll use this to set up your account.",
  },
  {
    label: "Setup",
    heading: "Address and accounting",
    sub: "So pency.ai fits the way you keep your books today.",
  },
  { label: "Review", heading: "Check and submit", sub: "Make sure everything looks right." },
] as const;

const LAST = STEPS.length - 1;

function validate(step: number, d: SignupData): Errors {
  const e: Errors = {};
  if (step === 0 && !d.plan) e.plan = "Choose a plan to continue.";
  if (step === 1) {
    if (!d.companyName.trim()) e.companyName = "Enter your company's name.";
    if (!d.businessType) e.businessType = "Choose a business type.";
    if (d.gstin && !GSTIN.test(d.gstin))
      e.gstin = "A GSTIN has 15 characters, like 27ABCDE1234F1Z5.";
    if (d.pan && !PAN.test(d.pan)) e.pan = "A PAN has 10 characters, like ABCDE1234F.";
  }
  if (step === 2) {
    if (!d.fullName.trim()) e.fullName = "Enter your name.";
    if (!EMAIL.test(d.email.trim())) e.email = "Enter a valid email address.";
    if (!MOBILE.test(d.phone)) e.phone = "Enter a 10-digit mobile number.";
  }
  if (step === 3) {
    if (!d.address.trim()) e.address = "Enter your street address.";
    if (!d.city.trim()) e.city = "Enter your city.";
    if (!d.state) e.state = "Choose your state.";
    if (!PIN.test(d.pin)) e.pin = "Enter a 6-digit PIN code.";
    if (!d.books) e.books = "Choose what you use today.";
  }
  if (step === 4 && !d.consent) e.consent = "Please confirm to submit.";
  return e;
}

const hasErrors = (e: Errors) => Object.values(e).some(Boolean);

function submitErrorText(err: unknown) {
  const code = (err as { data?: { code?: string } } | null)?.data?.code;
  if (code === "TOO_MANY_REQUESTS") return (err as Error).message;
  if (code === "BAD_REQUEST")
    return "Some details didn't look right. Please check them and try again.";
  return "Something went wrong. Please try again.";
}

type SignupHandle = { open: (plan?: PlanId) => void };

function SignupDialog({
  ref,
  onCloseAutoFocus,
}: {
  ref: Ref<SignupHandle>;
  onCloseAutoFocus: (e: Event) => void;
}) {
  const uid = useId();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<SignupData>(EMPTY);
  const [step, setStep] = useState(0);
  const [reached, setReached] = useState(0);
  const [errors, setErrors] = useState<Errors>({});
  const [status, setStatus] = useState<"editing" | "sending" | "done">("editing");
  const [submitError, setSubmitError] = useState<string | null>(null);
  // Bot trap: a field people never see. See `website` in the shared rules.
  const [website, setWebsite] = useState("");
  const bodyRef = useRef<HTMLDivElement>(null);
  // Dropdown lists stay inside the dialog: they shrink or open upwards.
  const [dialogEl, setDialogEl] = useState<HTMLDivElement | null>(null);
  const create = trpc.signups.create.useMutation();

  // Entries are kept if the form is closed half-way, so reopening resumes.
  useImperativeHandle(
    ref,
    () => ({
      open(plan) {
        if (plan) setData((d) => ({ ...d, plan }));
        setStep(0);
        setErrors({});
        setOpen(true);
      },
    }),
    [],
  );

  const focusField = useCallback(() => {
    requestAnimationFrame(() => {
      const root = bodyRef.current;
      const el =
        root?.querySelector<HTMLElement>('[aria-invalid="true"]') ??
        root?.querySelector<HTMLElement>("input[name='plan']:checked") ??
        // Skips the hidden native <select> that each dropdown keeps for forms.
        root?.querySelector<HTMLElement>('input:not([aria-hidden="true"]), [role="combobox"]');
      el?.focus();
    });
  }, []);

  const set = <K extends Field>(key: K, value: SignupData[K]) => {
    setData((d) => ({ ...d, [key]: value }));
    if (errors[key]) setErrors((e) => ({ ...e, [key]: undefined }));
  };

  const goTo = (i: number) => {
    setStep(i);
    setErrors({});
    setSubmitError(null);
    focusField();
  };

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next && status === "done") {
      setData(EMPTY);
      setStep(0);
      setReached(0);
      setErrors({});
      setStatus("editing");
    }
  };

  async function onSubmit(ev: FormEvent<HTMLFormElement>) {
    ev.preventDefault();
    if (step < LAST) {
      const found = validate(step, data);
      setErrors(found);
      if (hasErrors(found)) return focusField();
      const next = step + 1;
      setReached((r) => Math.max(r, next));
      return goTo(next);
    }
    // Last step: re-check every section in case one was edited out of order.
    for (let i = 0; i <= LAST; i++) {
      const found = validate(i, data);
      if (hasErrors(found)) {
        setStep(i);
        setErrors(found);
        return focusField();
      }
    }
    setStatus("sending");
    setSubmitError(null);
    try {
      // Every section passed its checks above, so the data has the shape the
      // server expects; the server checks it again before saving.
      await create.mutateAsync({ ...data, website } as SignupInput);
      setStatus("done");
    } catch (err) {
      setStatus("editing");
      setSubmitError(submitErrorText(err));
    }
  }

  const id = (k: Field) => `${uid}-${k}`;
  const describedBy = (k: Field, hint?: string) =>
    errors[k] ? `${id(k)}-error` : hint ? `${id(k)}-hint` : undefined;

  const shell = (
    k: Field,
    label: string,
    input: ReactNode,
    o: { optional?: boolean; hint?: string },
  ) => (
    <div className={c.field}>
      <label htmlFor={id(k)} className={c.label}>
        {label}
        {o.optional && <span className={c.optional}> (optional)</span>}
      </label>
      {input}
      {errors[k] ? (
        <p id={`${id(k)}-error`} className={c.error}>
          {errors[k]}
        </p>
      ) : o.hint ? (
        <p id={`${id(k)}-hint`} className={c.hint}>
          {o.hint}
        </p>
      ) : null}
    </div>
  );

  const text = (
    k: TextField,
    label: string,
    o: {
      optional?: boolean;
      hint?: string;
      placeholder?: string;
      type?: string;
      autoComplete?: string;
      upper?: boolean;
      maxLength?: number;
      inputMode?: "numeric" | "email" | "text";
    } = {},
  ) =>
    shell(
      k,
      label,
      <input
        id={id(k)}
        className={`${c.input} ${o.upper ? c.mono : ""}`}
        type={o.type ?? "text"}
        value={data[k]}
        placeholder={o.placeholder}
        autoComplete={o.autoComplete}
        inputMode={o.inputMode}
        maxLength={o.maxLength}
        aria-invalid={errors[k] ? true : undefined}
        aria-describedby={describedBy(k, o.hint)}
        onChange={(e) => {
          let v = e.target.value;
          if (o.upper) v = v.toUpperCase().replace(/\s/g, "");
          if (o.inputMode === "numeric") v = v.replace(/\D/g, "");
          set(k, v);
        }}
      />,
      o,
    );

  const select = (
    k: TextField,
    label: string,
    options: readonly string[],
    o: { optional?: boolean; hint?: string } = {},
  ) =>
    shell(
      k,
      label,
      // A styled list instead of the browser's own menu, which ignores the
      // page's look and can spill past the dialog. It opens below the field,
      // exactly as wide as it, and scrolls when the list is long.
      <Select.Root value={data[k]} onValueChange={(v) => set(k, v)}>
        <Select.Trigger
          id={id(k)}
          className={c.select}
          aria-invalid={errors[k] ? true : undefined}
          aria-describedby={describedBy(k, o.hint)}
        >
          <Select.Value placeholder="Choose…" />
          <Select.Icon className={c.selectIcon}>
            <ChevronDown size={16} />
          </Select.Icon>
        </Select.Trigger>
        <Select.Portal>
          <Select.Content
            className={c.selectMenu}
            position="popper"
            side="bottom"
            sideOffset={6}
            collisionBoundary={dialogEl}
            collisionPadding={10}
          >
            <Select.Viewport className={c.selectList}>
              {options.map((opt) => (
                <Select.Item key={opt} value={opt} className={c.selectItem}>
                  <Select.ItemText>{opt}</Select.ItemText>
                  <Select.ItemIndicator className={c.selectCheck}>
                    <Check size={15} strokeWidth={2.5} />
                  </Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.Viewport>
          </Select.Content>
        </Select.Portal>
      </Select.Root>,
      o,
    );

  const phoneShown = data.phone
    ? `+91 ${data.phone.slice(0, 5)} ${data.phone.slice(5)}`.trim()
    : "";
  const review = [
    { step: 0, title: "Plan", rows: [["Plan", data.plan ? PLAN_BY_ID[data.plan].name : ""]] },
    {
      step: 1,
      title: "Company",
      rows: [
        ["Company", data.companyName],
        ["Business type", data.businessType],
        ["Industry", data.industry],
        ["GSTIN", data.gstin],
        ["PAN", data.pan],
        ["Annual turnover", data.turnover],
      ],
    },
    {
      step: 2,
      title: "Contact",
      rows: [
        ["Name", data.fullName],
        ["Role", data.role],
        ["Email", data.email],
        ["WhatsApp", phoneShown],
      ],
    },
    {
      step: 3,
      title: "Setup",
      rows: [
        ["Address", [data.address, data.city, data.state, data.pin].filter(Boolean).join(", ")],
        ["Accounting software", data.books],
        ["People using pency.ai", data.users],
        ["Invoices per month", data.invoices],
      ],
    },
  ] as const;

  const current = STEPS[step];
  const done = status === "done";
  const firstName = data.fullName.trim().split(/\s+/)[0];

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Overlay className={c.overlay} />
      <Dialog.Content
        ref={setDialogEl}
        className={c.dialog}
        onCloseAutoFocus={onCloseAutoFocus}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          focusField();
        }}
      >
        <div className={c.dHead}>
          <div className={c.dHeadText}>
            <Dialog.Title className={c.dTitle}>Sign up your company</Dialog.Title>
            <Dialog.Description className={c.dSub}>
              {done
                ? "Submitted for review"
                : `Step ${step + 1} of ${STEPS.length} · ${current.label}`}
            </Dialog.Description>
          </div>
          <Dialog.Close className={c.close} aria-label="Close">
            <X size={18} />
          </Dialog.Close>
        </div>

        {done ? (
          <div className={c.done}>
            <span className={c.doneIcon}>
              <CircleCheckBig size={34} />
            </span>
            <h3>Your sign-up has been submitted</h3>
            <p>
              Thanks, {firstName}. Our team will review {data.companyName}’s details for the{" "}
              {data.plan ? PLAN_BY_ID[data.plan].name : ""} plan and approve your account. We’ll
              email <b>{data.email}</b> as soon as it’s approved.
            </p>
            <ol className={c.nextSteps} aria-label="What happens next">
              <li>
                <span>1</span>We review your details
              </li>
              <li>
                <span>2</span>You get an approval email
              </li>
              <li>
                <span>3</span>Set your password and sign in
              </li>
            </ol>
            <Dialog.Close className={c.btnBuy}>Done</Dialog.Close>
          </div>
        ) : (
          <>
            <ol className={c.steps} aria-label="Sign-up progress">
              {STEPS.map((s, i) => (
                <li key={s.label}>
                  <button
                    type="button"
                    className={`${c.stepBtn} ${i < step ? c.stepDone : ""} ${i === step ? c.stepNow : ""}`}
                    disabled={i > reached || i === step}
                    aria-current={i === step ? "step" : undefined}
                    onClick={() => goTo(i)}
                  >
                    <span className={c.stepBar} />
                    <span className={c.stepLabel}>{s.label}</span>
                  </button>
                </li>
              ))}
            </ol>

            <form className={c.form} onSubmit={onSubmit} noValidate>
              <div className={c.trap} aria-hidden="true">
                <label>
                  Website
                  <input
                    type="text"
                    name="website"
                    tabIndex={-1}
                    autoComplete="off"
                    value={website}
                    onChange={(e) => setWebsite(e.target.value)}
                  />
                </label>
              </div>
              <div className={c.dBody} ref={bodyRef}>
                <div className={c.stepHead}>
                  <h3>{current.heading}</h3>
                  <p>{current.sub}</p>
                </div>

                {step === 0 && (
                  <fieldset
                    className={c.planPick}
                    aria-describedby={errors.plan ? `${id("plan")}-error` : undefined}
                  >
                    <legend className={c.srOnly}>Plan</legend>
                    {PLANS.map((p) => {
                      const Icon = p.icon;
                      return (
                        <label key={p.id} className={`${c.planOpt} ${p.tone}`}>
                          <input
                            type="radio"
                            name="plan"
                            value={p.id}
                            className={c.srOnly}
                            checked={data.plan === p.id}
                            onChange={() => set("plan", p.id)}
                          />
                          <span className={`${c.planIcon} ${c.planIconSm}`}>
                            <Icon size={19} />
                          </span>
                          <span className={c.planOptText}>
                            <b>{p.name}</b>
                            <small>{p.price ?? "Pricing coming soon"}</small>
                          </span>
                          <span className={c.planTick}>
                            <Check size={14} />
                          </span>
                        </label>
                      );
                    })}
                    {errors.plan && (
                      <p id={`${id("plan")}-error`} className={c.error}>
                        {errors.plan}
                      </p>
                    )}
                  </fieldset>
                )}

                {step === 1 && (
                  <div className={c.grid}>
                    {text("companyName", "Company name", { autoComplete: "organization" })}
                    <div className={c.row2}>
                      {select("businessType", "Business type", BUSINESS_TYPES)}
                      {text("industry", "Industry", {
                        optional: true,
                        placeholder: "e.g. Retail, design",
                      })}
                    </div>
                    <div className={c.row2}>
                      {text("gstin", "GSTIN", {
                        optional: true,
                        upper: true,
                        maxLength: 15,
                        placeholder: "27ABCDE1234F1Z5",
                        hint: "Leave blank if you're not GST registered.",
                      })}
                      {text("pan", "PAN", {
                        optional: true,
                        upper: true,
                        maxLength: 10,
                        placeholder: "ABCDE1234F",
                      })}
                    </div>
                    {select("turnover", "Annual turnover", TURNOVER, { optional: true })}
                  </div>
                )}

                {step === 2 && (
                  <div className={c.grid}>
                    <div className={c.row2}>
                      {text("fullName", "Your full name", { autoComplete: "name" })}
                      {text("role", "Your role", {
                        optional: true,
                        placeholder: "e.g. Owner, Finance manager",
                        autoComplete: "organization-title",
                      })}
                    </div>
                    {text("email", "Work email", {
                      type: "email",
                      inputMode: "email",
                      autoComplete: "email",
                      placeholder: "you@company.in",
                    })}
                    {shell(
                      "phone",
                      "WhatsApp number",
                      <div className={c.phone}>
                        <span aria-hidden="true">+91</span>
                        <input
                          id={id("phone")}
                          type="tel"
                          inputMode="numeric"
                          autoComplete="tel-national"
                          maxLength={10}
                          placeholder="98765 43210"
                          value={data.phone}
                          aria-invalid={errors.phone ? true : undefined}
                          aria-describedby={describedBy(
                            "phone",
                            "The number you'll message pency.ai from.",
                          )}
                          onChange={(e) =>
                            set("phone", e.target.value.replace(/\D/g, "").slice(0, 10))
                          }
                        />
                      </div>,
                      { hint: "The number you'll message pency.ai from." },
                    )}
                  </div>
                )}

                {step === 3 && (
                  <div className={c.grid}>
                    {text("address", "Street address", { autoComplete: "street-address" })}
                    <div className={c.row2}>
                      {text("city", "City", { autoComplete: "address-level2" })}
                      {select("state", "State", STATES)}
                    </div>
                    <div className={c.row2}>
                      {text("pin", "PIN code", {
                        inputMode: "numeric",
                        maxLength: 6,
                        autoComplete: "postal-code",
                      })}
                      {select("books", "Accounting software", BOOKS)}
                    </div>
                    <div className={c.row2}>
                      {select("users", "People who'll use pency.ai", TEAM_SIZES, { optional: true })}
                      {select("invoices", "Invoices per month", INVOICE_VOLUMES, {
                        optional: true,
                      })}
                    </div>
                  </div>
                )}

                {step === 4 && (
                  <div className={c.review}>
                    {review.map((sec) => (
                      <section key={sec.title} className={c.revSec}>
                        <div className={c.revHead}>
                          <h4>{sec.title}</h4>
                          <button
                            type="button"
                            className={c.edit}
                            onClick={() => goTo(sec.step)}
                            aria-label={`Edit ${sec.title.toLowerCase()} details`}
                          >
                            <Pencil size={13} /> Edit
                          </button>
                        </div>
                        <dl>
                          {sec.rows.map(([k, v]) => (
                            <div key={k}>
                              <dt>{k}</dt>
                              <dd>{v || "—"}</dd>
                            </div>
                          ))}
                        </dl>
                      </section>
                    ))}
                    <label className={c.consent}>
                      <input
                        type="checkbox"
                        checked={data.consent}
                        aria-invalid={errors.consent ? true : undefined}
                        aria-describedby={errors.consent ? `${id("consent")}-error` : undefined}
                        onChange={(e) => set("consent", e.target.checked)}
                      />
                      <span>
                        I'm authorised to sign up this company, and pency.ai may contact me about this
                        request.
                      </span>
                    </label>
                    {errors.consent && (
                      <p id={`${id("consent")}-error`} className={c.error}>
                        {errors.consent}
                      </p>
                    )}
                    {submitError && (
                      <p className={c.error} role="alert">
                        {submitError}
                      </p>
                    )}
                  </div>
                )}
              </div>

              <div className={c.dFoot}>
                {step > 0 && (
                  <button
                    type="button"
                    className={`${c.btnGhost} ${c.back}`}
                    onClick={() => goTo(step - 1)}
                  >
                    <ArrowLeft size={16} /> Back
                  </button>
                )}
                <button type="submit" className={c.btnBuy} disabled={status === "sending"}>
                  {step < LAST ? (
                    <>
                      Continue <ArrowRight size={16} />
                    </>
                  ) : status === "sending" ? (
                    "Submitting…"
                  ) : (
                    "Submit sign-up"
                  )}
                </button>
              </div>
            </form>
          </>
        )}
      </Dialog.Content>
    </Dialog.Root>
  );
}
