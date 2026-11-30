"use client";

import { LoaderCircle } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ApiError, errorMessage } from "@/lib/api";
import { useAuthStore, type Verification } from "@/lib/auth";

/** Seconds until `iso`, updated every second (0 once it has passed). */
function useSecondsUntil(iso: string): number {
  const target = new Date(iso).getTime();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (target <= Date.now()) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [target]);
  return Math.max(0, Math.ceil((target - now) / 1000));
}

/**
 * The second step of signing up: the 6-digit code we emailed. The right code creates the
 * account and logs in (the auth form then moves on by itself).
 */
export function VerifyEmail({
  verification,
  onChange,
  onRestart,
}: {
  verification: Verification;
  /** A new code was sent. */
  onChange: (verification: Verification) => void;
  /** Back to the form: a different email, or the sign-up expired (with why). */
  onRestart: (message?: string) => void;
}) {
  const verifyCode = useAuthStore((s) => s.verifyCode);
  const resendCode = useAuthStore((s) => s.resendCode);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [resending, setResending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const wait = useSecondsUntil(verification.resendAvailableAt);

  function handleError(err: unknown) {
    if (err instanceof ApiError && err.code === "SIGN_UP_EXPIRED") onRestart(err.message);
    else setError(err instanceof ApiError ? (err.details?.[0]?.message ?? err.message) : errorMessage(err));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await verifyCode(verification.id, code);
    } catch (err) {
      handleError(err);
      setBusy(false);
    }
  }

  async function handleResend() {
    setResending(true);
    setError(null);
    try {
      onChange(await resendCode(verification.id));
      setCode("");
      toast.success(`We sent a new code to ${verification.email}.`);
    } catch (err) {
      handleError(err);
    } finally {
      setResending(false);
    }
  }

  return (
    <>
      <form onSubmit={handleSubmit} className="mt-6 space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="code">Verification code</Label>
          <Input
            id="code"
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            pattern="\d{6}"
            maxLength={6}
            placeholder="123456"
            className="h-11 text-center font-mono text-lg tracking-[0.5em]"
            value={code}
            onChange={(event) => setCode(event.target.value.replace(/\D/g, "").slice(0, 6))}
            required
            autoFocus
            aria-describedby="code-hint"
            aria-invalid={error ? true : undefined}
          />
          <p id="code-hint" className="text-xs text-muted-foreground">
            The code works for 10 minutes. Check your spam folder if you can&apos;t find the email.
          </p>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" size="lg" className="w-full" disabled={busy || code.length !== 6}>
          {busy && <LoaderCircle className="animate-spin" aria-hidden="true" />}
          {busy ? "Checking…" : "Verify and continue"}
        </Button>
      </form>
      <div className="mt-6 flex flex-wrap items-center justify-between gap-2 text-sm">
        <Button type="button" variant="link" className="h-auto px-0" onClick={handleResend} disabled={resending || wait > 0}>
          {resending ? "Sending…" : wait > 0 ? `Send a new code in ${wait}s` : "Send a new code"}
        </Button>
        <Button type="button" variant="link" className="h-auto px-0 text-muted-foreground" onClick={() => onRestart()}>
          Use a different email
        </Button>
      </div>
    </>
  );
}
