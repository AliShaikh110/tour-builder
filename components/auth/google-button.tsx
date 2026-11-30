"use client";

import { useEffect, useRef, useState } from "react";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

// Sign in with Google (Google Identity Services). When someone picks an account, Google
// hands us an ID token, which the backend checks at POST /api/auth/google.
//
// Google draws its button inside its own iframe, in its own colours, and only offers white
// or black. So people see an outline button in our theme, and Google's real button lies
// on top of it, invisible, to take the click. The sign-in itself is still Google's.

const CLIENT_ID = process.env.NEXT_PUBLIC_GOOGLE_CLIENT_ID ?? "";
const SCRIPT_SRC = "https://accounts.google.com/gsi/client";

/** False when NEXT_PUBLIC_GOOGLE_CLIENT_ID isn't set: the button is then left out. */
export const googleSignInEnabled = CLIENT_ID !== "";

interface GoogleIdentity {
  initialize(options: {
    client_id: string;
    callback: (response: { credential: string }) => void;
    ux_mode?: "popup" | "redirect";
    context?: "signin" | "signup" | "use";
  }): void;
  renderButton(
    parent: HTMLElement,
    options: { theme?: "outline"; size?: "large"; text?: "signin_with" | "signup_with" | "continue_with"; width?: number; shape?: "rectangular" },
  ): void;
}

declare global {
  interface Window {
    google?: { accounts: { id: GoogleIdentity } };
  }
}

let script: Promise<GoogleIdentity> | null = null;

/** Loads Google's script once per page load. */
function loadGoogle(): Promise<GoogleIdentity> {
  script ??= new Promise<GoogleIdentity>((resolve, reject) => {
    const tag = document.createElement("script");
    tag.src = SCRIPT_SRC;
    tag.async = true;
    tag.onload = () => (window.google ? resolve(window.google.accounts.id) : reject(new Error("Google didn't load.")));
    tag.onerror = () => {
      script = null;
      reject(new Error("Google didn't load."));
    };
    document.head.append(tag);
  });
  return script;
}

/** Google's four-colour "G", as their branding guidelines ask for. */
function GoogleLogo() {
  return (
    <svg viewBox="0 0 48 48" className="size-4" aria-hidden="true">
      <path
        fill="#EA4335"
        d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
      />
      <path
        fill="#4285F4"
        d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
      />
      <path
        fill="#FBBC05"
        d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
      />
      <path
        fill="#34A853"
        d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
      />
    </svg>
  );
}

export function GoogleButton({
  mode,
  onCredential,
  disabled = false,
}: {
  mode: "login" | "register";
  onCredential: (credential: string) => void;
  disabled?: boolean;
}) {
  const container = useRef<HTMLDivElement>(null);
  const callback = useRef(onCredential);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    callback.current = onCredential;
  });

  useEffect(() => {
    const parent = container.current;
    if (!googleSignInEnabled || !parent) return;
    let cancelled = false;
    let observer: ResizeObserver | undefined;
    loadGoogle()
      .then((google) => {
        if (cancelled) return;
        google.initialize({
          client_id: CLIENT_ID,
          callback: (response) => callback.current(response.credential),
          ux_mode: "popup",
          context: mode === "login" ? "signin" : "signup",
        });
        // Google's button is 200–400 px wide and doesn't stretch, so it's redrawn whenever
        // ours changes width (a phone turning, say) to keep covering all of it.
        let drawnWidth = 0;
        observer = new ResizeObserver(() => {
          const width = Math.min(400, Math.max(200, Math.round(parent.offsetWidth)));
          if (width === drawnWidth) return;
          drawnWidth = width;
          google.renderButton(parent, {
            theme: "outline",
            size: "large",
            shape: "rectangular",
            text: mode === "login" ? "continue_with" : "signup_with",
            width,
          });
        });
        observer.observe(parent);
      })
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
      observer?.disconnect();
    };
  }, [mode]);

  if (!googleSignInEnabled) return null;
  if (failed) {
    return <p className="text-sm text-muted-foreground">Google sign-in couldn&apos;t load. Check your connection, or use your email.</p>;
  }
  return (
    <div inert={disabled} className={cn("group relative w-full", disabled && "opacity-50")}>
      {/* What people see. Hover and focus come from the wrapper, since the pointer and
          keyboard focus are really on Google's button above it. */}
      <div
        aria-hidden="true"
        className={cn(
          buttonVariants({ variant: "outline", size: "lg" }),
          "w-full gap-3 rounded-lg border-primary/35 bg-primary/8 px-3.5 text-foreground shadow-[inset_0_1px_0_oklch(1_0_0/0.06)] hover:border-primary/60 hover:bg-primary/14 dark:!bg-primary/8 dark:hover:!bg-primary/14 group-focus-within:border-ring group-focus-within:ring-3 group-focus-within:ring-ring/50",
        )}
      >
        <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-background/85 ring-1 ring-border/70">
          <GoogleLogo />
        </span>
        <span className="flex-1 text-center">
          {mode === "login" ? "Continue with Google" : "Sign up with Google"}
        </span>
      </div>
      {/* What gets clicked: Google's own button, which also carries the accessible name. */}
      <div ref={container} className="absolute inset-0 flex items-center justify-center overflow-hidden opacity-0" />
    </div>
  );
}
