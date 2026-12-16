import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import { AudioLines, Mic, MicOff, X } from "lucide-react";
import { api, websocketUrl } from "../lib/api";
import workletModuleUrl from "../lib/pcm-capture-worklet.js?url&no-inline";
import type { VoiceLanguage } from "../context/PreferencesContext";

type LiveStatus = "connecting" | "listening" | "thinking" | "speaking" | "ending" | "unavailable";
type TranscriptSegment = { text: string; start: number; end: number };

export interface LiveVoiceCallHandle {
  start: () => void;
}

interface LiveVoiceCallProps {
  open: boolean;
  enabled: boolean;
  language: VoiceLanguage;
  onClose: () => void;
  onDelegation: (transcript: string, delegationId: string, sendResult: (content: string) => void) => void;
}

const STATUS_TEXT: Record<LiveStatus, string> = {
  connecting: "Connecting securely",
  listening: "Listening",
  thinking: "DreamLine is thinking",
  speaking: "Speaking",
  ending: "Ending session",
  unavailable: "Voice needs attention"
};
const WORKLET_URL = workletModuleUrl;
const MAX_CLIENT_AUDIO_BUFFERED_BYTES = 256 * 1024;

function decodePcm(base64: string): Int16Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
  return new Int16Array(bytes.buffer, 0, Math.floor(bytes.length / 2));
}

export default forwardRef<LiveVoiceCallHandle, LiveVoiceCallProps>(function LiveVoiceCall(
  { open, enabled, language, onClose, onDelegation },
  ref
) {
  const [status, setStatus] = useState<LiveStatus>("connecting");
  const [muted, setMuted] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [caption, setCaption] = useState("");
  const [replyCaption, setReplyCaption] = useState("");
  const mutedRef = useRef(false);
  const socketRef = useRef<WebSocket | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const contextRef = useRef<AudioContext | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const sourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const workletRef = useRef<AudioWorkletNode | null>(null);
  const playbackRef = useRef(new Set<AudioBufferSourceNode>());
  const nextPlaybackTimeRef = useRef(0);
  const transcriptRef = useRef<TranscriptSegment[]>([]);
  const consumedTranscriptEndRef = useRef(0);
  const pendingDelegationsRef = useRef(new Map<string, number>());
  const startedRef = useRef(false);
  const stoppedRef = useRef(false);

  useImperativeHandle(ref, () => ({ start }), [enabled, language, onClose]);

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
    if (socketRef.current || streamRef.current) return;
    stoppedRef.current = false;
    startedRef.current = false;
    setError(null);
    setCaption("");
    setReplyCaption("");
    setStatus("connecting");
    setMuted(false);
    if (!enabled) {
      setError("Real-time voice is not configured. Add OPENAI_LIVE_API_KEY to the backend environment, then restart the server.");
      setStatus("unavailable");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === "undefined") {
      setError("This browser does not support live microphone audio. Try a current browser over HTTPS.");
      setStatus("unavailable");
      return;
    }

    const context = new AudioContext();
    contextRef.current = context;
    void context.resume().catch(() => undefined);
    let streamPromise: Promise<MediaStream>;
    try {
      streamPromise = navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      });
    } catch (startError) {
      context.close().catch(() => undefined);
      contextRef.current = null;
      setError(startError instanceof Error ? startError.message : "Could not start microphone capture.");
      setStatus("unavailable");
      return;
    }
    void connect(streamPromise, context);
  }

  async function connect(streamPromise: Promise<MediaStream>, context: AudioContext) {
    let stream: MediaStream;
    try {
      stream = await streamPromise;
      if (stoppedRef.current) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = stream;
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
          socket.send(JSON.stringify({ type: "session.close" }));
          return;
        }
        setStatus("connecting");
      };
      socket.onmessage = (event) => {
        if (event.data instanceof ArrayBuffer) return;
        let payload: Record<string, unknown>;
        try {
          payload = JSON.parse(String(event.data)) as Record<string, unknown>;
        } catch {
          setError("The live voice service sent an invalid response.");
          setStatus("unavailable");
          return;
        }
        handleEvent(payload, socket, context, stream);
      };
      socket.onerror = () => {
        if (!stoppedRef.current) {
          setError("The live voice connection failed. Check the backend configuration and your network.");
          setStatus("unavailable");
        }
      };
      socket.onclose = () => {
        if (!stoppedRef.current) {
          setError("The live voice connection ended. Start a new call to continue.");
          setStatus("unavailable");
        }
        cleanup();
      };
    } catch (connectError) {
      streamRef.current?.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
      if (!stoppedRef.current) {
        setError(connectError instanceof Error ? connectError.message : "Could not connect to live voice.");
        setStatus("unavailable");
      }
      context.close().catch(() => undefined);
      contextRef.current = null;
    }
  }

  function handleEvent(
    event: Record<string, unknown>,
    socket: WebSocket,
    context: AudioContext,
    stream: MediaStream
  ) {
    if (stoppedRef.current && event.type !== "session.closed") return;
    if (event.type === "app.ready") {
      startedRef.current = true;
      setStatus("listening");
      void startCapture(stream, context, socket);
      return;
    }
    if (event.type === "app.error") {
      setError(typeof event.message === "string" ? event.message : "The live voice session failed.");
      setStatus("unavailable");
      return;
    }
    if (event.type === "session.input_transcript.delta" && typeof event.delta === "string") {
      const text = event.delta;
      const start = typeof event.start_ms === "number" ? event.start_ms : Date.now();
      const end = typeof event.end_ms === "number" ? event.end_ms : start;
      transcriptRef.current.push({ text, start, end });
      if (transcriptRef.current.length > 200) transcriptRef.current.splice(0, transcriptRef.current.length - 200);
      setCaption((current) => `${current}${text}`.slice(-800));
      resolvePendingDelegations(socket);
      return;
    }
    if (event.type === "session.delegation.created") {
      const delegation = event.delegation as { id?: string; target?: string } | undefined;
      if (delegation?.target !== "client" || typeof delegation.id !== "string") return;
      const delegationId = delegation.id;
      setStatus("thinking");
      const offset = typeof event.offset_ms === "number" ? event.offset_ms : Number.POSITIVE_INFINITY;
      pendingDelegationsRef.current.set(delegationId, offset);
      window.setTimeout(() => {
        if (pendingDelegationsRef.current.has(delegationId)) {
          dispatchDelegation(delegationId, offset, socket);
        }
      }, 350);
      return;
    }
    if (event.type === "session.output_transcript.delta" && typeof event.delta === "string") {
      setReplyCaption((current) => `${current}${event.delta as string}`.slice(-800));
      setStatus("speaking");
      return;
    }
    if (event.type === "session.input_audio.speech_started" || event.type === "session.response.cancelled") {
      stopPlayback();
      setReplyCaption("");
      setStatus("listening");
      return;
    }
    if (event.type === "session.output_audio.delta" && typeof event.delta === "string") {
      queuePlayback(event.delta, context);
      return;
    }
    if (event.type === "session.output_audio.done" || event.type === "session.output_transcript.done") {
      if (!playbackRef.current.size) setStatus(pendingDelegationsRef.current.size ? "thinking" : "listening");
      return;
    }
    if (event.type === "session.closed") {
      cleanup();
      onClose();
      return;
    }
    if (event.type === "error") {
      setError("The live voice provider reported an error. End this call and try again.");
      setStatus("unavailable");
    }
  }

  async function startCapture(stream: MediaStream, context: AudioContext, socket: WebSocket) {
    if (workletRef.current || stoppedRef.current) return;
    try {
      await context.audioWorklet.addModule(WORKLET_URL);
      if (stoppedRef.current || socket.readyState !== WebSocket.OPEN) return;
      const source = context.createMediaStreamSource(stream);
      const worklet = new AudioWorkletNode(context, "dreamline-pcm-capture", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 1,
        channelCountMode: "explicit"
      });
      worklet.port.onmessage = (event: MessageEvent<ArrayBuffer>) => {
        if (!mutedRef.current && socket.readyState === WebSocket.OPEN && startedRef.current) {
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
    } catch (captureError) {
      setError(captureError instanceof Error ? captureError.message : "Could not start live audio capture.");
      setStatus("unavailable");
    }
  }

  function queuePlayback(base64: string, context: AudioContext) {
    if (stoppedRef.current) return;
    let pcm: Int16Array;
    try {
      pcm = decodePcm(base64);
    } catch {
      setError("The live voice service returned invalid audio.");
      setStatus("unavailable");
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
      if (!playbackRef.current.size && status !== "unavailable") {
        setStatus(pendingDelegationsRef.current.size ? "thinking" : "listening");
      }
    };
    source.start(startAt);
    setStatus("speaking");
  }

  function dispatchDelegation(delegationId: string, offset: number, socket: WebSocket) {
    if (!pendingDelegationsRef.current.has(delegationId)) return;
    pendingDelegationsRef.current.delete(delegationId);
    const segments = transcriptRef.current
      .filter((segment) => segment.end > consumedTranscriptEndRef.current && segment.end <= offset + 150)
      .sort((left, right) => left.start - right.start);
    const selected = segments.length
      ? segments
      : transcriptRef.current.filter((segment) => segment.end > consumedTranscriptEndRef.current);
    const transcript = selected.map((segment) => segment.text).join("").trim();
    if (selected.length) consumedTranscriptEndRef.current = Math.max(...selected.map((segment) => segment.end));
    transcriptRef.current = transcriptRef.current.filter((segment) => segment.end > consumedTranscriptEndRef.current);
    setCaption("");
    if (!transcript) {
      sendDelegationResult(socket, delegationId, "I couldn't make out that sentence. Please say it again.");
      return;
    }
    onDelegation(transcript, delegationId, (content) => sendDelegationResult(socket, delegationId, content));
  }

  function resolvePendingDelegations(socket: WebSocket) {
    for (const [delegationId, offset] of pendingDelegationsRef.current) {
      if (transcriptRef.current.some((segment) => segment.end <= offset + 150)) {
        dispatchDelegation(delegationId, offset, socket);
      }
    }
  }

  function sendDelegationResult(socket: WebSocket, delegationId: string, content: string) {
    if (socket.readyState !== WebSocket.OPEN) return;
    socket.send(JSON.stringify({
      type: "session.commentary.append",
      delegation_id: delegationId,
      content: content.slice(0, 2_000)
    }));
  }

  function toggleMute() {
    const next = !muted;
    setMuted(next);
    mutedRef.current = next;
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN && startedRef.current) {
      socket.send(JSON.stringify({ type: next ? "session.input_audio.mute" : "session.input_audio.unmute" }));
    }
  }

  function stop() {
    if (stoppedRef.current) return;
    stoppedRef.current = true;
    const socket = socketRef.current;
    if (socket?.readyState === WebSocket.OPEN && startedRef.current) {
      try {
        socket.send(JSON.stringify({ type: "session.close" }));
        setStatus("ending");
        cleanupMedia();
        closeTimerRef.current = window.setTimeout(() => {
          cleanup();
          onClose();
        }, 2_000);
        return;
      } catch {
        // Fall through to immediate local cleanup if the socket is already closing.
      }
    }
    cleanup();
    onClose();
  }

  function stopPlayback() {
    for (const source of playbackRef.current) {
      try { source.stop(); } catch { /* a source can finish between events */ }
      source.disconnect();
    }
    playbackRef.current.clear();
    nextPlaybackTimeRef.current = 0;
  }

  function cleanup() {
    stoppedRef.current = true;
    startedRef.current = false;
    if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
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
    transcriptRef.current = [];
    pendingDelegationsRef.current.clear();
  }

  if (!open) return null;

  return (
    <div className="voice-call-backdrop" role="dialog" aria-modal="true" aria-label="DreamLine real-time voice chat">
      <div className="voice-call-top">
        <div className="voice-call-brand"><span className="voice-call-brand-mark"><AudioLines size={17} /></span><span>DreamLine voice</span></div>
        <span className="voice-call-private">Live audio · WebSocket</span>
      </div>
      <div className="voice-call-center">
        <div className={`voice-orb-shell ${status} ${muted ? "muted" : ""}`} aria-hidden="true">
          <span className="voice-orb-halo" />
          <div className="voice-orb"><img src="/pwa-icon-192.png" alt="" /></div>
        </div>
        <h2 className="voice-call-status" aria-live="polite">{muted ? "Microphone muted" : STATUS_TEXT[status]}</h2>
        <p className="voice-call-hint">
          {status === "connecting"
            ? "Opening a secure, full-duplex audio session."
            : "Speak naturally. DreamLine listens and responds as the conversation continues."}
        </p>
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
        <button className="voice-call-action end" onClick={stop} aria-label="End voice chat">
          <span className="voice-call-control-icon"><X size={25} /></span>
          <span>End chat</span>
        </button>
      </div>
      <p className="voice-call-footnote">
        Microphone audio is streamed to DreamLine's server and OpenAI for live transcription and speech. Your delegated request and reply are also saved in this chat.
      </p>
    </div>
  );
});
