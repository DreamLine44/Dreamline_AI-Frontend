import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { AudioLines, Mic, MicOff, X } from "lucide-react";
import { api, websocketUrl } from "../lib/api";
import workletModuleUrl from "../lib/pcm-capture-worklet.js?url&no-inline";
import type { VoiceLanguage } from "../context/PreferencesContext";

type LiveStatus = "connecting" | "listening" | "thinking" | "using_tool" | "speaking" | "interrupted" | "reconnecting" | "ending" | "unavailable";
type SpeechLanguage = "en" | "es";

export interface LiveVoiceCallHandle {
  start: () => void;
}

interface LiveVoiceCallProps {
  open: boolean;
  language: VoiceLanguage;
  onClose: () => void;
  onDelegation: (
    transcript: string,
    callId: string,
    sendResult: (content: string) => void,
    sendProgress: (text: string, final: boolean) => void
  ) => void;
  onInterrupt: () => void;
  onFallbackBrowserVoice?: () => void;
}

const STATUS_TEXT: Record<LiveStatus, string> = {
  connecting: "Connecting securely",
  listening: "Listening",
  thinking: "DreamLine is thinking",
  using_tool: "DreamLine is using a tool",
  speaking: "Speaking",
  interrupted: "Interrupted",
  reconnecting: "Reconnecting",
  ending: "Ending session",
  unavailable: "Voice needs attention"
};
const WORKLET_URL = workletModuleUrl;
const MAX_CLIENT_AUDIO_BUFFERED_BYTES = 256 * 1024;
const MAX_RECONNECT_ATTEMPTS = 3;
const TOOL_NAME = "dreamline_assistant";
const SESSION_INSTRUCTIONS = `You are DreamLine's local voice interface. Never answer from your own knowledge. For every user utterance, call the ${TOOL_NAME} function with the user's full request, including follow-up references and corrections. Do not speak while waiting for the function. When its result arrives, speak that result faithfully and briefly without adding facts.`;

function decodePcm(base64: string): Int16Array {
  const binary = atob(base64);
  if (binary.length % 2 !== 0) throw new Error("Odd-length PCM audio.");
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return new Int16Array(bytes.buffer);
}

function microphoneErrorMessage(error: unknown): string {
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return "Microphone access was denied. Allow it in your browser or device settings, then try again.";
  }
  if (name === "NotFoundError" || name === "DevicesNotFoundError") {
    return "No microphone was found. Connect a microphone and try again.";
  }
  if (name === "NotReadableError" || name === "TrackStartError") {
    return "The microphone is busy or unavailable. Close other apps using it and try again.";
  }
  return error instanceof Error ? error.message : "Could not start microphone capture.";
}

export default forwardRef<LiveVoiceCallHandle, LiveVoiceCallProps>(function LiveVoiceCall(
  { open, language, onClose, onDelegation, onInterrupt, onFallbackBrowserVoice },
  ref
) {
  const [status, setStatus] = useState<LiveStatus>("connecting");
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [caption, setCaption] = useState("");
  const [replyCaption, setReplyCaption] = useState("");
  const [browserFallbackAvailable, setBrowserFallbackAvailable] = useState(false);
  const mutedRef = useRef(false);
  const socketRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const connectTimerRef = useRef<number | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const stableTimerRef = useRef<number | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const workletRef = useRef<AudioWorkletNode | null>(null);
  const playbackRef = useRef(new Set<AudioBufferSourceNode>());
  const nextPlaybackTimeRef = useRef(0);
  const pendingCallsRef = useRef(new Set<string>());
  const speechProgressRef = useRef(new Map<string, { received: string; buffer: string }>());
  const speechQueueRef = useRef<string[]>([]);
  const speechBusyRef = useRef(false);
  const startedRef = useRef(false);
  const stoppedRef = useRef(false);
  const reconnectAttemptsRef = useRef(0);
  const captureReadyRef = useRef(false);

  useImperativeHandle(ref, () => ({ start }), [language, onClose, onDelegation, onInterrupt, onFallbackBrowserVoice]);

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

  useEffect(() => {
    const resumeAudio = () => {
      if (document.visibilityState === "visible" && contextRef.current?.state === "suspended") {
        void contextRef.current.resume().catch(() => {
          setError("Audio playback was paused by the device. Tap the voice controls to resume audio.");
        });
      }
    };
    document.addEventListener("visibilitychange", resumeAudio);
    return () => document.removeEventListener("visibilitychange", resumeAudio);
  }, []);

  function start() {
    if (socketRef.current || streamRef.current) return;
    stoppedRef.current = false;
    startedRef.current = false;
    mutedRef.current = false;
    reconnectAttemptsRef.current = 0;
    captureReadyRef.current = false;
    setMuted(false);
    setError(null);
    setCaption("");
    setReplyCaption("");
    setBrowserFallbackAvailable(false);
    setStatus("connecting");

    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setError("Live microphone audio requires HTTPS or localhost and a browser with microphone support.");
      setStatus("unavailable");
      setBrowserFallbackAvailable(true);
      return;
    }

    const AudioContextConstructor = window.AudioContext
      ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextConstructor) {
      setError("This browser cannot play real-time audio. Try a current version of Safari, Chrome, or Firefox.");
      setStatus("unavailable");
      setBrowserFallbackAvailable(true);
      return;
    }

    const context = new AudioContextConstructor();
    contextRef.current = context;
    void context.resume().catch(() => {
      setError("Tap the voice control again to allow audio playback on this device.");
    });

    void navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    }).then((stream) => {
      if (stoppedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
      return connect(stream, context);
    }).catch((captureError: unknown) => {
      if (stoppedRef.current) return;
      setError(microphoneErrorMessage(captureError));
      setStatus("unavailable");
      cleanupMedia();
      setBrowserFallbackAvailable(true);
    });
  }

  async function connect(stream: MediaStream, context: AudioContext) {
    if (stoppedRef.current) return;
    try {
      const session = await api<{ ticket: string }>("/voice/session", {
        method: "POST",
        body: { language }
      });
      if (stoppedRef.current) return;
      const socket = new WebSocket(websocketUrl("/voice/live"), [
        "dreamline.voice.v1",
        `ticket.${session.ticket}`
      ]);
      socket.binaryType = "arraybuffer";
      socketRef.current = socket;
      socket.onopen = () => {
        if (stoppedRef.current) {
          socket.close();
          return;
        }
        setStatus("connecting");
        if (connectTimerRef.current !== null) window.clearTimeout(connectTimerRef.current);
        connectTimerRef.current = window.setTimeout(() => {
          if (socketRef.current === socket && !captureReadyRef.current) socket.close(4000, "Session setup timed out");
        }, 20_000);
      };
      socket.onmessage = (event) => {
        if (event.data instanceof ArrayBuffer) return;
        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(String(event.data)) as Record<string, unknown>;
        } catch {
          setError("The live voice service sent an invalid response.");
          setStatus("unavailable");
          cleanup();
          setBrowserFallbackAvailable(true);
          return;
        }
        handleEvent(payload, socket, context, stream);
      };
      socket.onerror = () => {
        if (!stoppedRef.current) setStatus("reconnecting");
      };
      socket.onclose = () => {
        if (socketRef.current !== socket) return;
        socketRef.current = null;
        captureReadyRef.current = false;
        if (connectTimerRef.current !== null) window.clearTimeout(connectTimerRef.current);
        connectTimerRef.current = null;
        if (stableTimerRef.current !== null) window.clearTimeout(stableTimerRef.current);
        stableTimerRef.current = null;
        if (!stoppedRef.current) scheduleReconnect(stream, context);
      };
    } catch (connectError) {
      if (!stoppedRef.current) {
        setError("Could not start voice chat. Please try again.");
        setStatus("unavailable");
        cleanupMedia();
        setBrowserFallbackAvailable(true);
      }
    }
  }

  function scheduleReconnect(stream: MediaStream, context: AudioContext) {
    if (reconnectTimerRef.current !== null) window.clearTimeout(reconnectTimerRef.current);
    if (reconnectAttemptsRef.current >= MAX_RECONNECT_ATTEMPTS) {
      setError("The voice connection could not be restored. Check the network and local voice-service health, then try again.");
      setStatus("unavailable");
      cleanupMedia();
      setBrowserFallbackAvailable(true);
      return;
    }
    const delay = 500 * (2 ** reconnectAttemptsRef.current);
    reconnectAttemptsRef.current += 1;
    setError(`Connection lost. Reconnecting (${reconnectAttemptsRef.current}/${MAX_RECONNECT_ATTEMPTS})…`);
    setStatus("reconnecting");
    reconnectTimerRef.current = window.setTimeout(() => {
      reconnectTimerRef.current = null;
      void connect(stream, context);
    }, delay);
  }

  function handleEvent(event: Record<string, unknown>, socket: WebSocket, context: AudioContext, stream: MediaStream) {
    if (socket !== socketRef.current || stoppedRef.current) return;
    if (event.type === "app.ready") {
      setStatus("connecting");
      return;
    }
    if (event.type === "session.created") {
      const speechLanguage: SpeechLanguage = language === "es-ES" ? "es" : "en";
      socket.send(JSON.stringify({
        type: "session.update",
        session: {
          type: "realtime",
          instructions: SESSION_INSTRUCTIONS,
          tools: [{
            type: "function",
            name: TOOL_NAME,
            description: "Send the user's complete spoken request to DreamLine's authenticated assistant, which has access to conversation history, memory, web research, and supported tools.",
            parameters: {
              type: "object",
              properties: { query: { type: "string", description: "The complete user request, including relevant conversation references." } },
              required: ["query"],
              additionalProperties: false
            }
          }],
          tool_choice: "required",
          audio: {
            input: {
              format: { type: "audio/pcm", rate: 24_000 },
              turn_detection: { type: "server_vad", interrupt_response: true }
            },
            output: { format: { type: "audio/pcm", rate: 24_000 } }
          },
          transcription: { language: speechLanguage }
        }
      }));
      return;
    }
    if (event.type === "session.updated") {
      if (connectTimerRef.current !== null) window.clearTimeout(connectTimerRef.current);
      connectTimerRef.current = null;
      if (stableTimerRef.current !== null) window.clearTimeout(stableTimerRef.current);
      stableTimerRef.current = window.setTimeout(() => {
        reconnectAttemptsRef.current = 0;
        stableTimerRef.current = null;
      }, 30_000);
      setError(null);
      setStatus("listening");
      void startCapture(stream, context);
      return;
    }
    if (event.type === "app.error") {
      setError(typeof event.message === "string" ? event.message : "The live voice session failed.");
      setStatus("unavailable");
      cleanup();
      setBrowserFallbackAvailable(true);
      return;
    }
    if (event.type === "conversation.item.input_audio_transcription.delta" && typeof event.delta === "string") {
      setCaption((current) => `${current}${event.delta as string}`.slice(-800));
      setStatus("listening");
      return;
    }
    if (event.type === "conversation.item.input_audio_transcription.completed" && typeof event.transcript === "string") {
      setCaption(event.transcript.slice(-800));
      setStatus("thinking");
      return;
    }
    if (event.type === "input_audio_buffer.speech_started") {
      stopPlayback();
      pendingCallsRef.current.clear();
      speechProgressRef.current.clear();
      speechQueueRef.current = [];
      speechBusyRef.current = false;
      setReplyCaption("");
      setCaption("");
      setStatus("interrupted");
      onInterrupt();
      return;
    }
    if (event.type === "input_audio_buffer.speech_stopped") {
      setStatus("thinking");
      return;
    }
    if (event.type === "response.function_call_arguments.done") {
      if (event.name !== TOOL_NAME || typeof event.call_id !== "string" || typeof event.arguments !== "string") {
        setError("The voice service returned an unsupported tool call.");
        setStatus("unavailable");
        cleanup();
        setBrowserFallbackAvailable(true);
        return;
      }
      let argumentsObject: { query?: unknown };
      try {
        argumentsObject = JSON.parse(event.arguments) as { query?: unknown };
      } catch {
        setError("The voice service could not parse the spoken request.");
        setStatus("unavailable");
        cleanup();
        setBrowserFallbackAvailable(true);
        return;
      }
      const transcript = typeof argumentsObject.query === "string" ? argumentsObject.query.trim() : "";
      if (!transcript) {
        setError("The voice service did not return a transcript. Please say that again.");
        setStatus("listening");
        return;
      }
      const callId = event.call_id;
      pendingCallsRef.current.add(callId);
      speechProgressRef.current.set(callId, { received: "", buffer: "" });
      setCaption(transcript.slice(-800));
      setStatus("using_tool");
      onDelegation(
        transcript,
        callId,
        (content) => sendDelegationResult(socket, callId, content),
        (text, final) => sendSpeechProgress(socket, callId, text, final)
      );
      return;
    }
    if (event.type === "response.output_audio_transcript.delta" && typeof event.delta === "string") {
      setReplyCaption((current) => `${current}${event.delta as string}`.slice(-800));
      setStatus("speaking");
      return;
    }
    if (event.type === "response.output_audio.delta" && typeof event.delta === "string") {
      queuePlayback(event.delta, context);
      return;
    }
    if (event.type === "response.done") {
      const response = event.response as { status?: string } | undefined;
      if (speechBusyRef.current) {
        speechBusyRef.current = false;
        pumpSpeechQueue(socket);
      }
      if (response?.status === "cancelled") setStatus("interrupted");
      else if (!playbackRef.current.size && !speechBusyRef.current) {
        setStatus(pendingCallsRef.current.size ? "using_tool" : "listening");
      }
      return;
    }
    if (event.type === "error") {
      setError("The voice conversation could not be completed. Please try again.");
      setStatus("unavailable");
      cleanup();
      setBrowserFallbackAvailable(true);
    }
  }

  async function startCapture(stream: MediaStream, context: AudioContext) {
    if (workletRef.current || stoppedRef.current) {
      captureReadyRef.current = true;
      return;
    }
    try {
      await context.audioWorklet.addModule(WORKLET_URL);
      if (stoppedRef.current || socketRef.current?.readyState !== WebSocket.OPEN) return;
      const source = context.createMediaStreamSource(stream);
      const worklet = new AudioWorkletNode(context, "dreamline-pcm-capture", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 1,
        channelCountMode: "explicit"
      });
      worklet.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
        const socket = socketRef.current;
        if (!mutedRef.current && captureReadyRef.current && socket?.readyState === WebSocket.OPEN && startedRef.current) {
          if (socket.bufferedAmount > MAX_CLIENT_AUDIO_BUFFERED_BYTES) {
            setError("The live audio connection is too slow. End the call and check your network.");
            setStatus("unavailable");
            socket.close(1013, "Audio connection is too slow");
            return;
          }
          socket.send(event.data);
        }
      };
      source.connect(worklet);
      worklet.connect(context.destination);
      sourceRef.current = source;
      workletRef.current = worklet;
      captureReadyRef.current = true;
      startedRef.current = true;
    } catch (captureError) {
      setError(captureError instanceof Error ? captureError.message : "Could not start live audio capture.");
      setStatus("unavailable");
      cleanup();
      setBrowserFallbackAvailable(true);
    }
  }

  function queuePlayback(base64: string, context: AudioContext) {
    if (stoppedRef.current) return;
    let pcm: Int16Array;
    try {
      pcm = decodePcm(base64);
    } catch {
      setError("The local voice service returned invalid audio.");
      setStatus("unavailable");
      cleanup();
      setBrowserFallbackAvailable(true);
      return;
    }
    if (!pcm.length) return;
    const buffer = context.createBuffer(1, pcm.length, 24_000);
    const channel = buffer.getChannelData(0);
    for (let index = 0; index < pcm.length; index++) channel[index] = pcm[index] / 32768;
    const source = context.createBufferSource();
    source.buffer = buffer;
    source.connect(context.destination);
    const startAt = Math.max(context.currentTime + 0.045, nextPlaybackTimeRef.current);
    nextPlaybackTimeRef.current = startAt + buffer.duration;
    playbackRef.current.add(source);
    source.onended = () => {
      playbackRef.current.delete(source);
      source.disconnect();
      if (!playbackRef.current.size && !stoppedRef.current) {
        setStatus(speechBusyRef.current || speechQueueRef.current.length
          ? "thinking"
          : pendingCallsRef.current.size
            ? "using_tool"
            : "listening");
      }
    };
    source.start(startAt);
    setStatus("speaking");
  }

  function sendDelegationResult(socket: WebSocket, callId: string, content: string) {
    if (!pendingCallsRef.current.has(callId) || socket.readyState !== WebSocket.OPEN || stoppedRef.current) return;
    pendingCallsRef.current.delete(callId);
    try {
      const progress = speechProgressRef.current.get(callId);
      if (progress?.buffer.trim()) {
        enqueueSpeech(socket, progress.buffer.trim());
      } else if (!progress && content.trim()) {
        enqueueSpeech(socket, content.trim());
      }
      speechProgressRef.current.delete(callId);
      socket.send(JSON.stringify({
        type: "conversation.item.create",
        item: {
          type: "function_call_output",
          call_id: callId,
          output: content.trim().slice(0, 8_000) || "I couldn't complete that response. Please try asking again."
        }
      }));
      setStatus(speechBusyRef.current || speechQueueRef.current.length ? "thinking" : "listening");
    } catch {
      setError("The DreamLine response could not be returned to the local voice service.");
      setStatus("unavailable");
    }
  }

  function sendSpeechProgress(socket: WebSocket, callId: string, text: string, final: boolean) {
    if (!pendingCallsRef.current.has(callId) || socket.readyState !== WebSocket.OPEN || stoppedRef.current) return;
    let progress = speechProgressRef.current.get(callId);
    if (!progress) {
      progress = { received: "", buffer: "" };
      speechProgressRef.current.set(callId, progress);
    }
    if (text.startsWith(progress.received)) {
      progress.buffer += text.slice(progress.received.length);
      progress.received = text;
    }

    let consumed = 0;
    const boundary = /[.!?。！？](?:\s+|$)/gu;
    for (const match of progress.buffer.matchAll(boundary)) {
      const end = (match.index ?? 0) + match[0].length;
      const sentence = progress.buffer.slice(consumed, end).trim();
      if (sentence) enqueueSpeech(socket, sentence);
      consumed = end;
    }
    if (consumed) progress.buffer = progress.buffer.slice(consumed);
    if (final && progress.buffer.trim()) {
      enqueueSpeech(socket, progress.buffer.trim());
      progress.buffer = "";
    }
  }

  function enqueueSpeech(socket: WebSocket, text: string) {
    const spoken = text.trim();
    if (!spoken || socket.readyState !== WebSocket.OPEN || stoppedRef.current) return;
    speechQueueRef.current.push(spoken);
    pumpSpeechQueue(socket);
  }

  function pumpSpeechQueue(socket: WebSocket) {
    if (speechBusyRef.current || !speechQueueRef.current.length || socket.readyState !== WebSocket.OPEN || stoppedRef.current) return;
    const text = speechQueueRef.current.shift();
    if (!text) return;
    speechBusyRef.current = true;
    try {
      socket.send(JSON.stringify({
        type: "conversation.item.create",
        item: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text }]
        }
      }));
      socket.send(JSON.stringify({
        type: "response.create",
        response: {
          tool_choice: "none",
          instructions: "Speak only the latest user text exactly as written. Do not add, remove, summarize, explain, or ask anything."
        }
      }));
      setStatus("thinking");
    } catch {
      speechBusyRef.current = false;
      setError("A streamed DreamLine sentence could not be sent to the speech service.");
      setStatus("unavailable");
      cleanup();
    }
  }

  function toggleMute() {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);
    if (!next) {
      void contextRef.current?.resume().catch(() => {
        setError("Tap the voice controls again to resume audio on this device.");
      });
      setError(null);
    }
  }

  function stop() {
    if (stoppedRef.current) return;
    stoppedRef.current = true;
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN) {
      try { socket.send(JSON.stringify({ type: "session.close" })); } catch { /* Local cleanup still ends the call. */ }
    }
    setStatus("ending");
    cleanup();
    onClose();
  }

  function stopPlayback() {
    for (const source of playbackRef.current) {
      try { source.stop(); } catch { /* A source may finish between events. */ }
      source.disconnect();
    }
    playbackRef.current.clear();
    nextPlaybackTimeRef.current = 0;
  }

  function cleanup() {
    stoppedRef.current = true;
    startedRef.current = false;
    captureReadyRef.current = false;
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
    if (connectTimerRef.current !== null) window.clearTimeout(connectTimerRef.current);
    connectTimerRef.current = null;
    if (reconnectTimerRef.current !== null) window.clearTimeout(reconnectTimerRef.current);
    reconnectTimerRef.current = null;
    socketRef.current?.close();
    socketRef.current = null;
    cleanupMedia();
  }

  function cleanupMedia() {
    workletRef.current?.port.close();
    workletRef.current?.disconnect();
    workletRef.current = null;
    sourceRef.current?.disconnect();
    sourceRef.current = null;
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
    stopPlayback();
    contextRef.current?.close().catch(() => undefined);
    contextRef.current = null;
    pendingCallsRef.current.clear();
    speechProgressRef.current.clear();
    speechQueueRef.current = [];
    speechBusyRef.current = false;
  }

  if (!open) return null;

  return (
    <div className="voice-call-backdrop" role="dialog" aria-modal="true" aria-label="DreamLine real-time voice chat">
      <div className="voice-call-top">
        <div className="voice-call-brand"><span className="voice-call-brand-mark"><AudioLines size={17} /></span><span>DreamLine voice</span></div>
        <span className="voice-call-private">Self-hosted · live audio</span>
      </div>
      <div className="voice-call-center">
        <div className={`voice-orb-shell ${status} ${muted ? "muted" : ""}`} aria-hidden="true">
          <span className="voice-orb-halo" />
          <div className="voice-orb"><img src="/pwa-icon-192.png" alt="" /></div>
        </div>
        <h2 className="voice-call-status" aria-live="polite">{muted ? "Microphone muted" : STATUS_TEXT[status]}</h2>
        <p className="voice-call-hint">
          {status === "connecting"
            ? "Connecting voice chat."
            : status === "reconnecting"
              ? "Restoring the audio connection. Your chat history stays saved."
              : "Speak naturally. DreamLine listens and responds as the conversation continues."}
        </p>
        {caption && <p className="voice-call-caption" aria-label="Your words">{caption}</p>}
        {replyCaption && <p className="voice-call-caption assistant" aria-label="DreamLine's spoken reply">{replyCaption}</p>}
        {error && <p className="voice-call-error" role="alert">{error}</p>}
        {status === "unavailable" && (
          <div className="voice-call-recovery">
            <button className="btn sm" onClick={start}>Try again</button>
            {browserFallbackAvailable && onFallbackBrowserVoice && (
              <button className="btn ghost sm" onClick={onFallbackBrowserVoice}>Use browser voice instead</button>
            )}
          </div>
        )}
      </div>
      <div className="voice-call-controls">
        <button className={`voice-call-action ${muted ? "muted" : ""}`} onClick={toggleMute} disabled={status === "unavailable"}
          aria-label={muted ? "Unmute microphone" : "Mute microphone"} aria-pressed={muted}>
          <span className="voice-call-control-icon">{muted ? <MicOff size={23} /> : <Mic size={23} />}</span>
          <span>{muted ? "Unmute" : "Mute"}</span>
        </button>
        <button className="voice-call-action end" onClick={stop} aria-label="End voice chat">
          <span className="voice-call-control-icon"><X size={25} /></span>
          <span>End chat</span>
        </button>
      </div>
      <p className="voice-call-footnote">
        Microphone audio is sent to DreamLine for voice processing. Replies use this chat's existing assistant, memory, and tools.
      </p>
    </div>
  );
});
