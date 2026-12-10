import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api, setUnauthorizedHandler, tokenStore } from "../lib/api";
import type { AuthResult, User } from "../lib/types";
import { useToast } from "./ToastContext";

interface AuthValue {
  user: User | null;
  booting: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (displayName: string, email: string, password: string) => Promise<void>;
  signOut: () => void;
}
const Ctx = createContext<AuthValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const toast = useToast();
  const [user, setUser] = useState<User | null>(null);
  const [booting, setBooting] = useState(() => Boolean(tokenStore.get()));

  const signOut = useCallback(() => { tokenStore.clear(); setUser(null); }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => { signOut(); toast.info("Your session expired. Sign in again."); });
    return () => setUnauthorizedHandler(null);
  }, [signOut, toast]);

  // Restore the session after a page reload.
  useEffect(() => {
    if (!tokenStore.get()) return;
    api<{ user: User }>("/auth/me")
      .then((data) => setUser(data.user))
      .catch(() => tokenStore.clear())
      .finally(() => setBooting(false));
  }, []);

  // After an explicit sign-in or sign-up the user always lands in a fresh chat, whatever page they were on.
  const accept = useCallback((result: AuthResult) => {
    tokenStore.set(result.accessToken);
    try { window.location.hash = "#/chat"; } catch { /* ignore */ }
    setUser(result.user);
  }, []);

  const value = useMemo<AuthValue>(() => ({
    user, booting, signOut,
    signIn: async (email, password) => accept(await api<AuthResult>("/auth/login", { method: "POST", body: { email, password } })),
    signUp: async (displayName, email, password) => accept(await api<AuthResult>("/auth/register", { method: "POST", body: { displayName, email, password } }))
  }), [user, booting, signOut, accept]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const value = useContext(Ctx);
  if (!value) throw new Error("useAuth must be used inside AuthProvider");
  return value;
}
