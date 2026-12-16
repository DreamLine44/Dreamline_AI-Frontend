import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { AudioLines, Mic, MicOff, X } from "lucide-react";
import { createSpeechRecognition, type SpeechRecognitionLike } from "../lib/speech";
import type { VoiceLanguage } from "../context/PreferencesContext";

type VoiceStatus = "listening" | "thinking" | "speaking" | "unavailable";

export interface VoiceConversationHandle {
  start: () => void;
}

interface VoiceConversationProps {
  open: boolean;
  language: VoiceLanguage;
  recognitionMode: "browser" | "local";
  voiceURI: string;
  voiceRate: number;
  voicePitch: number;
  voiceVolume: number;
  onClose: () => void;
  onDelegation: (transcript: string, delegationId: string, sendResult: (content: string) => void) => void;
}

const STATUS_TEXT: Record<VoiceStatus, string> = {
  listening: "Listening",
  thinking: "Thinking",
  speaking: "Speaking",
  unavailable: "Voice needs attention"
};

function recognitionErrorMessage(code: string) {
  if (code === "not-allowed" || code === "service-not-allowed") {
    return "Microphone access was denied. Allow it in your browser or device settings, then try again.";
  }
  if (code === "language-not-supported") {
    return "This speech mode does not support the selected language. Choose another language or recognition mode in Settings.";
  }
  if (code === "network") {
    return "The browser speech service is unavailable. Check your connection or choose on-device recognition in Settings.";
  }
  return "Speech recognition failed. Check microphone permissions and try again.";
}

export default forwardRef<VoiceConversationHandle, VoiceConversationProps>(function VoiceConversation(
  { open, language, recognitionMode, voiceURI, voiceRate, voicePitch, voiceVolume, onClose, onDelegation },
  ref
) {
  const [status, setStatus] = useState<VoiceStatus>("listening");
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [caption, setCaption] = useState("");
  const [replyCaption, setReplyCaption] = useState("");
  const activeRef = useRef(false);
  const mutedRef = useRef(false);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const finalTranscriptRef = useRef("");
  const restartTimerRef = useRef<number | null>(null);

  useImperativeHandle(ref, () => ({ start }), [
    language,
    recognitionMode,
    onDelegation,
    voiceURI,
    voiceRate,
    voicePitch,
    voiceVolume
  ]);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        stop();
      }
    };
    document.body.style.overflow = "hidden";
    document.addEventListener("keydown", closeOnEscape);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener("keydown", closeOnEscape);
      previous?.focus();
    };
  }, [open]);

  useEffect(() => () => cleanup(), []);

  function start() {
    cleanup();
    activeRef.current = true;
    mutedRef.current = false;
    setMuted(false);
    setError(null);
    setCaption("");
    setReplyCaption("");
    setStatus("listening");
    listen();
  }

  function listen() {
    if (!activeRef.current || mutedRef.current || recognitionRef.current) return;
    let recognition: SpeechRecognitionLike;
    try {
      recognition = createSpeechRecognition(recognitionMode);
    } catch (recognitionError) {
      activeRef.current = false;
      setError(recognitionError instanceof Error ? recognitionError.message : "Speech recognition is unavailable.");
      setStatus("unavailable");
      return;
    }

    recognition.lang = language;
    recognition.continuous = false;
    recognition.interimResults = true;
    recognitionRef.current = recognition;
    finalTranscriptRef.current = "";
    recognition.onresult = (event) => {
      if (recognitionRef.current !== recognition) return;
      const finalParts: string[] = [];
      const interimParts: string[] = [];
      for (let index = 0; index < event.results.length; index++) {
        const result = event.results[index];
        const text = result[0]?.transcript?.trim();
        if (!text) continue;
        (result.isFinal ? finalParts : interimParts).push(text);
      }
      finalTranscriptRef.current = finalParts.join(" ").slice(0, 8_000);
      if (finalParts.length) setError(null);
      setCaption([...finalParts, ...interimParts].join(" ").slice(-800));
    };
    recognition.onerror = (event) => {
      if (recognitionRef.current !== recognition || event.error === "aborted") return;
      if (event.error === "no-speech") return;
      activeRef.current = false;
      setError(recognitionErrorMessage(event.error));
      setStatus("unavailable");
    };
    recognition.onend = () => {
      if (recognitionRef.current === recognition) recognitionRef.current = null;
      if (!activeRef.current || mutedRef.current) return;
      const transcript = finalTranscriptRef.current.trim();
      finalTranscriptRef.current = "";
      if (!transcript) {
        scheduleListen(500);
        return;
      }
      setCaption(transcript);
      setStatus("thinking");
      onDelegation(transcript, crypto.randomUUID(), speakReply);
    };
    try {
      recognition.start();
    } catch (startError) {
      recognitionRef.current = null;
      activeRef.current = false;
      setError(startError instanceof Error ? startError.message : "Could not start speech recognition.");
      setStatus("unavailable");
    }
  }

  function scheduleListen(delay = 350) {
    if (restartTimerRef.current !== null) window.clearTimeout(restartTimerRef.current);
    if (!activeRef.current || mutedRef.current) return;
    restartTimerRef.current = window.setTimeout(() => {
      restartTimerRef.current = null;
      listen();
    }, delay);
  }

  function speakReply(content: string) {
    if (!activeRef.current) return;
    const answer = content.trim().slice(0, 4_000);
    setReplyCaption(answer);
    if (!answer || !("speechSynthesis" in window)) {
      setError(answer
        ? "Speech playback is unavailable in this browser. The answer is shown above."
        : "DreamLine did not return a spoken answer.");
      setStatus(answer ? "listening" : "unavailable");
      if (answer) scheduleListen();
      else activeRef.current = false;
      return;
    }

    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(answer);
    utterance.lang = language;
    utterance.rate = Math.min(1.5, Math.max(0.75, voiceRate));
    utterance.pitch = Math.min(2, Math.max(0.5, voicePitch));
    utterance.volume = Math.min(1, Math.max(0, voiceVolume));
    const voices = window.speechSynthesis.getVoices();
    utterance.voice = voices.find((voice) => voice.voiceURI === voiceURI)
      ?? voices.find((voice) => voice.lang.toLowerCase().startsWith(language.slice(0, 2).toLowerCase()))
      ?? null;
    utterance.onstart = () => setStatus("speaking");
    utterance.onend = () => {
      if (!activeRef.current) return;
      setStatus("listening");
      scheduleListen();
    };
    utterance.onerror = (event) => {
      if (!activeRef.current || event.error === "canceled" || event.error === "interrupted") return;
      setError("The device could not play the spoken reply. The answer is shown above.");
      setStatus("listening");
      scheduleListen();
    };
    setStatus("speaking");
    window.speechSynthesis.speak(utterance);
  }

  function toggleMute() {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);
    if (next) {
      recognitionRef.current?.abort();
      recognitionRef.current = null;
      if (restartTimerRef.current !== null) window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    } else {
      setError(null);
      setStatus("listening");
      listen();
    }
  }

  function stop() {
    activeRef.current = false;
    cleanup();
    onClose();
  }

  function cleanup() {
    activeRef.current = false;
    recognitionRef.current?.abort();
    recognitionRef.current = null;
    if (restartTimerRef.current !== null) window.clearTimeout(restartTimerRef.current);
    restartTimerRef.current = null;
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
    finalTranscriptRef.current = "";
  }

  if (!open) return null;

  return (
    <div className="voice-call-backdrop" role="dialog" aria-modal="true" aria-label="DreamLine voice conversation">
      <div className="voice-call-top">
        <div className="voice-call-brand"><span className="voice-call-brand-mark"><AudioLines size={17} /></span><span>DreamLine voice</span></div>
        <span className="voice-call-private">{recognitionMode === "local" ? "On-device speech" : "Browser speech"}</span>
      </div>
      <div className="voice-call-center">
        <div className={`voice-orb-shell ${status} ${muted ? "muted" : ""}`} aria-hidden="true">
          <span className="voice-orb-halo" />
          <div className="voice-orb"><img src="/pwa-icon-192.png" alt="" /></div>
        </div>
        <h2 className="voice-call-status" aria-live="polite">{muted ? "Microphone muted" : STATUS_TEXT[status]}</h2>
        <p className="voice-call-hint">Speak one turn at a time. DreamLine listens, replies aloud, then listens again.</p>
        {caption && <p className="voice-call-caption" aria-label="Your words">{caption}</p>}
        {replyCaption && <p className="voice-call-caption assistant" aria-label="DreamLine's spoken reply">{replyCaption}</p>}
        {error && <p className="voice-call-error" role="alert">{error}</p>}
      </div>
      <div className="voice-call-controls">
        <button className={`voice-call-action ${muted ? "muted" : ""}`} onClick={toggleMute}
          aria-label={muted ? "Unmute microphone" : "Mute microphone"} aria-pressed={muted}>
          <span className="voice-call-control-icon">{muted ? <MicOff size={23} /> : <Mic size={23} />}</span>
          <span>{muted ? "Unmute" : "Mute"}</span>
        </button>
        <button className="voice-call-action end" onClick={stop} aria-label="End voice conversation">
          <span className="voice-call-control-icon"><X size={25} /></span>
          <span>End chat</span>
        </button>
      </div>
      <p className="voice-call-footnote">
        Voice input and playback use built-in speech features; this conversation does not use OpenAI Realtime. Browser speech may be processed by your browser provider; choose On-device only in Settings to avoid remote speech recognition. AI replies use the server-selected model, so provider availability and any usage limits depend on server configuration.
      </p>
    </div>
  );
});
