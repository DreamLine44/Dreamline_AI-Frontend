import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

export type ThemeChoice = "system" | "light" | "dark";
const KEY = "dreamline.theme";
interface ThemeValue { theme: ThemeChoice; setTheme: (t: ThemeChoice) => void }
const Ctx = createContext<ThemeValue | null>(null);

function readStored(): ThemeChoice {
  try { const v = localStorage.getItem(KEY); if (v === "light" || v === "dark" || v === "system") return v; } catch { /* blocked */ }
  return "system";
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<ThemeChoice>(readStored);
  useEffect(() => {
    const root = document.documentElement;
    if (theme === "system") root.removeAttribute("data-theme"); else root.setAttribute("data-theme", theme);
  }, [theme]);
  const value = useMemo<ThemeValue>(() => ({
    theme,
    setTheme: (t) => { setThemeState(t); try { localStorage.setItem(KEY, t); } catch { /* blocked */ } }
  }), [theme]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useTheme() {
  const value = useContext(Ctx);
  if (!value) throw new Error("useTheme must be used inside ThemeProvider");
  return value;
}
