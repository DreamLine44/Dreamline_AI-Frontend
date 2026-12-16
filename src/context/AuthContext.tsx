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
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
  deleteAccount: (password: string) => Promise<boolean>;
}
const Ctx = createContext<AuthValue | null>(null);

function clearAccountBrowserData(userId: string) {
  const accountKeys = new Set([
    `dreamline.research.${userId}`,
    `dreamline.research.always.${userId}`,
    `dreamline.location.alwaysShare.${userId}`,
    `dreamline.location.autoResearchSurroundings.${userId}`,
    `dreamline.motion.shareTelemetry.${userId}`,
    `dreamline.autoResearch.${userId}`,
    `dreamline.archiveUndo.${userId}`,
    `dreamline.life.conversation.${userId}`
  ]);
  const accountPrefixes = [`dreamline.draft.${userId}.`];

  try {
    for (let index = localStorage.length - 1; index >= 0; index -= 1) {
      const key = localStorage.key(index);
      if (key && (accountKeys.has(key) || accountPrefixes.some((prefix) => key.startsWith(prefix)))) {
        localStorage.removeItem(key);
      }
    }
    return true;
  } catch {
    return false;
  }
}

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
    signUp: async (displayName, email, password) => accept(await api<AuthResult>("/auth/register", { method: "POST", body: { displayName, email, password } })),
    changePassword: async (currentPassword, newPassword) => {
      await api<{ revokedSessions: boolean }>("/auth/password", { method: "POST", body: { currentPassword, newPassword } });
      signOut();
    },
    deleteAccount: async (password) => {
      await api<{ deleted: boolean }>("/auth/account", { method: "DELETE", body: { password } });
      const browserDataCleared = user ? clearAccountBrowserData(user.id) : false;
      signOut();
      return browserDataCleared;
    }
  }), [user, booting, signOut, accept]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useAuth() {
  const value = useContext(Ctx);
  if (!value) throw new Error("useAuth must be used inside AuthProvider");
  return value;
}
