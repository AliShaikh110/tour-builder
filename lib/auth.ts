import { use } from "react";
import { create } from "zustand";
import { api, getToken, setToken } from "./api";

export interface User {
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  role: "user" | "admin";
}

interface AuthResponse {
  token: string;
  user: User;
}

/** A sign-up waiting for the 6-digit code that was emailed. */
export interface Verification {
  id: string;
  email: string;
  codeExpiresAt: string;
  /** When "Send a new code" may be used again. */
  resendAvailableAt: string;
}

type LoginResponse = AuthResponse | { verification: Verification };

interface AuthStore {
  /** null when logged out. */
  user: User | null;
  /** Logs in. Returns the code step instead when the account's sign-up isn't finished. */
  login: (email: string, password: string) => Promise<Verification | null>;
  /** Starts a sign-up: the server emails a code, entered with `verifyCode`. */
  register: (name: string, email: string, password: string) => Promise<Verification>;
  /** Finishes a sign-up with the emailed code, which creates the account and logs in. */
  verifyCode: (verificationId: string, code: string) => Promise<void>;
  resendCode: (verificationId: string) => Promise<Verification>;
  /** Logs in with the ID token Google's button gives us. */
  loginWithGoogle: (credential: string) => Promise<void>;
  logout: () => void;
}

export const useAuthStore = create<AuthStore>()((set) => {
  const signIn = (response: AuthResponse) => {
    setToken(response.token);
    set({ user: response.user });
  };

  return {
    user: null,
    login: async (email, password) => {
      const response = await api<LoginResponse>("/auth/login", { method: "POST", body: { email, password }, auth: false });
      if ("verification" in response) return response.verification;
      signIn(response);
      return null;
    },
    register: async (name, email, password) =>
      (
        await api<{ verification: Verification }>("/auth/register", {
          method: "POST",
          body: { name, email, password },
          auth: false,
        })
      ).verification,
    verifyCode: async (verificationId, code) =>
      signIn(await api<AuthResponse>("/auth/register/verify", { method: "POST", body: { verificationId, code }, auth: false })),
    resendCode: async (verificationId) =>
      (
        await api<{ verification: Verification }>("/auth/register/resend", {
          method: "POST",
          body: { verificationId },
          auth: false,
        })
      ).verification,
    loginWithGoogle: async (credential) =>
      signIn(await api<AuthResponse>("/auth/google", { method: "POST", body: { credential }, auth: false })),
    logout: () => {
      setToken(null);
      // A full page load on purpose, so no tour from this account stays in memory.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.assign("/login");
    },
  };
});

let session: Promise<void> | null = null;

/** Asks the server who the saved token belongs to, once per page load. */
function checkSession(): Promise<void> {
  session ??= (async () => {
    if (!getToken()) return;
    try {
      const user = await api<User>("/auth/me", { redirectOn401: false });
      useAuthStore.setState({ user });
    } catch {
      // Expired token, blocked account or server down: carry on logged out.
    }
  })();
  return session;
}

/**
 * The logged-in user, or null. The first call suspends until the saved token
 * has been checked, so use it inside <BrowserOnly> (a Suspense boundary).
 */
export function useCurrentUser(): User | null {
  use(checkSession());
  return useAuthStore((s) => s.user);
}
