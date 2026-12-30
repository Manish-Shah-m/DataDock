"use client";
import { Eye, EyeOff } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import * as React from "react";
import { Alert, Button, Field, Input } from "@/components/ui";
import { api, errMsg } from "@/lib/api";

type Mode = "login" | "register" | "forgot" | "reset";

const copy: Record<Mode, { title: string; sub: string; cta: string }> = {
  login: { title: "Sign in", sub: "Welcome back to your workspace.", cta: "Sign in" },
  register: { title: "Create your account", sub: "A personal workspace is created for you.", cta: "Create account" },
  forgot: { title: "Reset your password", sub: "We’ll issue a single-use link valid for one hour.", cta: "Send reset link" },
  reset: { title: "Choose a new password", sub: "You’ll be signed out of all other devices.", cta: "Update password" },
};

export function AuthForm({ mode }: { mode: Mode }) {
  const router = useRouter();
  const params = useSearchParams();
  const [busy, setBusy] = React.useState(false);
  const [err, setErr] = React.useState<string | null>(null);
  const [info, setInfo] = React.useState<string | null>(null);
  const [link, setLink] = React.useState<string | null>(null);
  const [show, setShow] = React.useState(false);
  const [f, setF] = React.useState({ name: "", email: "", password: "" });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((p) => ({ ...p, [k]: e.target.value }));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr(null);
    try {
      if (mode === "login") {
        await api("/api/auth/login", { body: { email: f.email, password: f.password } });
        router.replace("/");
        router.refresh();
      } else if (mode === "register") {
        await api("/api/auth/register", { body: f });
        router.replace("/");
        router.refresh();
      } else if (mode === "forgot") {
        const r = await api<{ message: string; devLink?: string }>("/api/auth/forgot", { body: { email: f.email } });
        setInfo(r.message);
        setLink(r.devLink ?? null);
      } else {
        await api("/api/auth/reset", { body: { token: params.get("token") ?? "", password: f.password } });
        setInfo("Password updated. You can sign in now.");
        setTimeout(() => router.replace("/login"), 1200);
      }
    } catch (e) {
      setErr(errMsg(e));
    } finally {
      setBusy(false);
    }
  }

  const c = copy[mode];
  const pw = (
    <Field label={mode === "reset" ? "New password" : "Password"} hint={mode === "register" || mode === "reset" ? "At least 10 characters, with letters and a number." : undefined}>
      <div className="relative">
        <Input type={show ? "text" : "password"} value={f.password} onChange={set("password")} required autoComplete={mode === "login" ? "current-password" : "new-password"} className="pr-8" />
        <button type="button" aria-label={show ? "Hide password" : "Show password"} onClick={() => setShow((s) => !s)} className="absolute right-2 top-2 text-muted hover:text-fg">
          {show ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
        </button>
      </div>
    </Field>
  );
  return (
    <form onSubmit={submit} className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{c.title}</h1>
        <p className="mt-1 text-[13px] text-muted">{c.sub}</p>
      </div>
      {err ? <Alert tone="danger">{err}</Alert> : null}
      {info ? <Alert tone="ok">{info}</Alert> : null}
      {link ? (
        <Alert tone="info" title="Development reset link">
          <a className="break-all text-accent underline" href={link}>{link}</a>
          <div className="mt-1 text-xs text-muted">Shown only because DATADOCK_DEV_RESET_LINKS=true. Wire an email transport for production.</div>
        </Alert>
      ) : null}
      {mode === "register" ? (
        <Field label="Name">
          <Input value={f.name} onChange={set("name")} required autoComplete="name" autoFocus />
        </Field>
      ) : null}
      {mode !== "reset" ? (
        <Field label="Email">
          <Input type="email" value={f.email} onChange={set("email")} required autoComplete="email" autoFocus={mode !== "register"} />
        </Field>
      ) : null}
      {mode !== "forgot" ? pw : null}
      <Button type="submit" variant="primary" className="h-9 w-full" loading={busy}>
        {c.cta}
      </Button>
      <div className="flex justify-between text-[13px] text-muted">
        {mode === "login" ? (
          <>
            <Link className="hover:text-fg" href="/forgot">Forgot password?</Link>
            <Link className="text-accent hover:underline" href="/register">Create an account</Link>
          </>
        ) : (
          <Link className="hover:text-fg" href="/login">← Back to sign in</Link>
        )}
      </div>
    </form>
  );
}
