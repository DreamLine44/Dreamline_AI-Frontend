import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import type { RecognitionMode } from "../lib/speech";

export type Accent = "indigo" | "teal" | "rose" | "graphite";
export type TextSize = "sm" | "md" | "lg";
export type Density = "comfortable" | "compact";
export type VoiceLanguage = "en-US" | "es-ES";

export interface Prefs {
  accent: Accent;
  textSize: TextSize;
  enterToSend: boolean;   // true: Enter sends. false: Ctrl/Cmd+Enter sends.
  showModel: boolean;     // show which model answered under each reply
  reduceMotion: boolean;
  sidebarCollapsed: boolean;
  density: Density;          // spacing between messages
  showSuggestions: boolean;  // starter prompts on a new chat
  voiceLanguage: VoiceLanguage;
  voiceURI: string;
  voiceRate: number;
  voicePitch: number;
  voiceVolume: number;
  autoSpeak: boolean;
  recognitionMode: RecognitionMode;
  autoSendVoice: boolean;
  localContinuousVoice: boolean;
  bargeIn: boolean;
}

const KEY = "dreamline.prefs";
export const DEFAULT_PREFS: Prefs = {
  accent: "indigo",
  textSize: "md",
  enterToSend: true,
  showModel: false,
  reduceMotion: false,
  sidebarCollapsed: false,
  density: "comfortable",
  showSuggestions: true,
  voiceLanguage: "en-US",
  voiceURI: "",
  voiceRate: 1,
  voicePitch: 1,
  voiceVolume: 1,
  autoSpeak: false,
  recognitionMode: "browser",
  autoSendVoice: false,
  localContinuousVoice: false,
  bargeIn: false
};

interface Value { prefs: Prefs; set: (patch: Partial<Prefs>) => void; reset: () => void }
const Ctx = createContext<Value | null>(null);

function read(): Prefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const saved = JSON.parse(raw) as Partial<Prefs>;
      return {
        ...DEFAULT_PREFS,
        ...saved,
        voiceLanguage: saved.voiceLanguage === "es-ES" ? "es-ES" : "en-US",
        voiceURI: typeof saved.voiceURI === "string" ? saved.voiceURI.slice(0, 256) : "",
        voiceRate: typeof saved.voiceRate === "number" && Number.isFinite(saved.voiceRate) ? Math.min(1.5, Math.max(0.75, saved.voiceRate)) : 1,
        voicePitch: typeof saved.voicePitch === "number" && Number.isFinite(saved.voicePitch) ? Math.min(2, Math.max(0.5, saved.voicePitch)) : 1,
        voiceVolume: typeof saved.voiceVolume === "number" && Number.isFinite(saved.voiceVolume) ? Math.min(1, Math.max(0, saved.voiceVolume)) : 1,
        autoSpeak: saved.autoSpeak === true,
        recognitionMode: saved.recognitionMode === "local" ? "local" : "browser",
        autoSendVoice: saved.autoSendVoice === true,
        localContinuousVoice: saved.localContinuousVoice === true,
        bargeIn: saved.bargeIn === true
      };
    }
  } catch { /* storage blocked or corrupted: fall back to defaults */ }
  return DEFAULT_PREFS;
}

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [prefs, setPrefs] = useState<Prefs>(read);

  useEffect(() => {
    const root = document.documentElement;
    root.dataset.accent = prefs.accent;
    root.dataset.size = prefs.textSize;
    root.dataset.motion = prefs.reduceMotion ? "reduce" : "full";
    root.dataset.density = prefs.density;
    try { localStorage.setItem(KEY, JSON.stringify(prefs)); } catch { /* storage blocked */ }
  }, [prefs]);

  const set = useCallback((patch: Partial<Prefs>) => setPrefs((p) => ({ ...p, ...patch })), []);
  const reset = useCallback(() => setPrefs(DEFAULT_PREFS), []);
  const value = useMemo(() => ({ prefs, set, reset }), [prefs, set, reset]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function usePrefs() {
  const value = useContext(Ctx);
  if (!value) throw new Error("usePrefs must be used inside PreferencesProvider");
  return value;
}
