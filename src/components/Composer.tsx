import { useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type KeyboardEvent as ReactKeyboardEvent, type RefObject } from "react";
import { ArrowUp, AudioLines, Camera, FileText, FolderPlus, Globe, ImagePlus, Link2, MapPin, Mic, MicOff, Paperclip, Plus, ShieldCheck, Sparkles, Square, Volume2, VolumeX, X } from "lucide-react";
import { formatBytes } from "../lib/format";
import { usePrefs } from "../context/PreferencesContext";
import { createSpeechRecognition, type SpeechRecognitionLike, type VoiceAssistantStatus } from "../lib/speech";
import { monitorLocalSpeech } from "../lib/voiceActivity";
import { Menu, MenuItem, MenuLabel, MenuSep, MenuToggle } from "./ui";

export const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/webp", "image/gif"]);
export const IMAGE_EXT = new Set(["png", "jpg", "jpeg", "webp", "gif"]);
export const TEXT_EXT = new Set([
  "c", "cc", "cfg", "conf", "cpp", "cs", "css", "cxx", "go", "gradle", "h", "hpp", "htm", "html", "ini", "java", "js", "json", "jsonl", "jsx",
  "kt", "log", "lua", "md", "mjs", "php", "pl", "properties", "ps1", "py", "rb", "rs", "sass", "scala", "scss", "sh", "sql", "svelte", "swift",
  "toml", "ts", "tsx", "txt", "vue", "xml", "yaml", "yml"
]);
export const fileExt = (name: string) => name.slice(name.lastIndexOf(".") + 1).toLowerCase();
export const isImage = (f: File) => IMAGE_TYPES.has(f.type) || IMAGE_EXT.has(fileExt(f.name));
const ACCEPT_IMAGES = [...IMAGE_TYPES].join(",");
const ACCEPT_FILES = [...TEXT_EXT].map((e) => `.${e}`).join(",");

export type VoiceCompletionResult = "command" | "submitted" | "keep";

const VOICE_CALL_STATUS: Record<VoiceAssistantStatus, string> = {
  idle: "Ready when you are",
  listening: "Listening",
  transcribing: "Working on that",
  thinking: "DreamLine is thinking",
  using_tool: "Checking your request",
  speaking: "Speaking",
  interrupted: "Listening again",
  unavailable: "Voice needs attention"
};

function Thumb({ file }: { file: File }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => { const url = URL.createObjectURL(file); setSrc(url); return () => URL.revokeObjectURL(url); }, [file]);
  return src ? <img src={src} alt="" /> : null;
}

export interface ComposerProps {
  text: string; setText: (v: string) => void;
  files: File[]; onAddFiles: (list: FileList | File[] | null) => void; onRemoveFile: (f: File) => void;
  research: boolean; setResearch: (v: boolean) => void; canResearch: boolean;
  location: boolean; locating: boolean; toggleLocation: () => void;
  alwaysResearch: boolean; alwaysResearchReady: boolean; setAlwaysResearch: (v: boolean) => void;
  alwaysLocation: boolean; toggleAlwaysLocation: () => void;
  speechLanguage: string;
  recognitionMode: "browser" | "local";
  autoSendVoice: boolean;
  localContinuousVoice: boolean;
  bargeIn: boolean;
  speaking: boolean;
  voiceStatus: VoiceAssistantStatus;
  onVoiceStart?: () => void;
  onVoiceComplete?: (text: string, autoSend: boolean, voiceCall?: boolean) => VoiceCompletionResult | Promise<VoiceCompletionResult>;
  onVoiceState?: (state: VoiceAssistantStatus) => void;
  onVoiceCallState?: (active: boolean) => void;
  onToggleVoiceResponses?: () => void;
  sending: boolean; preparingSend: boolean; queuedCount: number; onSend: () => void; onStop: () => void;
  maxInputBytes: number;
  inputRef: RefObject<HTMLTextAreaElement>;
  onNewPlan: () => void; onAudit: () => void; onGenerateImage: () => void; onReadPage: () => void;
  onCaptureCamera: () => void;
  placeholder?: string;
}

export default function Composer(p: ComposerProps) {
  const { prefs } = usePrefs();
  const [menu, setMenu] = useState<HTMLElement | null>(null);
  const [listening, setListening] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [monitoringBargeIn, setMonitoringBargeIn] = useState(false);
  const [voiceConversationActive, setVoiceConversationActive] = useState(false);
  const [voiceMuted, setVoiceMuted] = useState(false);
  const [completionPending, setCompletionPending] = useState(false);
  const [voiceNotice, setVoiceNotice] = useState<{ text: string; error?: boolean } | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const finalTranscriptRef = useRef("");
  const voiceConversationActiveRef = useRef(false);
  const monitorAbortRef = useRef<AbortController | null>(null);
  const monitorCleanupRef = useRef<(() => void) | null>(null);
  const endVoiceButtonRef = useRef<HTMLButtonElement>(null);
  const voiceCloseRef = useRef<() => void>(() => {});
  const recognitionFailedRef = useRef(false);
  const recognitionNoSpeechRef = useRef(false);
  const voiceCallStateRef = useRef(p.onVoiceCallState);
  voiceCallStateRef.current = p.onVoiceCallState;
  const imageRef = useRef<HTMLInputElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useLayoutEffect(() => {
    const el = p.inputRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`;
  }, [p.text, p.inputRef]);

  useEffect(() => {
    if (!p.sending || !recognitionRef.current) return;
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    setListening(false);
    setStopping(false);
    p.onVoiceState?.("idle");
    recognition.abort();
  }, [p.sending]);

  useEffect(() => () => {
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    recognition?.abort();
    monitorAbortRef.current?.abort();
    monitorCleanupRef.current?.();
    voiceCallStateRef.current?.(false);
  }, []);

  useEffect(() => {
    if (
      !voiceConversationActive ||
      voiceMuted ||
      !prefs.localContinuousVoice ||
      !prefs.autoSendVoice ||
      !prefs.autoSpeak ||
      p.recognitionMode !== "local" ||
      p.sending ||
      p.speaking ||
      p.voiceStatus === "speaking" ||
      p.voiceStatus === "unavailable" ||
      listening ||
      completionPending
    ) return;
    const timer = window.setTimeout(() => startVoiceInput(), 250);
    return () => window.clearTimeout(timer);
  }, [voiceConversationActive, voiceMuted, completionPending, prefs.localContinuousVoice, prefs.autoSendVoice, prefs.autoSpeak, p.recognitionMode, p.sending, p.speaking, p.voiceStatus, listening]);

  useEffect(() => {
    if (!voiceConversationActive) return;
    const previous = document.activeElement as HTMLElement | null;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        voiceCloseRef.current();
      }
    };
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    endVoiceButtonRef.current?.focus();
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", onKeyDown);
      previous?.focus();
    };
  }, [voiceConversationActive]);

  useEffect(() => {
    voiceCallStateRef.current?.(voiceConversationActive);
  }, [voiceConversationActive]);

  useEffect(() => {
    if (!voiceConversationActive) return;
    if (prefs.localContinuousVoice && prefs.autoSendVoice && prefs.autoSpeak && p.recognitionMode === "local") return;
    voiceConversationActiveRef.current = false;
    setVoiceConversationActive(false);
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    recognition?.abort();
    setListening(false);
    monitorAbortRef.current?.abort();
    monitorCleanupRef.current?.();
    monitorCleanupRef.current = null;
    setMonitoringBargeIn(false);
    p.onVoiceState?.("idle");
    setVoiceNotice({ text: "Voice chat stopped because its settings changed." });
  }, [voiceConversationActive, prefs.localContinuousVoice, prefs.autoSendVoice, prefs.autoSpeak, p.recognitionMode]);

  useEffect(() => {
    if (!prefs.bargeIn || !p.speaking || p.sending || listening || (voiceConversationActive && voiceMuted)) return;
    const controller = new AbortController();
    monitorAbortRef.current = controller;
    setMonitoringBargeIn(true);
    void monitorLocalSpeech(() => {
      setMonitoringBargeIn(false);
      monitorCleanupRef.current = null;
      if (prefs.localContinuousVoice && prefs.autoSendVoice && prefs.autoSpeak && p.recognitionMode === "local") {
        voiceConversationActiveRef.current = true;
        setVoiceConversationActive(true);
      }
      startVoiceInput({ interrupted: true });
    }, controller.signal).then((cleanup) => {
      if (controller.signal.aborted) cleanup();
      else monitorCleanupRef.current = cleanup;
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      setMonitoringBargeIn(false);
      const message = error instanceof Error ? error.message : "Could not monitor the microphone for interruptions.";
      setVoiceNotice({ text: `${message} Use the stop-speaking control if needed.`, error: true });
    });
    return () => {
      controller.abort();
      monitorCleanupRef.current?.();
      monitorCleanupRef.current = null;
      if (monitorAbortRef.current === controller) monitorAbortRef.current = null;
      setMonitoringBargeIn(false);
    };
  }, [prefs.bargeIn, prefs.localContinuousVoice, prefs.autoSendVoice, prefs.autoSpeak, p.recognitionMode, p.speaking, p.sending, listening, voiceConversationActive, voiceMuted]);

  function onKeyDown(e: ReactKeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
    const send = prefs.enterToSend ? !e.shiftKey : e.ctrlKey || e.metaKey;
    if (send) {
      e.preventDefault();
      if (recognitionRef.current) {
        stopVoiceInput();
        return;
      }
      p.onSend();
    }
  }
  function onTextChange(value: string) {
    if (recognitionRef.current) {
      const recognition = recognitionRef.current;
      recognitionRef.current = null;
      voiceConversationActiveRef.current = false;
      setVoiceConversationActive(false);
      recognition.abort();
      setListening(false);
      setStopping(false);
      setVoiceNotice({ text: "Voice dictation stopped so you can edit the text." });
    } else {
      setVoiceNotice(null);
    }
    p.setText(value);
  }
  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const pasted = Array.from(e.clipboardData.files);
    if (pasted.length) { e.preventDefault(); p.onAddFiles(pasted); }
  }
  const pick = (ref: RefObject<HTMLInputElement>) => { setMenu(null); setTimeout(() => ref.current?.click(), 0); };
  const hasTools = p.research || p.location || p.alwaysResearch || p.alwaysLocation;
  const canSend = !!p.text.trim() || p.files.length > 0;
  const voiceChatReady = p.localContinuousVoice && p.autoSendVoice && prefs.autoSpeak && p.recognitionMode === "local";

  function stopVoiceSession(notice = "Voice chat ended. Microphone monitoring is off.") {
    voiceConversationActiveRef.current = false;
    setVoiceConversationActive(false);
    setVoiceMuted(false);
    monitorAbortRef.current?.abort();
    monitorCleanupRef.current?.();
    monitorCleanupRef.current = null;
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    recognition?.abort();
    setListening(false);
    setStopping(false);
    setMonitoringBargeIn(false);
    p.onVoiceStart?.();
    voiceCallStateRef.current?.(false);
    p.onVoiceState?.("idle");
    setVoiceNotice({ text: notice });
  }
  voiceCloseRef.current = stopVoiceSession;

  function startVoiceChat() {
    if (!voiceChatReady || p.sending || p.text.trim() || p.files.length > 0) return;
    finalTranscriptRef.current = "";
    setVoiceMuted(false);
    setVoiceNotice(null);
    voiceConversationActiveRef.current = true;
    setVoiceConversationActive(true);
    voiceCallStateRef.current?.(true);
    startVoiceInput();
  }

  function toggleVoiceMute() {
    const nextMuted = !voiceMuted;
    setVoiceMuted(nextMuted);
    if (nextMuted) {
      finalTranscriptRef.current = "";
      const recognition = recognitionRef.current;
      recognitionRef.current = null;
      recognition?.abort();
      setListening(false);
      setStopping(false);
      monitorAbortRef.current?.abort();
      monitorCleanupRef.current?.();
      monitorCleanupRef.current = null;
      setMonitoringBargeIn(false);
      if (!p.sending && !p.speaking) p.onVoiceState?.("idle");
      setVoiceNotice({ text: "Microphone muted. Tap unmute to continue." });
    } else {
      setVoiceNotice({ text: "Microphone on. Listening will resume when ready." });
    }
  }

  function stopVoiceInput() {
    const recognition = recognitionRef.current;
    if (!recognition || stopping) return;
    setStopping(true);
    setVoiceNotice({ text: "Dictation stopped. Review the text before sending." });
    try {
      recognition.stop();
    } catch {
      recognitionRef.current = null;
      setListening(false);
      setStopping(false);
      p.onVoiceState?.("unavailable");
      setVoiceNotice({ text: "Could not stop voice dictation. Try again.", error: true });
    }
  }

  function startVoiceInput({ interrupted = false }: { interrupted?: boolean } = {}) {
    if (recognitionRef.current || p.sending) return;
    let recognition: SpeechRecognitionLike;
    try {
      recognition = createSpeechRecognition(p.recognitionMode);
    } catch (error) {
      voiceConversationActiveRef.current = false;
      setVoiceConversationActive(false);
      voiceCallStateRef.current?.(false);
      const message = error instanceof Error ? error.message : "Speech recognition is unavailable.";
      setVoiceNotice({ text: message, error: true });
      p.onVoiceState?.("unavailable");
      return;
    }

    const startingText = p.text.trimEnd();
    if (interrupted) p.onVoiceState?.("interrupted");
    p.onVoiceStart?.();
    recognition.lang = p.speechLanguage;
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.onresult = (event) => {
      if (recognitionRef.current !== recognition) return;
      const finalTranscript: string[] = [];
      const interimTranscript: string[] = [];
      for (let index = 0; index < event.results.length; index++) {
        const result = event.results[index];
        const transcript = result[0]?.transcript?.trim();
        if (!transcript) continue;
        (result.isFinal ? finalTranscript : interimTranscript).push(transcript);
      }
      finalTranscriptRef.current = finalTranscript.join(" ");
      const transcript = [...finalTranscript, ...interimTranscript].join(" ");
      if (!transcript) return;
      const nextText = `${startingText}${startingText ? " " : ""}${transcript}`;
      if (new TextEncoder().encode(nextText).length > p.maxInputBytes) {
        recognitionRef.current = null;
        setListening(false);
        setStopping(false);
        p.onVoiceState?.("unavailable");
        setVoiceNotice({
          text: `Voice dictation reached the ${Math.floor(p.maxInputBytes / 1024)} KiB message limit. Shorten it or continue in another message.`,
          error: true
        });
        voiceConversationActiveRef.current = false;
        setVoiceConversationActive(false);
        voiceCallStateRef.current?.(false);
        recognition.abort();
        return;
      }
      p.setText(nextText);
    };
    recognition.onstart = () => {
      if (recognitionRef.current !== recognition) return;
      setListening(true);
      p.onVoiceState?.("listening");
    };
    recognition.onerror = (event) => {
      if (recognitionRef.current !== recognition) return;
      if (event.error === "aborted") return;
      if (event.error === "no-speech") {
        recognitionNoSpeechRef.current = true;
        setVoiceNotice({
          text: voiceConversationActiveRef.current
            ? "No speech detected. Still here when you’re ready."
            : "No speech was detected. Try again."
        });
        p.onVoiceState?.("idle");
        return;
      }
      recognitionFailedRef.current = true;
      const message = event.error === "not-allowed" || event.error === "service-not-allowed"
        ? "Microphone access was denied. Allow it in your browser settings and try again."
        : event.error === "no-speech"
          ? "No speech was detected. Try again."
          : event.error === "language-not-supported"
            ? "This language is unavailable in the selected speech-processing mode."
            : "Voice dictation failed. Check your microphone and try again.";
      setVoiceNotice({ text: message, error: true });
      p.onVoiceState?.(event.error === "no-speech" ? "idle" : "unavailable");
      voiceConversationActiveRef.current = false;
      setVoiceConversationActive(false);
      voiceCallStateRef.current?.(false);
    };
    recognition.onend = () => {
      if (recognitionRef.current === recognition) {
        recognitionRef.current = null;
        setListening(false);
        setStopping(false);
        const transcript = finalTranscriptRef.current.trim();
        finalTranscriptRef.current = "";
        if (recognitionNoSpeechRef.current) {
          recognitionNoSpeechRef.current = false;
          recognitionFailedRef.current = false;
          p.onVoiceState?.("idle");
          return;
        }
        if (!transcript && recognitionFailedRef.current) {
          recognitionFailedRef.current = false;
          p.onVoiceState?.("unavailable");
          return;
        }
        recognitionFailedRef.current = false;
        if (transcript) {
          setCompletionPending(true);
          p.onVoiceState?.("transcribing");
          void Promise.resolve(p.onVoiceComplete?.(transcript, prefs.autoSendVoice, voiceConversationActiveRef.current)).then((result) => {
            if (result === "command") {
              p.setText(startingText);
              setVoiceNotice({ text: "Voice command completed." });
              p.onVoiceState?.("idle");
            } else if (result === "submitted") {
              setVoiceNotice({ text: "Voice message sent through this conversation." });
            } else {
              if (voiceConversationActiveRef.current) {
                stopVoiceSession("Voice chat paused so you can review this message.");
                return;
              }
              setVoiceNotice({ text: "Dictation ended. Review the transcript before sending." });
              p.onVoiceState?.("idle");
            }
          }).catch((error: unknown) => {
            setVoiceNotice({ text: error instanceof Error ? error.message : "Could not finish the voice request.", error: true });
            p.onVoiceState?.("unavailable");
          }).finally(() => {
            setCompletionPending(false);
          });
        } else {
          if (voiceConversationActiveRef.current) {
            setVoiceNotice((current) => current?.error ? current : { text: "No speech detected. Still here when you’re ready." });
            p.onVoiceState?.("idle");
          } else {
            setVoiceNotice((current) => current?.error ? current : { text: "No final transcript was returned. Try again.", error: true });
            p.onVoiceState?.("idle");
          }
        }
      }
    };
    recognitionRef.current = recognition;
    recognitionFailedRef.current = false;
    recognitionNoSpeechRef.current = false;
    setListening(true);
    setStopping(false);
    finalTranscriptRef.current = "";
    setVoiceNotice({
      text: p.recognitionMode === "local"
        ? "Listening with on-device recognition. Audio is not sent to DreamLine or a speech provider."
        : "Listening with your browser's speech service, which may process audio remotely. Only the transcript is sent to DreamLine."
    });
    try {
      recognition.start();
    } catch {
      recognitionRef.current = null;
      setListening(false);
      setStopping(false);
      voiceConversationActiveRef.current = false;
      setVoiceConversationActive(false);
      voiceCallStateRef.current?.(false);
      p.onVoiceState?.("unavailable");
      setVoiceNotice({ text: "Could not start voice dictation. Check microphone permissions and try again.", error: true });
    }
  }

  function toggleVoiceInput() {
    if (recognitionRef.current) {
      stopVoiceInput();
      return;
    }
    startVoiceInput();
  }

  return (
    <div className="composer">
      {voiceConversationActive && (
        <div className="voice-call-backdrop" role="dialog" aria-modal="true" aria-label="DreamLine voice chat">
          <div className="voice-call-top">
            <div className="voice-call-brand"><span className="voice-call-brand-mark"><AudioLines size={17} /></span><span>DreamLine voice</span></div>
            <span className="voice-call-private"><ShieldCheck size={14} /> On-device speech</span>
          </div>
          <div className="voice-call-center">
            <div className={`voice-orb-shell ${p.voiceStatus} ${voiceMuted ? "muted" : ""}`} aria-hidden="true">
              <span className="voice-orb-halo" />
              <div className="voice-orb"><img src="/pwa-icon-192.png" alt="" /></div>
            </div>
            <h2 className="voice-call-status" aria-live="polite">
              {voiceMuted ? "Microphone muted" : VOICE_CALL_STATUS[p.voiceStatus]}
            </h2>
            <p className="voice-call-hint">
              {voiceMuted
                ? "Unmute when you’re ready to speak."
                : "Speak naturally. DreamLine will listen again after each reply."}
            </p>
            {voiceNotice?.error
              ? <p className="voice-call-error" role="alert">{voiceNotice.text}</p>
              : p.voiceStatus === "unavailable"
                ? <p className="voice-call-error" role="status">A voice feature is unavailable. End chat to return to the text conversation.</p>
                : null}
          </div>
          <div className="voice-call-controls">
            <button className={`voice-call-action ${voiceMuted ? "muted" : ""}`} onClick={toggleVoiceMute}
              aria-label={voiceMuted ? "Unmute microphone" : "Mute microphone"} aria-pressed={voiceMuted}>
              <span className="voice-call-control-icon">{voiceMuted ? <MicOff size={23} /> : <Mic size={23} />}</span>
              <span>{voiceMuted ? "Unmute" : "Mute"}</span>
            </button>
            <button ref={endVoiceButtonRef} className="voice-call-action end" onClick={() => stopVoiceSession()}
              aria-label="End voice chat">
              <span className="voice-call-control-icon"><X size={25} /></span>
              <span>End chat</span>
            </button>
          </div>
          <p className="voice-call-footnote">Only the recognized transcript is sent with your messages.</p>
        </div>
      )}
      {monitoringBargeIn && <p className="voice-session" role="status">Listening locally for an interruption; microphone audio is not uploaded.</p>}
      <div className={`composer-box ${p.sending ? "busy" : ""}`}>
        {(p.files.length > 0 || hasTools) && (
          <ul className="attach-list">
            {p.files.map((f) => (
              <li key={`${f.name}-${f.size}-${f.lastModified}`} className={`attach ${isImage(f) ? "img" : ""}`}>
                {isImage(f) ? <Thumb file={f} /> : <span className="attach-icon"><FileText size={18} /></span>}
                <span className="attach-meta"><span className="attach-name">{f.name}</span><small>{isImage(f) ? "Image" : fileExt(f.name).toUpperCase()} · {formatBytes(f.size)}</small></span>
                <button className="icon-btn sm" onClick={() => p.onRemoveFile(f)} aria-label={`Remove ${f.name}`}><X size={14} /></button>
              </li>
            ))}
            {p.research && <li className="tag"><Globe size={14} /> Web research<button className="icon-btn sm" onClick={() => p.setResearch(false)} aria-label="Turn off web research"><X size={13} /></button></li>}
            {p.location && <li className="tag"><MapPin size={14} /> Location<button className="icon-btn sm" onClick={p.toggleLocation} aria-label="Stop sharing location"><X size={13} /></button></li>}
            {p.alwaysResearch && <li className="tag"><Globe size={14} /> Web research always on<button className="icon-btn sm" onClick={() => p.setAlwaysResearch(false)} aria-label="Turn off persistent web research"><X size={13} /></button></li>}
            {p.alwaysLocation && <li className="tag"><MapPin size={14} /> Location always on<button className="icon-btn sm" onClick={p.toggleAlwaysLocation} aria-label="Turn off persistent location sharing"><X size={13} /></button></li>}
          </ul>
        )}

        <textarea ref={p.inputRef} className="composer-input" rows={1} value={p.text} onChange={(e) => onTextChange(e.target.value)} onKeyDown={onKeyDown} onPaste={onPaste}
          placeholder={p.placeholder ?? "Message DreamLine AI…"} aria-label="Message" />

        <div className="composer-bar">
          <input ref={imageRef} type="file" multiple hidden accept={ACCEPT_IMAGES} onChange={(e) => { p.onAddFiles(e.target.files); e.target.value = ""; }} />
          <input ref={fileRef} type="file" multiple hidden accept={ACCEPT_FILES} onChange={(e) => { p.onAddFiles(e.target.files); e.target.value = ""; }} />

          <button className={`plus-btn ${menu ? "open" : ""}`} onClick={(e) => setMenu(menu ? null : e.currentTarget)} aria-label="Add to message" aria-haspopup="menu" aria-expanded={!!menu} title="Add files, images, projects and tools">
            <Plus size={20} />
          </button>
          <button
            className={`icon-btn voice-btn ${listening ? "listening" : monitoringBargeIn ? "monitoring" : voiceConversationActive ? "voice-active" : ""}`}
            onClick={toggleVoiceInput}
            disabled={stopping || (p.sending && !voiceConversationActive)}
            aria-label={stopping ? "Stopping voice dictation" : listening ? "Stop voice dictation" : "Start voice dictation"}
            aria-pressed={listening || monitoringBargeIn}
            title={p.recognitionMode === "local"
              ? "Start private on-device dictation."
              : "Start dictation. Your browser may process microphone audio remotely."}
          >
            {listening ? <MicOff size={17} /> : <Mic size={17} />}
          </button>
          {voiceChatReady && (
            <button className="icon-btn voice-call-start" onClick={startVoiceChat}
              disabled={p.sending || !!p.text.trim() || p.files.length > 0}
              aria-label="Start voice chat"
              title={p.text.trim() || p.files.length > 0 ? "Send or clear the current draft before starting voice chat." : "Start a continuous voice conversation."}>
              <AudioLines size={19} />
            </button>
          )}
          {p.onToggleVoiceResponses && (
            <button className="icon-btn" onClick={p.onToggleVoiceResponses} aria-label={prefs.autoSpeak ? "Mute automatic voice replies" : "Enable automatic voice replies"}
              aria-pressed={prefs.autoSpeak} title={prefs.autoSpeak ? "Mute voice replies" : "Speak replies aloud"}>
              {prefs.autoSpeak ? <Volume2 size={17} /> : <VolumeX size={17} />}
            </button>
          )}
          <span className="grow" />
          {p.sending && <button className="icon-btn sm" onClick={p.onStop} aria-label="Stop current response" title="Stop current response"><Square size={15} fill="currentColor" /></button>}
          <button className="send" onClick={p.onSend} disabled={!canSend || listening || stopping || p.preparingSend}
            aria-label={listening || stopping ? "Stop dictation before sending" : p.sending ? "Queue message" : "Send message"}>
            <ArrowUp size={18} />
          </button>
        </div>
      </div>
      {voiceNotice && <p className={`voice-notice ${voiceNotice.error ? "error" : ""}`} role={voiceNotice.error ? "alert" : "status"}>{voiceNotice.text}</p>}
      <p className="composer-note" aria-live="polite">
        {p.preparingSend
          ? "Getting your fresh location before sending…"
          : p.sending
          ? `${p.queuedCount ? `${p.queuedCount} message${p.queuedCount === 1 ? "" : "s"} queued. ` : ""}Your next message will be sent after the current reply.`
          : `${prefs.enterToSend ? "Enter to send, Shift+Enter for a new line." : "Ctrl+Enter to send, Enter for a new line."} AI can make mistakes; check important facts.`}
      </p>

      {menu && (
        <Menu anchor={menu} onClose={() => setMenu(null)} side="top">
          <MenuLabel>Add to this message</MenuLabel>
          <MenuItem icon={<ImagePlus size={17} />} hint="PNG, JPEG, WEBP or GIF" onClick={() => pick(imageRef)}>Photos and images</MenuItem>
          <MenuItem icon={<Camera size={17} />} hint="Capture and read visible text" onClick={() => { setMenu(null); p.onCaptureCamera(); }}>Camera view</MenuItem>
          <MenuItem icon={<Paperclip size={17} />} hint="Text and source files" onClick={() => pick(fileRef)}>Files</MenuItem>
          <MenuSep />
          <MenuLabel>Projects and tools</MenuLabel>
          <MenuItem icon={<FolderPlus size={17} />} hint="Give the assistant context" onClick={() => { setMenu(null); p.onNewPlan(); }}>Add a plan or project</MenuItem>
          <MenuItem icon={<ShieldCheck size={17} />} hint="Upload a ZIP for review" onClick={() => { setMenu(null); p.onAudit(); }}>Audit a project</MenuItem>
          <MenuItem icon={<Sparkles size={17} />} hint="Describe a picture" onClick={() => { setMenu(null); p.onGenerateImage(); }}>Create an image</MenuItem>
          <MenuItem icon={<Link2 size={17} />} hint="Summarize a public page" onClick={() => { setMenu(null); p.onReadPage(); }}>Read a web page</MenuItem>
          <MenuSep />
          <MenuLabel>For this message only</MenuLabel>
          <MenuToggle icon={<Globe size={17} />} checked={p.research} onChange={p.setResearch} disabled={!p.canResearch || p.sending}
            hint={p.canResearch ? "Search all configured web providers once; your message and recent context are shared with each. Provider fees and limits may apply." : "Not configured on the server"}>Web research</MenuToggle>
          <MenuToggle icon={<MapPin size={17} />} checked={p.location} onChange={() => { setMenu(null); p.toggleLocation(); }} disabled={p.sending || p.locating}
            hint={p.locating ? "Finding your position…" : "Share current location with this message; location-aware questions also request a fresh fix"}>Location</MenuToggle>
          <MenuSep />
          <MenuLabel>Keep on until you turn it off</MenuLabel>
          <MenuToggle icon={<Globe size={17} />} checked={p.alwaysResearch} onChange={p.setAlwaysResearch} disabled={p.sending || !p.alwaysResearchReady || (!p.canResearch && !p.alwaysResearch)}
            hint={p.canResearch ? "Search all configured web providers when useful. Your message and recent context are shared with each; capped at 20 requests/hour, and provider credits or charges may apply." : "Not configured on the server"}>Always research</MenuToggle>
          <MenuToggle icon={<MapPin size={17} />} checked={p.alwaysLocation} onChange={() => { setMenu(null); p.toggleAlwaysLocation(); }} disabled={p.sending || p.locating}
            hint={p.locating ? "Getting your current position…" : "Shares fresh fixes with every message; location-aware questions request one fix even when this is off. Tracking pauses when this tab is hidden"}>Always share location</MenuToggle>
        </Menu>
      )}
    </div>
  );
}
