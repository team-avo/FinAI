"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { signIn } from "@/lib/auth-client";
import s from "./login.module.css";

export function LoginForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);

    const { error: err } = await signIn.email({ email, password });

    if (err) {
      setError(err.message ?? "Invalid email or password");
      setLoading(false);
      return;
    }

    // Read callbackUrl from the browser at submit time (no Suspense needed).
    // Full page reload ensures the fresh session cookie is sent with the
    // first server request — router.push() races with cookie registration.
    // With no page asked for, /login/continue picks the landing page: the admin
    // portal for pency.ai's super admins, the customer dashboard for everyone else.
    const params = new URLSearchParams(window.location.search);
    const callbackUrl = params.get("callbackUrl");
    const dest =
      callbackUrl && callbackUrl !== "/" && callbackUrl !== "/login"
        ? callbackUrl
        : "/login/continue";
    window.location.href = dest;
  }

  return (
    <form onSubmit={handleSubmit} className="space-y-5">
      <div className="space-y-2">
        <Label htmlFor="email">Email address</Label>
        <Input
          id="email"
          type="email"
          placeholder="you@company.com"
          autoComplete="email"
          required
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          disabled={loading}
          className={s.field}
        />
      </div>

      <div className="space-y-2">
        <Label htmlFor="password">Password</Label>
        <Input
          id="password"
          type="password"
          placeholder="••••••••"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          disabled={loading}
          className={s.field}
        />
      </div>

      {error && (
        <p role="alert" className="text-[13px] text-negative">
          {error}
        </p>
      )}

      <Button type="submit" className={`w-full ${s.submit} ${s.big}`} size="lg" disabled={loading}>
        {loading ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}
