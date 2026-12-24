"use client";

import { CircleAlert, CircleCheckBig } from "lucide-react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { type FormEvent, useState } from "react";
import { toast } from "sonner";
import s from "@/app/(auth)/login/login.module.css";
import { GlowBorder } from "@/components/effects/glow-border";
import { GradientMesh } from "@/components/effects/gradient-mesh";
import { GridBg } from "@/components/effects/grid-bg";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { signIn, useSession } from "@/lib/auth-client";
import { trpc } from "@/lib/trpc/client";

function roleLabel(r?: string) {
  if (r === "viewer") return "Viewer · read-only";
  if (r === "accountant") return "Accountant";
  if (r === "owner") return "Owner";
  return r ?? "";
}

/**
 * Where an invite link lands: the approval email for a new company's owner,
 * or an owner inviting a teammate. Someone without a pency.ai account chooses a
 * password here and goes straight in; someone with one signs in to accept.
 */
export default function InvitePage() {
  const { token } = useParams<{ token: string }>();
  const router = useRouter();
  const { data: session, isPending: sessionLoading } = useSession();
  const info = trpc.members.inviteInfo.useQuery({ token }, { retry: false });

  const accept = trpc.members.acceptInvite.useMutation({
    onSuccess: () => {
      toast.success("You've joined the team");
      router.push("/dashboard");
    },
    onError: (e) => toast.error(e.message),
  });

  const data = info.data;
  const usable = data && !data.expired && data.status === "pending";
  const emailMatch = !!(
    session &&
    data &&
    session.user.email?.toLowerCase() === data.email.toLowerCase()
  );
  const newOwner = data?.role === "owner" && !data.hasAccount;

  let title = "Join pency.ai";
  let sub: React.ReactNode = "Loading your invitation…";
  if (!info.isLoading) {
    if (!data) sub = "This link isn't valid. Check you copied all of it.";
    else if (data.expired) sub = "This link has expired. Ask the pency.ai team for a new one.";
    else if (data.status !== "pending") sub = "This link has already been used. Sign in instead.";
    else if (newOwner) {
      title = "Welcome to pency.ai";
      sub = (
        <>
          <b className="text-fg">{data.orgName}</b> is approved. Set a password to sign in.
        </>
      );
    } else {
      title = `Join ${data.orgName}`;
      sub = (
        <>
          You’ve been invited to join <b className="text-fg">{data.orgName}</b> as{" "}
          <b className="text-fg">{roleLabel(data.role)}</b>.
        </>
      );
    }
  }

  return (
    <main
      className={`${s.theme} relative min-h-screen overflow-hidden flex items-center justify-center py-10`}
    >
      <GridBg />
      <GradientMesh />

      <div className="relative z-10 w-full max-w-sm px-4">
        <div className="mb-8 text-center">
          <span className="font-mono text-2xl font-bold tracking-tight text-fg">
            pency<span className="text-accent">.ai</span>
          </span>
          <h1 className="mt-3 text-[19px] font-semibold text-fg">{title}</h1>
          <p className="mt-1.5 text-[13.5px] leading-relaxed text-fg-muted">{sub}</p>
        </div>

        <GlowBorder rounded="var(--radius-lg)" className="rounded-lg">
          <div className="rounded-lg border border-transparent bg-bg-elevated p-6">
            {!data || !usable ? (
              <div className="space-y-4 text-center">
                {data && !info.isLoading && (
                  <CircleAlert className="mx-auto h-7 w-7 text-fg-subtle" />
                )}
                <Button asChild className={`w-full ${s.submit}`}>
                  <Link href="/login">Go to sign in</Link>
                </Button>
              </div>
            ) : sessionLoading ? (
              <p className="text-sm text-fg-muted">Checking your session…</p>
            ) : session ? (
              emailMatch ? (
                <Button
                  className={`w-full ${s.submit}`}
                  onClick={() => accept.mutate({ token })}
                  disabled={accept.isPending}
                >
                  {accept.isPending ? "Joining…" : `Accept and join ${data.orgName}`}
                </Button>
              ) : (
                <p className="text-sm leading-relaxed text-fg-muted">
                  This link is for <b className="text-fg">{data.email}</b>, but you’re signed in as{" "}
                  {session.user.email}. Sign out, then open the link again.
                </p>
              )
            ) : data.hasAccount ? (
              <div className="space-y-3">
                <p className="text-sm text-fg-muted">
                  You already have a pency.ai account. Sign in with{" "}
                  <b className="text-fg">{data.email}</b> to accept.
                </p>
                <Button asChild className={`w-full ${s.submit}`}>
                  <Link href={`/login?callbackUrl=/invite/${token}`}>Sign in</Link>
                </Button>
              </div>
            ) : (
              <SetPasswordForm
                token={token}
                email={data.email}
                suggestedName={data.suggestedName ?? ""}
              />
            )}
          </div>
        </GlowBorder>
      </div>
    </main>
  );
}

function SetPasswordForm({
  token,
  email,
  suggestedName,
}: {
  token: string;
  email: string;
  suggestedName: string;
}) {
  const [name, setName] = useState(suggestedName);
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [state, setState] = useState<"idle" | "saving" | "signing-in">("idle");
  const create = trpc.members.acceptInviteNewAccount.useMutation();

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (password.length < 8) return setError("Use at least 8 characters.");
    if (password !== confirm) return setError("The two passwords don't match.");

    setState("saving");
    try {
      await create.mutateAsync({ token, name, password });
    } catch (err) {
      setState("idle");
      return setError(
        err instanceof Error ? err.message : "Something went wrong. Please try again.",
      );
    }
    setState("signing-in");
    const { error: signInError } = await signIn.email({ email, password });
    if (signInError) {
      // The account exists now; they can sign in normally.
      window.location.href = "/login";
      return;
    }
    // A full load so the first request carries the new session cookie.
    window.location.href = "/dashboard";
  }

  const busy = state !== "idle";
  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor="email">Email address</Label>
        <Input id="email" type="email" value={email} readOnly autoComplete="username" />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="name">Your name</Label>
        <Input
          id="name"
          required
          maxLength={120}
          autoComplete="name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          disabled={busy}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="password">Choose a password</Label>
        <Input
          id="password"
          type="password"
          required
          minLength={8}
          maxLength={128}
          autoComplete="new-password"
          placeholder="At least 8 characters"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          disabled={busy}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="confirm">Type it again</Label>
        <Input
          id="confirm"
          type="password"
          required
          autoComplete="new-password"
          value={confirm}
          onChange={(e) => setConfirm(e.target.value)}
          disabled={busy}
        />
      </div>

      {error && (
        <p role="alert" className="text-[12.5px] text-rose-400">
          {error}
        </p>
      )}

      <Button type="submit" className={`w-full ${s.submit}`} disabled={busy}>
        {state === "saving" ? (
          "Setting up your account…"
        ) : state === "signing-in" ? (
          <>
            <CircleCheckBig className="h-4 w-4" /> Signing you in…
          </>
        ) : (
          "Set password and sign in"
        )}
      </Button>
    </form>
  );
}
