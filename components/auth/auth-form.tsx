"use client";

import { LoaderCircle } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useEffect, useState, type FormEvent } from "react";
import { GoogleButton, googleSignInEnabled } from "@/components/auth/google-button";
import { VerifyEmail } from "@/components/auth/verify-email";
import { Logo } from "@/components/logo";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { ApiError, errorMessage } from "@/lib/api";
import { useAuthStore, useCurrentUser, type Verification } from "@/lib/auth";

type Mode = "login" | "register";

const COPY: Record<Mode, { title: string; intro: string; submit: string; busy: string }> = {
  login: {
    title: "Log in",
    intro: "Your tours are saved to your account.",
    submit: "Log in",
    busy: "Logging in…",
  },
  register: {
    title: "Create your account",
    intro: "Upload 360° photos, link them with hotspots and share the tour.",
    submit: "Create account",
    busy: "Sending your code…",
  },
};

/** Where to go after logging in: the page that asked for it, never another site. */
function safeNext(next: string | string[] | undefined): string {
  return typeof next === "string" && next.startsWith("/") && !next.startsWith("//") ? next : "/";
}

function Shell({ title, intro, children }: { title: string; intro: React.ReactNode; children: React.ReactNode }) {
  return (
    <main className="flex min-h-dvh flex-col items-center justify-center px-4 py-12">
      <div className="w-full max-w-sm">
        <Logo />
        <h1 className="mt-8 text-2xl font-semibold tracking-tight">{title}</h1>
        <p className="mt-1 text-sm text-pretty text-muted-foreground">{intro}</p>
        {children}
      </div>
    </main>
  );
}

function OrDivider() {
  return (
    <div className="my-6 flex items-center gap-3 text-xs text-muted-foreground">
      <Separator className="flex-1" />
      or
      <Separator className="flex-1" />
    </div>
  );
}

/** Prerendered while the browser checks whether someone is already logged in. */
export function AuthSkeleton({ mode }: { mode: Mode }) {
  return (
    <Shell title={COPY[mode].title} intro={COPY[mode].intro}>
      <div className="mt-6 space-y-4" aria-busy="true">
        {googleSignInEnabled && <Skeleton className="mb-6 h-9" />}
        {mode === "register" && <Skeleton className="h-14" />}
        <Skeleton className="h-14" />
        <Skeleton className="h-14" />
        <Skeleton className="h-10" />
      </div>
    </Shell>
  );
}

export function AuthForm({
  mode,
  searchParams,
}: {
  mode: Mode;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { next } = use(searchParams);
  const user = useCurrentUser();
  const login = useAuthStore((s) => s.login);
  const register = useAuthStore((s) => s.register);
  const loginWithGoogle = useAuthStore((s) => s.loginWithGoogle);
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Set while the emailed code is being asked for. */
  const [verification, setVerification] = useState<Verification | null>(null);
  /** What was typed, kept for "Use a different email". */
  const [typed, setTyped] = useState({ name: "", email: "" });
  const target = safeNext(next);
  const copy = COPY[mode];

  // Logged in (just now, or already): carry on to where the visitor was going.
  useEffect(() => {
    if (user) router.replace(target);
  }, [user, router, target]);

  function showError(err: unknown) {
    setError(err instanceof ApiError ? (err.details?.[0]?.message ?? err.message) : errorMessage(err));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const name = String(form.get("name") ?? "");
    const email = String(form.get("email") ?? "");
    const password = String(form.get("password") ?? "");
    setTyped({ name, email });
    setBusy(true);
    setError(null);
    try {
      const pending = mode === "login" ? await login(email, password) : await register(name, email, password);
      // null: logged in, and the effect above moves on.
      if (pending) {
        setVerification(pending);
        setBusy(false);
      }
    } catch (err) {
      showError(err);
      setBusy(false);
    }
  }

  async function handleGoogle(credential: string) {
    setBusy(true);
    setError(null);
    try {
      await loginWithGoogle(credential);
    } catch (err) {
      showError(err);
      setBusy(false);
    }
  }

  if (verification) {
    return (
      <Shell
        title="Check your email"
        intro={
          <>
            We sent a 6-digit code to <span className="font-medium text-foreground">{verification.email}</span>. Enter it
            to finish creating your account.
          </>
        }
      >
        <VerifyEmail
          verification={verification}
          onChange={setVerification}
          onRestart={(message) => {
            setVerification(null);
            setError(message ?? null);
          }}
        />
      </Shell>
    );
  }

  const otherHref = target === "/" ? "" : `?next=${encodeURIComponent(target)}`;

  return (
    <Shell title={copy.title} intro={copy.intro}>
      {googleSignInEnabled && (
        <>
          <div className="mt-6">
            <GoogleButton mode={mode} onCredential={handleGoogle} disabled={busy} />
          </div>
          <OrDivider />
        </>
      )}
      <form onSubmit={handleSubmit} className={googleSignInEnabled ? "space-y-4" : "mt-6 space-y-4"}>
        {mode === "register" && (
          <div className="space-y-1.5">
            <Label htmlFor="name">Name</Label>
            <Input id="name" name="name" autoComplete="name" maxLength={100} defaultValue={typed.name} required autoFocus />
          </div>
        )}
        <div className="space-y-1.5">
          <Label htmlFor="email">Email</Label>
          <Input
            id="email"
            name="email"
            type="email"
            autoComplete="email"
            defaultValue={typed.email}
            required
            autoFocus={mode === "login"}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="password">Password</Label>
          <Input
            id="password"
            name="password"
            type="password"
            autoComplete={mode === "login" ? "current-password" : "new-password"}
            minLength={mode === "register" ? 8 : undefined}
            maxLength={72}
            required
            aria-describedby={mode === "register" ? "password-hint" : undefined}
          />
          {mode === "register" && (
            <p id="password-hint" className="text-xs text-muted-foreground">
              At least 8 characters. We&apos;ll email you a code to confirm your address.
            </p>
          )}
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" size="lg" className="w-full" disabled={busy}>
          {busy && <LoaderCircle className="animate-spin" aria-hidden="true" />}
          {busy ? copy.busy : copy.submit}
        </Button>
      </form>
      <p className="mt-6 text-sm text-muted-foreground">
        {mode === "login" ? "New here? " : "Already have an account? "}
        <Link
          href={`${mode === "login" ? "/register" : "/login"}${otherHref}`}
          className="font-medium text-foreground underline-offset-4 hover:underline"
        >
          {mode === "login" ? "Create an account" : "Log in"}
        </Link>
      </p>
    </Shell>
  );
}
