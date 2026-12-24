import { ArrowLeft, Check } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { GlowBorder } from "@/components/effects/glow-border";
import { GradientMesh } from "@/components/effects/gradient-mesh";
import { GridBg } from "@/components/effects/grid-bg";
import s from "./login.module.css";
import { LoginForm } from "./login-form";

export const metadata: Metadata = {
  title: "Sign in",
};

const FACTS = [
  "Send bills, bank statements and questions on WhatsApp",
  "Your Zoho Books kept up to date, GST-ready",
  "Nothing goes out without your yes",
];

function BackHome({ className = "" }: { className?: string }) {
  return (
    <Link
      href="/"
      className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[13px] text-fg-muted transition-colors hover:text-fg ${className}`}
    >
      <ArrowLeft className="h-3.5 w-3.5" />
      Back to home
    </Link>
  );
}

// Two halves on a laptop: who pency.ai is on the left, signing in on the right.
// On a phone they stack, with the heading first.
export default function LoginPage() {
  return (
    <main className={`${s.theme} relative min-h-screen overflow-hidden`}>
      <GridBg />
      <GradientMesh />

      <div className="relative z-10 grid min-h-screen grid-cols-1 lg:grid-cols-2">
        <section className="flex flex-col px-6 pt-6 pb-4 sm:px-10 lg:px-16 lg:py-12 xl:px-24">
          <div className="flex items-center justify-between gap-4">
            <Link href="/" className="font-mono text-2xl font-bold tracking-tight text-fg">
              pency<span className="text-accent">.ai</span>
            </Link>
            <BackHome className="lg:hidden" />
          </div>

          <div className="my-auto max-w-xl pt-10 lg:pt-0">
            <p className={s.eyebrow}>
              <span className={s.pulse} aria-hidden />
              Accounting on WhatsApp · Built for India
            </p>
            <h1 className={s.heading}>
              Bookkeeping as easy as <span className={s.glow}>sending a text.</span>
            </h1>
            <p className="mt-5 text-[15px] leading-relaxed text-fg-muted sm:text-base lg:mt-6 lg:text-lg">
              pency.ai is an AI accountant that lives in your WhatsApp. It keeps your books up to
              date and shows you where your money went.
            </p>
            <ul className="mt-8 hidden space-y-3 lg:block">
              {FACTS.map((fact) => (
                <li key={fact} className="flex items-center gap-3 text-[15px] text-fg">
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-brand/15 text-brand">
                    <Check className="h-3.5 w-3.5" />
                  </span>
                  {fact}
                </li>
              ))}
            </ul>
          </div>

          <p className="hidden text-[12px] text-fg-subtle lg:block">
            Made for Indian businesses on Zoho Books.
          </p>
        </section>

        <section
          className={`${s.formSide} flex flex-col px-6 pt-6 pb-12 sm:px-10 lg:px-16 lg:py-12`}
        >
          <div className="hidden justify-end lg:flex">
            <BackHome />
          </div>

          <div className="mx-auto my-auto w-full max-w-lg">
            <h2 className="text-2xl font-bold tracking-tight text-fg sm:text-3xl">
              Sign in to pency.ai
            </h2>
            <p className="mt-2 text-[15px] text-fg-muted">
              Welcome back. Use the email and password for your company’s account.
            </p>

            <GlowBorder rounded="var(--radius-lg)" className="mt-8 rounded-lg">
              <div className="rounded-lg border border-transparent bg-bg-elevated p-6 sm:p-8">
                <LoginForm />
              </div>
            </GlowBorder>

            <p className="mt-5 text-center text-[14px]">
              <Link href="/signup?mode=signin" className="font-semibold text-brand hover:underline">
                Get a sign-in code on WhatsApp
              </Link>
            </p>

            <p className="mt-6 text-center text-[15px] text-fg-muted">
              New to pency.ai?{" "}
              <Link href="/signup" className="font-semibold text-brand hover:underline">
                Sign up your company
              </Link>
            </p>
          </div>
        </section>
      </div>
    </main>
  );
}
