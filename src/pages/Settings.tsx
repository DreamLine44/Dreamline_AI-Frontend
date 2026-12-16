import { useEffect, useState, type ReactNode } from "react";
import { Archive, Check, Database, Info, KeyRound, LogOut, MessageSquare, Monitor, Moon, Palette, RotateCcw, Sun, Trash2, User, Volume2 } from "lucide-react";
import { API_BASE, api } from "../lib/api";
import { STATUS_LABEL, useServiceStatus } from "../lib/useServiceStatus";
import { useAuth } from "../context/AuthContext";
import { useChats } from "../context/ChatsContext";
import { usePrefs, type Accent, type Density, type TextSize } from "../context/PreferencesContext";
import { useTheme, type ThemeChoice } from "../context/ThemeContext";
import { useToast } from "../context/ToastContext";
import { ConfirmDialog, PageHead, Spinner, Switch } from "../components/ui";
import { checkOnDeviceSpeech, installOnDeviceSpeech, type OnDeviceSpeechAvailability } from "../lib/speech";

const THEMES: { id: ThemeChoice; label: string; icon: typeof Sun }[] = [
  { id: "system", label: "System", icon: Monitor }, { id: "light", label: "Light", icon: Sun }, { id: "dark", label: "Dark", icon: Moon }
];
const ACCENTS: { id: Accent; label: string; color: string }[] = [
  { id: "indigo", label: "Indigo", color: "#4b3fd6" }, { id: "teal", label: "Teal", color: "#0f766e" },
  { id: "rose", label: "Rose", color: "#be3a63" }, { id: "graphite", label: "Graphite", color: "#3a3f52" }
];
const TABS = [
  { id: "account", label: "Account", icon: User },
  { id: "appearance", label: "Appearance", icon: Palette },
  { id: "chat", label: "Chat", icon: MessageSquare },
  { id: "data", label: "Data", icon: Database },
  { id: "about", label: "About", icon: Info }
] as const;
type Tab = (typeof TABS)[number]["id"];
const SIZES: { id: TextSize; label: string }[] = [{ id: "sm", label: "Small" }, { id: "md", label: "Medium" }, { id: "lg", label: "Large" }];

const DENSITIES: { id: Density; label: string }[] = [{ id: "comfortable", label: "Comfortable" }, { id: "compact", label: "Compact" }];

function Row({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <div className="setting-row">
      <div className="setting-text"><strong>{title}</strong>{hint && <small className="muted">{hint}</small>}</div>
      <div className="setting-control">{children}</div>
    </div>
  );
}

export default function Settings() {
  const { user, signOut, changePassword, deleteAccount } = useAuth();
  const { theme, setTheme } = useTheme();
  const { prefs, set, reset } = usePrefs();
  const chats = useChats();
  const toast = useToast();
  const { status, recheck } = useServiceStatus();
  const [tab, setTab] = useState<Tab>("account");
  const [confirmAll, setConfirmAll] = useState(false);
  const [confirmArchiveAll, setConfirmArchiveAll] = useState(false);
  const [busy, setBusy] = useState(false);
  const [availableVoices, setAvailableVoices] = useState<SpeechSynthesisVoice[]>([]);
  const [localSpeechAvailability, setLocalSpeechAvailability] = useState<OnDeviceSpeechAvailability>("unsupported");
  const [localSpeechMessage, setLocalSpeechMessage] = useState<string | null>(null);
  const [checkingLocalSpeech, setCheckingLocalSpeech] = useState(true);
  const [installingLocalSpeech, setInstallingLocalSpeech] = useState(false);
  const [liveVoiceEnabled, setLiveVoiceEnabled] = useState<boolean | null>(null);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [securityBusy, setSecurityBusy] = useState(false);
  const [confirmAccountDelete, setConfirmAccountDelete] = useState(false);
  const [accountPassword, setAccountPassword] = useState("");

  useEffect(() => {
    if (!("speechSynthesis" in window)) return;
    const synthesis = window.speechSynthesis;
    const updateVoices = () => setAvailableVoices(synthesis.getVoices());
    updateVoices();
    synthesis.addEventListener("voiceschanged", updateVoices);
    return () => synthesis.removeEventListener("voiceschanged", updateVoices);
  }, []);

  useEffect(() => {
    let active = true;
    setCheckingLocalSpeech(true);
    void checkOnDeviceSpeech(prefs.voiceLanguage).then((result) => {
      if (!active) return;
      setLocalSpeechAvailability(result.availability);
      setLocalSpeechMessage(result.message ?? null);
    }).finally(() => {
      if (active) setCheckingLocalSpeech(false);
    });
    return () => { active = false; };
  }, [prefs.voiceLanguage]);

  useEffect(() => {
    let active = true;
    void api<{ enabled: boolean }>("/voice/status")
      .then((result) => { if (active) setLiveVoiceEnabled(result.enabled === true); })
      .catch(() => { if (active) setLiveVoiceEnabled(false); });
    return () => { active = false; };
  }, []);

  async function installLocalSpeechPack() {
    setInstallingLocalSpeech(true);
    setLocalSpeechMessage(null);
    setLocalSpeechAvailability("downloading");
    try {
      const installed = await installOnDeviceSpeech(prefs.voiceLanguage);
      const result = await checkOnDeviceSpeech(prefs.voiceLanguage);
      setLocalSpeechAvailability(result.availability);
      setLocalSpeechMessage(installed ? result.message ?? null : "The browser did not install this language pack.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not install the on-device language pack.";
      setLocalSpeechAvailability("error");
      setLocalSpeechMessage(message);
      toast.error(message);
    } finally {
      setInstallingLocalSpeech(false);
    }
  }

  function testVoice() {
    if (!("speechSynthesis" in window)) {
      toast.error("Speech playback is not supported in this browser.");
      return;
    }
    const utterance = new SpeechSynthesisUtterance(prefs.voiceLanguage === "es-ES" ? "Hola, soy DreamLine." : "Hello, this is DreamLine.");
    const voice = availableVoices.find((item) => item.voiceURI === prefs.voiceURI)
      ?? availableVoices.find((item) => item.lang.toLowerCase().startsWith(prefs.voiceLanguage.slice(0, 2).toLowerCase()));
    if (voice) utterance.voice = voice;
    utterance.lang = voice?.lang ?? prefs.voiceLanguage;
    utterance.rate = prefs.voiceRate;
    utterance.pitch = prefs.voicePitch;
    utterance.volume = prefs.voiceVolume;
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utterance);
  }

  async function deleteAll() {
    setConfirmAll(false); setBusy(true);
    try {
      const { deleted, failed } = await chats.deleteAll();
      if (failed) toast.error(`Deleted ${deleted} conversations, but ${failed} could not be removed. Try again.`);
      else toast.success(deleted ? `Deleted ${deleted} conversation${deleted === 1 ? "" : "s"}.` : "You have no conversations to delete.");
    } catch { toast.error("Could not delete your conversations. Check your connection and try again."); }
    finally { setBusy(false); }
  }

  async function updatePassword() {
    if (newPassword.length < 10) {
      toast.error("New password must be at least 10 characters.");
      return;
    }
    if (newPassword !== confirmPassword) {
      toast.error("The new password fields do not match.");
      return;
    }
    setSecurityBusy(true);
    try {
      await changePassword(currentPassword, newPassword);
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      toast.success("Password changed. Sign in again.");
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not change your password.");
    } finally {
      setSecurityBusy(false);
    }
  }

  async function removeAccount(password: string) {
    setConfirmAccountDelete(false);
    setSecurityBusy(true);
    try {
      const browserDataCleared = await deleteAccount(password);
      if (browserDataCleared) {
        toast.success("Your account, server-side data and saved browser data were deleted.");
      } else {
        toast.error("Your account was deleted, but this browser did not allow saved account data to be cleared. Remove DreamLine site data in your browser settings.");
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not delete your account.");
    } finally {
      setSecurityBusy(false);
    }
  }

  async function archiveAll() {
    setConfirmArchiveAll(false); setBusy(true);
    try {
      const { archived, failed } = await chats.archiveAll();
      if (failed) toast.error(`Archived ${archived} conversations; ${failed} could not be archived.`);
      else toast.success(archived ? `Archived ${archived} conversation${archived === 1 ? "" : "s"}. You can undo this below.` : "You have no conversations to archive.");
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not archive conversations."); }
    finally { setBusy(false); }
  }

  async function undoArchiveAll() {
    setBusy(true);
    try {
      const { restored, failed } = await chats.undoArchiveAll();
      if (failed) toast.error(`Restored ${restored} conversations; ${failed} could not be restored.`);
      else toast.success(`Restored ${restored} conversation${restored === 1 ? "" : "s"}.`);
    } catch (error) { toast.error(error instanceof Error ? error.message : "Could not restore conversations."); }
    finally { setBusy(false); }
  }

  function clearBrowserData() {
    try {
      Object.keys(localStorage)
        .filter((key) =>
          key.startsWith("dreamline.research.") ||
          key.startsWith("dreamline.draft.") ||
          key.startsWith("dreamline.location.") ||
          key.startsWith("dreamline.motion.") ||
          key.startsWith("dreamline.autoResearch.")
        )
        .forEach((key) => localStorage.removeItem(key));
    } catch {
      toast.error("Browser storage is unavailable; saved drafts and research data could not be cleared.");
      return;
    }
    chats.clearArchiveUndo();
    toast.success("Saved research task list and chat drafts cleared from this browser.");
  }

  return (
    <div className="page settings-page">
      <PageHead title="Settings" subtitle="Changes apply instantly and are saved in this browser." />
      <div className="settings">
        <nav className="settings-nav" aria-label="Settings sections">
          {TABS.map(({ id, label, icon: Icon }) => (
            <button key={id} className={tab === id ? "on" : ""} aria-current={tab === id ? "page" : undefined} onClick={() => setTab(id)}><Icon size={17} aria-hidden /> {label}</button>
          ))}
        </nav>

        <div className="settings-body">
          {tab === "account" && (
            <section className="panel">
              <h2>Account</h2>
              <div className="account-card">
                <span className="avatar lg" aria-hidden>{user?.displayName.slice(0, 1).toUpperCase()}</span>
                <div><strong>{user?.displayName}</strong><div className="muted">{user?.email}</div></div>
              </div>
              <dl className="kv">
                <div><dt>Member since</dt><dd>{user && new Date(user.createdAt).toLocaleDateString(undefined, { dateStyle: "long" })}</dd></div>
              </dl>
              <p className="small muted">For security, sessions last 15 minutes. If one expires you’ll be asked to sign in again.</p>
              <div><button className="btn" onClick={signOut}><LogOut size={18} /> Sign out</button></div>
              <Row title="Change password" hint="Changing your password immediately revokes existing sessions.">
                <div className="row wrap">
                  <input className="input" type="password" placeholder="Current password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} autoComplete="current-password" />
                  <input className="input" type="password" placeholder="New password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} autoComplete="new-password" />
                  <input className="input" type="password" placeholder="Confirm new password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} autoComplete="new-password" />
                  <button className="btn" onClick={() => void updatePassword()} disabled={securityBusy}>
                    {securityBusy ? <Spinner /> : <><KeyRound size={16} /> Change</>}
                  </button>
                </div>
              </Row>
              <Row title="Delete account" hint="Permanently deletes this account and all server-side conversations, memories, research tasks and usage records.">
                <button className="btn danger-outline" onClick={() => setConfirmAccountDelete(true)} disabled={securityBusy}>
                  <Trash2 size={16} /> Delete account
                </button>
              </Row>
            </section>
          )}

          {tab === "appearance" && (
            <section className="panel">
              <h2>Appearance</h2>
              <Row title="Theme">
                <div className="segmented" role="radiogroup" aria-label="Theme">
                  {THEMES.map(({ id, label, icon: Icon }) => (
                    <button key={id} role="radio" aria-checked={theme === id} className={theme === id ? "on" : ""} onClick={() => setTheme(id)}><Icon size={16} /> {label}</button>
                  ))}
                </div>
              </Row>
              <Row title="Accent colour">
                <div className="swatches" role="radiogroup" aria-label="Accent colour">
                  {ACCENTS.map((a) => (
                    <button key={a.id} role="radio" aria-checked={prefs.accent === a.id} aria-label={a.label} title={a.label} className="swatch" style={{ background: a.color }} onClick={() => set({ accent: a.id })}>
                      {prefs.accent === a.id && <Check size={15} />}
                    </button>
                  ))}
                </div>
              </Row>
              <Row title="Text size">
                <div className="segmented" role="radiogroup" aria-label="Text size">
                  {SIZES.map(({ id, label }) => <button key={id} role="radio" aria-checked={prefs.textSize === id} className={prefs.textSize === id ? "on" : ""} onClick={() => set({ textSize: id })}>{label}</button>)}
                </div>
              </Row>
              <Row title="Message spacing" hint="Compact fits more of a conversation on screen.">
                <div className="segmented" role="radiogroup" aria-label="Message spacing">
                  {DENSITIES.map(({ id, label }) => <button key={id} role="radio" aria-checked={prefs.density === id} className={prefs.density === id ? "on" : ""} onClick={() => set({ density: id })}>{label}</button>)}
                </div>
              </Row>
              <Row title="Reduce motion" hint="Turn off animations and transitions.">
                <Switch label="Reduce motion" checked={prefs.reduceMotion} onChange={(v) => set({ reduceMotion: v })} />
              </Row>
              <Row title="Hide sidebar" hint="Keep the sidebar hidden on desktop.">
                <Switch label="Hide sidebar" checked={prefs.sidebarCollapsed} onChange={(v) => set({ sidebarCollapsed: v })} />
              </Row>
            </section>
          )}

          {tab === "chat" && (
            <section className="panel">
              <h2>Chat</h2>
              <Row title="Press Enter to send" hint={prefs.enterToSend ? "Shift+Enter adds a new line." : "Ctrl or Cmd+Enter sends; Enter adds a new line."}>
                <Switch label="Press Enter to send" checked={prefs.enterToSend} onChange={(v) => set({ enterToSend: v })} />
              </Row>
              <Row title="Starter suggestions" hint="Show example prompts at the start of a new chat.">
                <Switch label="Starter suggestions" checked={prefs.showSuggestions} onChange={(v) => set({ showSuggestions: v })} />
              </Row>
              <Row title="Show model name" hint="Display which AI model wrote each reply.">
                <Switch label="Show model name" checked={prefs.showModel} onChange={(v) => set({ showModel: v })} />
              </Row>
              <h3>Voice</h3>
              <Row title="Recognition and reply language" hint="English and Spanish are supported; the assistant replies in the selected language.">
                <select className="select sm" aria-label="Speech language" value={prefs.voiceLanguage}
                  onChange={(event) => set({ voiceLanguage: event.target.value === "es-ES" ? "es-ES" : "en-US", voiceURI: "" })}>
                  <option value="en-US">English</option>
                  <option value="es-ES">Spanish</option>
                </select>
              </Row>
              <Row title="Speech recognition processing" hint={prefs.recognitionMode === "local" ? "Requires a supported browser and an installed on-device language pack; no remote fallback is used." : "Browser speech services may send audio to the browser vendor for recognition."}>
                <select className="select sm" aria-label="Speech recognition processing" value={prefs.recognitionMode}
                  onChange={(event) => {
                    const recognitionMode = event.target.value === "local" ? "local" : "browser";
                    set({ recognitionMode });
                  }}>
                  <option value="browser">Browser service</option>
                  <option value="local">On-device only</option>
                </select>
              </Row>
              <Row title="On-device language pack" hint={
                checkingLocalSpeech ? "Checking browser support…" :
                  localSpeechAvailability === "available" ? "Installed and ready; recognized audio stays on this device." :
                    localSpeechAvailability === "downloadable" ? "A free browser language pack can be installed for on-device recognition." :
                      localSpeechAvailability === "downloading" ? "The browser is preparing the local language pack." :
                        localSpeechMessage ?? "This browser does not currently report an available on-device speech pack."
              }>
                {localSpeechAvailability === "downloadable" ? (
                  <button className="btn sm" onClick={() => void installLocalSpeechPack()} disabled={installingLocalSpeech}>
                    {installingLocalSpeech ? <Spinner /> : "Install"}
                  </button>
                ) : localSpeechAvailability === "available" ? <span className="small">Ready</span> : <span className="small muted">{localSpeechAvailability}</span>}
              </Row>
              <Row title="Send dictated speech automatically" hint="Off by default. When enabled, a completed transcript is sent through this authenticated conversation without a review step.">
                <Switch label="Send dictated speech automatically" checked={prefs.autoSendVoice}
                  onChange={(value) => set({ autoSendVoice: value })} />
              </Row>
              <Row title="Real-time voice chat" hint={liveVoiceEnabled === true
                ? "Streams microphone audio over an authenticated WebSocket. DreamLine handles delegated answers and saves them in the current conversation."
                : "Unavailable until OPENAI_LIVE_API_KEY is set in the backend environment. Live audio is sent to OpenAI and may incur usage charges."}>
                <span className="small">{liveVoiceEnabled === null ? "Checking…" : liveVoiceEnabled ? "Ready" : "Not configured"}</span>
              </Row>
              <Row title="Interrupt speech when I speak" hint="Uses a local Web Audio volume detector only while a reply is being spoken; echo cancellation/noise suppression depend on your browser and microphone.">
                <Switch label="Interrupt speech when I speak" checked={prefs.bargeIn} onChange={(value) => set({ bargeIn: value })} />
              </Row>
              <Row title="Playback voice" hint={availableVoices.length ? "Choose an installed browser or operating-system voice. Gender and accent labels are not standardized." : "No browser voices are currently available; the browser default will be used."}>
                <select className="select sm" aria-label="Playback voice" value={prefs.voiceURI}
                  onChange={(event) => set({ voiceURI: event.target.value })}>
                  <option value="">Automatic ({prefs.voiceLanguage})</option>
                  {availableVoices.filter((voice) => voice.lang.toLowerCase().startsWith(prefs.voiceLanguage.slice(0, 2).toLowerCase()))
                    .map((voice) => <option key={voice.voiceURI} value={voice.voiceURI}>{voice.name} ({voice.lang})</option>)}
                </select>
              </Row>
              <Row title="Speaking speed" hint={`${prefs.voiceRate.toFixed(2)}×`}>
                <input aria-label="Speaking speed" type="range" min="0.75" max="1.5" step="0.05" value={prefs.voiceRate}
                  onChange={(event) => set({ voiceRate: Number(event.target.value) })} />
              </Row>
              <Row title="Voice pitch" hint={`${prefs.voicePitch.toFixed(2)}×`}>
                <input aria-label="Voice pitch" type="range" min="0.5" max="2" step="0.05" value={prefs.voicePitch}
                  onChange={(event) => set({ voicePitch: Number(event.target.value) })} />
              </Row>
              <Row title="Playback volume" hint={`${Math.round(prefs.voiceVolume * 100)}%`}>
                <input aria-label="Playback volume" type="range" min="0" max="1" step="0.05" value={prefs.voiceVolume}
                  onChange={(event) => set({ voiceVolume: Number(event.target.value) })} />
              </Row>
              <Row title="Read text replies aloud automatically" hint="Uses your device's built-in browser speech synthesis. Real-time voice chat has its own streamed audio.">
                <Switch label="Read replies aloud automatically" checked={prefs.autoSpeak}
                  onChange={(value) => set({ autoSpeak: value })} />
              </Row>
              <Row title="Test speech playback">
                <button className="btn" onClick={testVoice}><Volume2 size={16} /> Test voice</button>
              </Row>
              <Row title="Wake phrase activation" hint="“Hey DreamLine” is unavailable: this web app has no bundled local wake-word model. Microphone capture stays off until you start it.">
                <button className="btn" disabled title="No local wake-word engine is installed">Unavailable</button>
              </Row>
              <p className="small muted">On-device recognition is used only when the browser exposes `processLocally` and reports the selected language pack as ready; selecting it never falls back to a remote service. Installing a pack downloads browser-provided model data. Native iOS/Android speech frameworks are not part of this web app.</p>
            </section>
          )}

          {tab === "data" && (
            <section className="panel">
              <h2>Data</h2>
              <Row title="Reset preferences" hint="Restores theme, text size, spacing and chat settings to their defaults.">
                <button className="btn" onClick={() => { reset(); setTheme("system"); toast.success("Preferences reset."); }}>Reset</button>
              </Row>
              <Row title="Clear browser-only data" hint="Clears the cached research task list and saved chat drafts. Research tasks remain on the server.">
                <button className="btn" onClick={clearBrowserData}>Clear</button>
              </Row>
              <Row title="Archive all conversations" hint="Moves chats to Archived. You can restore them or undo this action.">
                <div className="row wrap">
                  <button className="btn" onClick={() => setConfirmArchiveAll(true)} disabled={busy}>{busy ? <Spinner /> : <><Archive size={16} /> Archive all</>}</button>
                  <button className="btn" onClick={() => void undoArchiveAll()} disabled={busy || chats.bulkArchivedCount === 0}>{busy ? <Spinner /> : <><RotateCcw size={16} /> Undo archive ({chats.bulkArchivedCount})</>}</button>
                </div>
              </Row>
              <Row title="Delete all conversations" hint="Permanently removes every chat and message in your account.">
                <button className="btn danger-outline" onClick={() => setConfirmAll(true)} disabled={busy}>{busy ? <Spinner /> : <><Trash2 size={16} /> Delete all</>}</button>
              </Row>
            </section>
          )}

          {tab === "about" && (
            <section className="panel">
              <h2>About</h2>
              <p><span className={`dot ${status === "ready" ? "ready" : status === "checking" ? "checking" : status === "not_ready" ? "not_ready" : "offline"}`} aria-hidden /> {STATUS_LABEL[status]}{" "}
                <button className="link" onClick={() => void recheck()}>Check again</button></p>
              <dl className="kv">
                <div><dt>API address</dt><dd>{API_BASE}</dd></div>
                <div><dt>App</dt><dd>DreamLine AI web</dd></div>
              </dl>
              <p className="small muted">Shortcuts: Ctrl/Cmd+K searches chats. Enter sends (or Ctrl/Cmd+Enter, if you changed it). Shift+Enter adds a new line. Paste or drop files into the chat to attach them.</p>
            </section>
          )}
        </div>
      </div>

      {confirmAll && (
        <ConfirmDialog title="Delete all conversations?" confirmLabel="Delete everything" danger onConfirm={() => void deleteAll()} onCancel={() => setConfirmAll(false)}>
          <p>Every conversation and message in your account will be removed permanently. This can’t be undone.</p>
        </ConfirmDialog>
      )}
      {confirmArchiveAll && (
        <ConfirmDialog title="Archive all conversations?" confirmLabel="Archive all" onConfirm={() => void archiveAll()} onCancel={() => setConfirmArchiveAll(false)}>
          <p>Every conversation will move to Archived, where you can restore it later. The operation can also be undone now.</p>
        </ConfirmDialog>
      )}
      {confirmAccountDelete && (
        <ConfirmDialog title="Delete this account permanently?" confirmLabel="Delete account" danger onConfirm={() => void removeAccount(accountPassword)} onCancel={() => { setConfirmAccountDelete(false); setAccountPassword(""); }}>
          <p>Enter your password to permanently delete this account and all server-side account data.</p>
          <label className="field">
            Password
            <input className="input" type="password" value={accountPassword} onChange={(event) => setAccountPassword(event.target.value)} autoComplete="current-password" />
          </label>
        </ConfirmDialog>
      )}
    </div>
  );
}
