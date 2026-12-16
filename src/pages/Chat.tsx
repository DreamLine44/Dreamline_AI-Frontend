import { useEffect, useLayoutEffect, useRef, useState, type DragEvent } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { ArrowDown, ChevronDown, ChevronUp, Download, FileUp, MoreHorizontal, Moon, Pencil, Sun, Trash2 } from "lucide-react";
import { api, apiStream, ApiError } from "../lib/api";
import { readSse } from "../lib/sse";
import { readEnglishTextOnDevice } from "../lib/onDeviceOcr";
import { STATUS_LABEL, useServiceStatus, type ServiceStatus } from "../lib/useServiceStatus";
import { downloadText, firstName, greeting, slugify } from "../lib/format";
import type { Conversation, Coordinates, Message, ResearchStatus, TurnDone } from "../lib/types";
import { useAuth } from "../context/AuthContext";
import { useChats } from "../context/ChatsContext";
import { usePrefs, type VoiceLanguage } from "../context/PreferencesContext";
import { useTheme } from "../context/ThemeContext";
import { isLocationFresh, useDeviceLocation, type LocationFix } from "../context/LocationContext";
import { estimateActivity } from "../lib/deviceMotion";
import { useToast } from "../context/ToastContext";
import { Logo } from "../components/Logo";
import Composer, { IMAGE_EXT, TEXT_EXT, fileExt, isImage, type VoiceCompletionResult } from "../components/Composer";
import MessageView, { splitAttachments, type UiMessage } from "../components/MessageView";
import CameraInspect from "../components/CameraInspect";
import AuditFlow from "../components/AuditFlow";
import { PlanForm } from "../components/PlanForm";
import { ConfirmDialog, Menu, MenuItem, MenuSep, Modal, Notice, Spinner } from "../components/ui";
import { matchVoiceCommand } from "../lib/voiceCommands";
import type { VoiceAssistantStatus } from "../lib/speech";
import { Capacitor } from "@capacitor/core";
import { Camera, CameraResultType, CameraSource } from "@capacitor/camera";

const MAX_FILES = 4, MAX_FILE = 4 * 1024 * 1024, MAX_TOTAL = 10 * 1024 * 1024, MAX_TEXT_FILE = 256 * 1024;
const MAX_QUEUED_ATTACHMENT_BYTES = 20 * 1024 * 1024;
const MAX_QUEUED_TURNS = 10;
const MAX_CONTENT_BYTES = 32 * 1024;
const CONSENT_KEY = "dreamline.fileConsent";
const CAMERA_INSPECTION_QUESTION = /\b(?:what(?:'s|\s+is)?\s+(?:this|that)|identify\s+(?:this|that)|describe\s+(?:this|that)|read\s+(?:this|that)\s+(?:sign|label|text)|what\s+does\s+(?:this|that)\s+(?:sign|label)\s+say|que\s+es\s+esto|lee\s+(?:este|ese)\s+(?:cartel|letrero|texto))\b/i;
const LOCATION_QUESTION = /\b(?:where\s+am\s+i|my\s+location|near\s+me|nearby|nearest|closest|around\s+me|near\s+(?:my\s+)?(?:current\s+)?(?:location|position)|around\s+(?:my\s+)?(?:current\s+)?(?:location|position)|near\s+here|around\s+here|near\s+where\s+i\s+am|around\s+where\s+i\s+am|close\s+to\s+(?:me|where\s+i\s+am)|in\s+my\s+(?:area|vicinity)|what(?:'s|\s+is)\s+(?:around|near)\s+me|places?\s+(?:around|near|nearby)|business(?:es)?\s+(?:near|nearby)|shops?\s+(?:near|nearby)|landmarks?\s+(?:near|nearby)|hospitals?\s+(?:near|nearby)|pharmacies\s+(?:near|nearby)|restaurants?\s+(?:near|nearby)|fuel\s+stations?\s+(?:near|nearby)|petrol\s+stations?\s+(?:near|nearby)|gas\s+stations?\s+(?:near|nearby)|temperature\s+here|weather\s+(?:here|near\s+me)|donde\s+estoy|mi\s+ubicacion|cerca\s+de\s+mi|alrededor\s+de\s+mi|que\s+hay\s+cerca|por\s+aqui|aqui\s+cerca|cerca\s+de\s+donde\s+estoy)\b/i;
const MOVEMENT_QUESTION = /\b(?:am\s+i\s+(?:moving|stationary|walking|running|traveling|travelling|in\s+(?:a\s+)?vehicle)|is\s+my\s+(?:device|phone)\s+moving|have\s+i\s+(?:moved|been\s+moving)|did\s+i\s+move|how\s+fast\s+am\s+i\s+(?:moving|going)|what(?:'s|\s+is)\s+my\s+(?:current\s+)?speed|my\s+(?:movement|speed)|which\s+direction\s+am\s+i\s+(?:facing|heading)|what\s+direction\s+am\s+i\s+facing|am\s+i\s+going\s+(?:somewhere|anywhere)|me\s+estoy\s+moviendo|estoy\s+en\s+movimiento|a\s+que\s+velocidad\s+voy|hacia\s+donde\s+estoy\s+mirando)\b/i;

function isLocationQuestion(content: string) {
  const normalized = content.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
  return LOCATION_QUESTION.test(normalized) || MOVEMENT_QUESTION.test(normalized);
}

const SUGGESTIONS = [
  "Help me turn a rough idea into a step-by-step plan.",
  "Explain a topic to me in simple words.",
  "Review the file I attach and tell me what to fix.",
  "What should I check before a day outdoors?"
];
const LIFE_SUGGESTIONS = [
  "I want to tell you about my background and what matters to me.",
  "My skills are … Help me think about how I could use them.",
  "I feel unsure about what to do next. Help me sort through it."
];

interface Turn {
  content: string;
  files: File[];
  conversationId?: string | null;
  research: boolean;
  coords: (Coordinates & {
    movementState: "moving" | "stationary" | "uncertain";
    movementSource: "location_speed" | "location_delta" | "unknown";
    speedKmh: number | null;
    headingDegrees: number | null;
    userConfirmed?: boolean;
  }) | null;
  responseLanguage: VoiceLanguage;
  researchMode?: "auto" | "search" | "extract";
  voice?: boolean;
  silentVoice?: boolean;
  onRealtimeResult?: (answer: string | null) => void;
  voiceUsesTool?: boolean;
  motion?: {
    motionSupported: boolean;
    activitySource: "motion_sensor" | "location_speed" | "unknown";
    deviceFormFactor: "mobile" | "tablet" | "desktop" | "unknown";
    activityState: "STATIONARY" | "HANDLING_OR_TILTING" | "WALKING" | "RUNNING" | "IN_VEHICLE" | "UNKNOWN";
    motionSignal: "uncertain" | "motion_detected" | "no_significant_motion";
    orientation: "flat" | "upright" | "tilted" | "unknown";
    headingDegrees: number | null;
    compassDirection: "N" | "NE" | "E" | "SE" | "S" | "SW" | "W" | "NW" | null;
    speedKmh: number | null;
    movementVariance: number | null;
    capturedAt: string;
  } | null;
  vision?: { ocrText: string; capturedAt: string } | null;
}

const VOICE_STATUS_LABEL: Record<VoiceAssistantStatus, string> = {
  idle: "Voice ready",
  listening: "Listening",
  transcribing: "Transcribing",
  thinking: "Thinking",
  using_tool: "Using a tool",
  speaking: "Speaking",
  interrupted: "Interrupted",
  unavailable: "Voice unavailable"
};

function motionTelemetryFor(
  device: ReturnType<typeof useDeviceLocation>,
  location?: Coordinates | null
): Turn["motion"] {
  if (!device.shareMotionTelemetry) return null;
  const reading = device.sensorReading;
  const age = reading ? Date.now() - Date.parse(reading.capturedAt) : Infinity;
  const readingIsFresh = Number.isFinite(age) && age >= -60_000 && age <= 4_000;
  const locationReading = location;
  const speedKmh = locationReading &&
      isLocationFresh(locationReading.timestamp) &&
      locationReading.accuracy <= 100 &&
      typeof locationReading.speed === "number" &&
      Number.isFinite(locationReading.speed) &&
      locationReading.speed >= 0 &&
      locationReading.speed <= 1000 / 3.6
    ? locationReading.speed * 3.6
    : null;
  const sensorReadingIsCurrent = device.motionSupported === true &&
    device.motionState === "active" &&
    Boolean(reading) &&
    readingIsFresh;
  const activitySource = sensorReadingIsCurrent
    ? "motion_sensor"
    : speedKmh !== null
      ? "location_speed"
      : "unknown";
  if (activitySource === "unknown" && device.motionSupported !== false) return null;
  const currentSensorReading = sensorReadingIsCurrent ? reading! : null;
  return {
    motionSupported: device.motionSupported === true,
    activitySource,
    deviceFormFactor: device.deviceFormFactor,
    activityState: activitySource === "unknown"
      ? "UNKNOWN"
      : estimateActivity(
          speedKmh ?? undefined,
          currentSensorReading,
          Date.now()
        ),
    motionSignal: currentSensorReading?.motionSignal ?? "uncertain",
    orientation: currentSensorReading?.orientation ?? "unknown",
    headingDegrees: currentSensorReading?.headingDegrees ?? null,
    compassDirection: currentSensorReading?.compassDirection ?? null,
    speedKmh,
    movementVariance: currentSensorReading?.movementVariance ?? null,
    capturedAt: sensorReadingIsCurrent
      ? currentSensorReading!.capturedAt
      : activitySource === "location_speed"
        ? locationReading!.timestamp
        : new Date().toISOString()
  };
}

function locationContextFor(location: LocationFix): NonNullable<Turn["coords"]> | null {
  if (!isLocationFresh(location.timestamp)) return null;
  const speedKmh = location.accuracy <= 100 && typeof location.speed === "number" &&
      Number.isFinite(location.speed) && location.speed >= 0 && location.speed <= 1000 / 3.6
    ? location.speed * 3.6
    : null;
  return {
    latitude: location.latitude,
    longitude: location.longitude,
    accuracy: location.accuracy,
    timestamp: location.timestamp,
    movementState: location.movementState,
    movementSource: location.movementSource,
    ...(location.userConfirmed ? { userConfirmed: true } : {}),
    speedKmh,
    headingDegrees: location.accuracy <= 100 && typeof location.speed === "number" &&
        location.speed >= 0.5 && typeof location.heading === "number" &&
        Number.isFinite(location.heading) && location.heading >= 0 && location.heading < 360
      ? location.heading
      : null
  };
}
const toUi = (m: Message): UiMessage => ({
  key: m.id,
  role: m.role === "assistant" ? "assistant" : "user",
  content: m.content,
  ...(m.sources?.length ? { meta: { text: m.content, sources: m.sources } } : {})
});
const consentRemembered = () => { try { return sessionStorage.getItem(CONSENT_KEY) === "1"; } catch { return false; } };

export default function Chat({ lifeGuide = false }: { lifeGuide?: boolean }) {
  const { id } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const lifeMode = lifeGuide;
  const toast = useToast();
  const { user } = useAuth();
  const lifeConversationKey = `dreamline.life.conversation.${user?.id ?? "unknown"}`;
  const draftKey = `dreamline.draft.${user?.id ?? "unknown"}.${id ?? "new"}`;
  const alwaysResearchPreferenceKey = `dreamline.research.always.${user?.id ?? "unknown"}`;
  const device = useDeviceLocation();
  const chats = useChats();
  const { prefs, set: setPrefs } = usePrefs();
  const { theme, setTheme } = useTheme();
  const { status, recheck } = useServiceStatus();

  const [threadConv, setThreadConv] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<UiMessage[]>([]);
  const [olderCursor, setOlderCursor] = useState<number | null>(null);
  const [loadingThread, setLoadingThread] = useState(false);
  const [threadError, setThreadError] = useState<string | null>(null);

  const [text, setText] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [cameraOpen, setCameraOpen] = useState(false);
  const [cameraVision, setCameraVision] = useState<{ file: File; ocrText: string; capturedAt: string } | null>(null);
  const [research, setResearch] = useState(false);
  const [alwaysResearch, setAlwaysResearch] = useState(false);
  const [alwaysResearchLoadedFor, setAlwaysResearchLoadedFor] = useState<string | null>(null);
  const persistentResearchEnabled = alwaysResearchLoadedFor === alwaysResearchPreferenceKey && alwaysResearch;
  const [researchMode, setResearchMode] = useState<"auto" | "search" | "extract">("auto");
  const [loadedDraftKey, setLoadedDraftKey] = useState<string | null>(null);
  const [shareLocation, setShareLocation] = useState(false);
  const [researchStatus, setResearchStatus] = useState<ResearchStatus | null>(null);
  const [sending, setSending] = useState(false);
  const [preparingSend, setPreparingSend] = useState(false);
  const [queuedCount, setQueuedCount] = useState(0);
  const [composerHidden, setComposerHidden] = useState(false);
  const composerTouchRef = useRef<{ x: number; y: number } | null>(null);
  const [speakingMessageKey, setSpeakingMessageKey] = useState<string | null>(null);
  const [voiceStatus, setVoiceStatus] = useState<VoiceAssistantStatus>("idle");
  const [liveVoiceEnabled, setLiveVoiceEnabled] = useState(false);
  const [confirmVoiceTracking, setConfirmVoiceTracking] = useState(false);
  const [startedHere, setStartedHere] = useState(false); // this view created the conversation, so keep the greeting on top

  const [pendingTurn, setPendingTurn] = useState<Turn | null>(null);
  const [auditOpen, setAuditOpen] = useState(false);
  const [planOpen, setPlanOpen] = useState(false);
  const [headMenu, setHeadMenu] = useState<HTMLElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [showJump, setShowJump] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const retryTimerRef = useRef<number | null>(null);
  const retryCancelRef = useRef<(() => void) | null>(null);
  const lastTurn = useRef<Turn | null>(null);
  const textRef = useRef(text);
  textRef.current = text;
  const filesRef = useRef(files);
  filesRef.current = files;
  const sendLockRef = useRef(false);
  const turnQueueRef = useRef<Turn[]>([]);
  const runningTurnRef = useRef(false);
  const turnGenerationRef = useRef(0);
  const conversationIdRef = useRef<string | undefined>(id);
  conversationIdRef.current = id;
  const lastPersistedMessageIdRef = useRef<string | null>(null);
  const justCreated = useRef<string | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const dragDepth = useRef(0);
  const speechUtterance = useRef<SpeechSynthesisUtterance | null>(null);

  function stopSpeaking() {
    const wasSpeaking = speechUtterance.current !== null || speakingMessageKey !== null;
    if (typeof window !== "undefined" && "speechSynthesis" in window) window.speechSynthesis.cancel();
    speechUtterance.current = null;
    setSpeakingMessageKey(null);
    setVoiceStatus(wasSpeaking ? "interrupted" : "idle");
  }

  function stopCurrentResponse() {
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
      const cancelRetry = retryCancelRef.current;
      retryCancelRef.current = null;
      cancelRetry?.();
      return;
    }
    abortRef.current?.abort();
  }

  function pauseSpeaking() {
    if (!("speechSynthesis" in window) || !speechUtterance.current) return;
    window.speechSynthesis.pause();
    setVoiceStatus("interrupted");
  }

  function continueSpeaking() {
    if (!("speechSynthesis" in window) || !speechUtterance.current) return;
    window.speechSynthesis.resume();
    setVoiceStatus("speaking");
  }

  function speakReply(content: string, messageKey: string) {
    if (!("speechSynthesis" in window) || typeof SpeechSynthesisUtterance === "undefined") {
      setVoiceStatus("unavailable");
      toast.error("Speech playback is not supported in this browser.");
      return;
    }
    const spokenText = content
      .replace(/```[\s\S]*?```/g, " Code block omitted. ")
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, "$1")
      .replace(/https?:\/\/\S+/g, "")
      .replace(/[#*_`~>|]/g, "")
      .replace(/\s+/g, " ")
      .trim();
    if (!spokenText) {
      setVoiceStatus("unavailable");
      toast.error("This reply does not contain text that can be read aloud.");
      return;
    }
    const utterance = new SpeechSynthesisUtterance(spokenText);
    const voice = window.speechSynthesis.getVoices().find((item) => item.voiceURI === prefs.voiceURI)
      ?? window.speechSynthesis.getVoices().find((item) => item.lang.toLowerCase().startsWith(prefs.voiceLanguage.slice(0, 2).toLowerCase()));
    if (voice) utterance.voice = voice;
    utterance.lang = voice?.lang ?? prefs.voiceLanguage;
    utterance.rate = prefs.voiceRate;
    utterance.pitch = prefs.voicePitch;
    utterance.volume = prefs.voiceVolume;
    utterance.onstart = () => {
      setSpeakingMessageKey(messageKey);
      setVoiceStatus("speaking");
    };
    utterance.onend = () => {
      if (speechUtterance.current === utterance) {
        speechUtterance.current = null;
        setSpeakingMessageKey(null);
        setVoiceStatus("idle");
      }
    };
    utterance.onerror = (event) => {
      if (speechUtterance.current !== utterance) return;
      speechUtterance.current = null;
      setSpeakingMessageKey(null);
      setVoiceStatus(event.error === "canceled" || event.error === "interrupted" ? "interrupted" : "unavailable");
      if (event.error !== "canceled" && event.error !== "interrupted") toast.error("Speech playback stopped unexpectedly.");
    };
    window.speechSynthesis.cancel();
    speechUtterance.current = utterance;
    setVoiceStatus("speaking");
    window.speechSynthesis.speak(utterance);
  }

  useEffect(() => () => {
    if ("speechSynthesis" in window) window.speechSynthesis.cancel();
  }, []);

  useEffect(() => { api<ResearchStatus>("/research/status").then(setResearchStatus).catch(() => setResearchStatus(null)); }, []);
  useEffect(() => {
    let active = true;
    void api<{ enabled: boolean }>("/voice/status")
      .then((result) => { if (active) setLiveVoiceEnabled(result.enabled === true); })
      .catch(() => { if (active) setLiveVoiceEnabled(false); });
    return () => { active = false; };
  }, []);
  useEffect(() => {
    try { setAlwaysResearch(localStorage.getItem(alwaysResearchPreferenceKey) === "true"); }
    catch { setAlwaysResearch(false); }
    setAlwaysResearchLoadedFor(alwaysResearchPreferenceKey);
  }, [alwaysResearchPreferenceKey]);
  useEffect(() => {
    if (alwaysResearchLoadedFor !== alwaysResearchPreferenceKey) return;
    try {
      if (alwaysResearch) localStorage.setItem(alwaysResearchPreferenceKey, "true");
      else localStorage.removeItem(alwaysResearchPreferenceKey);
    } catch { /* persistent research remains enabled for this session */ }
  }, [alwaysResearch, alwaysResearchLoadedFor, alwaysResearchPreferenceKey]);
  useEffect(() => {
    let draft: { text?: unknown; researchMode?: unknown } = {};
    try {
      const saved = localStorage.getItem(draftKey);
      if (saved) draft = JSON.parse(saved) as typeof draft;
    } catch { /* malformed or unavailable local storage */ }
    setText(typeof draft.text === "string" ? draft.text : "");
    setResearchMode(draft.researchMode === "search" || draft.researchMode === "extract" ? draft.researchMode : "auto");
    setLoadedDraftKey(draftKey);
  }, [draftKey]);
  useEffect(() => {
    if (loadedDraftKey !== draftKey) return;
    try {
      if (text) localStorage.setItem(draftKey, JSON.stringify({ text, researchMode }));
      else localStorage.removeItem(draftKey);
    } catch { /* storage blocked */ }
  }, [draftKey, loadedDraftKey, text, researchMode]);
  useEffect(() => {
    if (new URLSearchParams(location.search).get("life") === "1" && !lifeGuide) {
      navigate("/life", { replace: true });
      return;
    }
    if (!lifeGuide || id) return;
    try {
      const savedId = localStorage.getItem(lifeConversationKey);
      if (savedId) {
        void api<{ conversation: Conversation }>(`/conversations/${encodeURIComponent(savedId)}?limit=1`)
          .then(({ conversation }) => {
            if (conversation.kind === "life") {
              navigate(`/life/chat/${encodeURIComponent(savedId)}`, { replace: true });
            } else {
              localStorage.removeItem(lifeConversationKey);
            }
          })
          .catch((error) => {
            if (error instanceof ApiError && error.status === 404) {
              localStorage.removeItem(lifeConversationKey);
              return;
            }
            toast.error(error instanceof ApiError ? error.message : "Could not open your saved Life Guide conversation.");
          });
      }
    } catch { /* start a new Life Guide conversation when local storage is unavailable */ }
  }, [id, lifeConversationKey, lifeGuide, location.search, navigate, toast]);

  /* --------------------------------- open thread ------------------------------- */
  useEffect(() => {
    setThreadError(null);
    if (justCreated.current === id) { justCreated.current = null; return; }
    if (retryTimerRef.current !== null) window.clearTimeout(retryTimerRef.current);
    retryTimerRef.current = null;
    retryCancelRef.current = null;
    turnGenerationRef.current += 1;
    turnQueueRef.current = [];
    setQueuedCount(0);
    runningTurnRef.current = false;
    sendLockRef.current = false;
    setSending(false);
    setPreparingSend(false);
    setStartedHere(false);
    lastPersistedMessageIdRef.current = null;
    abortRef.current?.abort(); // leaving a thread mid-answer stops that answer
    setThreadConv(null);
    if (window.matchMedia("(pointer: fine)").matches) setTimeout(() => inputRef.current?.focus(), 0);
    if (!id) { setMessages([]); setOlderCursor(null); return; }
    const ctrl = new AbortController();
    setLoadingThread(true);
    api<{ conversation: Conversation; messages: Message[]; nextBefore: number | null }>(`/conversations/${id}?limit=100`, { signal: ctrl.signal })
      .then((d) => {
        if (d.conversation.kind === "life" && !lifeGuide) {
          navigate(`/life/chat/${id}`, { replace: true });
          return;
        }
        if (d.conversation.kind !== "life" && lifeGuide) {
          navigate(`/chat/${id}`, { replace: true });
          return;
        }
        setThreadConv(d.conversation);
        setMessages(d.messages.map(toUi));
        lastPersistedMessageIdRef.current = d.messages.at(-1)?.id ?? null;
        setOlderCursor(d.nextBefore);
        stick.current = true;
      })
      .catch((e) => { if ((e as Error).name !== "AbortError") setThreadError(e instanceof ApiError ? e.message : "Could not open this conversation."); })
      .finally(() => setLoadingThread(false));
    return () => ctrl.abort();
  }, [id, lifeGuide, navigate]);

  useEffect(() => () => {
    if (retryTimerRef.current !== null) window.clearTimeout(retryTimerRef.current);
    retryTimerRef.current = null;
    retryCancelRef.current = null;
    abortRef.current?.abort();
  }, []);

  async function loadOlder() {
    if (!id || olderCursor === null) return;
    try {
      const d = await api<{ messages: Message[]; nextBefore: number | null }>(`/conversations/${id}?limit=100&before=${olderCursor}`);
      setMessages((prev) => [...d.messages.map(toUi), ...prev]);
      setOlderCursor(d.nextBefore);
    } catch (e) { toast.error(e instanceof ApiError ? e.message : "Could not load earlier messages."); }
  }

  /* ---------------------------------- scrolling -------------------------------- */
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [messages]);
  function onScroll() {
    const el = scroller.current;
    if (!el) return;
    const near = el.scrollHeight - el.scrollTop - el.clientHeight < 120;
    stick.current = near;
    setShowJump(!near);
  }
  function jumpToEnd() {
    const el = scroller.current;
    if (el) { stick.current = true; el.scrollTo({ top: el.scrollHeight, behavior: "smooth" }); }
  }

  /* ---------------------------------- attachments ------------------------------ */
  async function captureCameraFrame() {
    if (Capacitor.isNativePlatform()) {
      try {
        const photo = await Camera.getPhoto({
          quality: 82,
          allowEditing: false,
          resultType: CameraResultType.Base64,
          source: CameraSource.Camera,
          correctOrientation: true
        });
        if (!photo.base64String) throw new Error("The native camera returned no image.");
        const bytes = atob(photo.base64String);
        const data = new Uint8Array(bytes.length);
        for (let index = 0; index < bytes.length; index++) data[index] = bytes.charCodeAt(index);
        const file = new File([data], `camera-${new Date().toISOString().replace(/[:.]/g, "-")}.jpg`, { type: "image/jpeg" });
        const capturedAt = new Date().toISOString();
        addFiles([file]);
        let ocrText = "";
        let ocrError: string | null = null;
        try {
          ocrText = await readEnglishTextOnDevice(file);
        } catch {
          ocrError = "On-device OCR could not finish; the captured image is still available for visual analysis.";
        }
        setCameraVision({ file, ocrText, capturedAt });
        if (ocrError) {
          toast.error(ocrError);
        } else {
          toast.info(ocrText ? "Camera frame captured; visible text was read on this device." : "Camera frame captured. Review it and send it for image analysis.");
        }
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Native camera access was not available.");
      }
      return;
    }
    setCameraOpen(true);
  }

  function onCameraCaptured(file: File, ocrText: string, capturedAt: string, ocrError?: string) {
    addFiles([file]);
    setCameraVision({ file, ocrText, capturedAt });
    if (ocrError) {
      toast.error(ocrError);
    } else {
      toast.info(ocrText ? "Camera frame captured; visible text was read on this device." : "Camera frame captured. Review it and send it for image analysis.");
    }
  }

  function addFiles(list: FileList | File[] | null) {
    if (!list || !list.length) return;
    const next = [...filesRef.current];
    for (const file of Array.from(list)) {
      const image = isImage(file);
      if (!image && !TEXT_EXT.has(fileExt(file.name))) { toast.error(`“${file.name}” is not supported. Use PNG, JPEG, WEBP or GIF images, or a text or source file. For a whole project, use “Audit a project”.`); continue; }
      if (file.size > MAX_FILE || (!image && file.size > MAX_TEXT_FILE)) { toast.error(`“${file.name}” is too large (${image ? "4 MiB" : "256 KiB"} maximum).`); continue; }
      if (next.length >= MAX_FILES) { toast.error("Attach at most four files per message."); break; }
      if (next.reduce((n, f) => n + f.size, file.size) > MAX_TOTAL) { toast.error("Attachments must total 10 MiB or less."); continue; }
      if (!next.some((f) => f.name === file.name && f.size === file.size)) next.push(file);
    }
    filesRef.current = next;
    setFiles(next);
    inputRef.current?.focus();
  }

  const hasFiles = (e: DragEvent) => Array.from(e.dataTransfer.types).includes("Files");
  const dnd = {
    onDragEnter: (e: DragEvent) => { if (hasFiles(e)) { e.preventDefault(); dragDepth.current++; setDragging(true); } },
    onDragOver: (e: DragEvent) => { if (hasFiles(e)) e.preventDefault(); },
    onDragLeave: (e: DragEvent) => { if (hasFiles(e) && --dragDepth.current <= 0) { dragDepth.current = 0; setDragging(false); } },
    onDrop: (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); dragDepth.current = 0; setDragging(false); addFiles(e.dataTransfer.files); }
  };

  async function runVoiceCommand(command: NonNullable<ReturnType<typeof matchVoiceCommand>>) {
    switch (command) {
      case "stop":
        stopSpeaking();
        stopCurrentResponse();
        setVoiceStatus("interrupted");
        return;
      case "pause":
        pauseSpeaking();
        return;
      case "continue":
        continueSpeaking();
        return;
      case "repeat": {
        const previous = [...messages].reverse().find((message) => message.role === "assistant" && !message.state && message.content.trim());
        if (previous) speakReply(previous.content, previous.key);
        else toast.info("There is no completed reply to repeat yet.");
        return;
      }
      case "slower":
        setPrefs({ voiceRate: Math.max(0.75, Number((prefs.voiceRate - 0.2).toFixed(2))) });
        toast.info(prefs.voiceRate <= 0.75 ? "Speech is already at its slowest setting." : "I’ll speak more slowly.");
        return;
      case "new_chat":
        stopSpeaking();
        navigate("/chat");
        return;
      case "open_chat":
        navigate("/chat");
        return;
      case "open_research":
        navigate("/research");
        return;
      case "open_nearby":
        navigate("/nearby");
        return;
      case "open_plans":
        navigate("/plans");
        return;
      case "open_settings":
        navigate("/settings");
        return;
      case "enable_research":
        if (researchStatus?.enabled) {
          setResearch(true);
          setResearchMode("auto");
          toast.info("Web research is enabled for the next message. Review it before sending.");
        } else {
          toast.error("Web research is not configured on this server.");
        }
        return;
      case "disable_research":
        setResearch(false);
        setResearchMode("auto");
        return;
      case "start_location_tracking":
        setConfirmVoiceTracking(true);
        return;
      case "stop_location_tracking":
        device.stopTracking();
        return;
      case "stop_sharing_location":
        setShareLocation(false);
        return;
      case "share_location": {
        const coords = await device.request();
        if (coords) {
          setShareLocation(true);
          toast.info("Your current location is ready to share with the next message.");
        } else {
          toast.error(device.error ?? "Could not get your location.");
        }
        return;
      }
      case "switch_english":
        setPrefs({ voiceLanguage: "en-US", voiceURI: "" });
        return;
      case "switch_spanish":
        setPrefs({ voiceLanguage: "es-ES", voiceURI: "" });
        return;
    }
  }

  function voiceIntent(content: string) {
    const normalized = content.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    const extraction = /\b(?:read|summari[sz]e|lee|resume)\b/i.test(normalized) &&
      /\b(?:this|the|esta|este|la|el)\s+(?:web\s?page|page|website|pagina|sitio\s+web)\b/i.test(normalized) &&
      /https:\/\/[^\s<>"'`]+/i.test(content);
    const explicitPlace = /\b(?:in|for|en|para)\s+(?:(?:the|el|la)\s+)?(?!(?:my|our|this|that|morning|afternoon|evening|night|today|tomorrow|here|near|area|location|city|town|zona|ubicacion|aqui)\b)[\p{L}][\p{L}'-]{2,}/iu.test(content);
    const weather = /\b(?:weather|temperature|tiempo|clima|temperatura)\b/i.test(normalized);
    const explicitSearch = /\b(?:search the web|search online|look up|research|latest news|latest information|current news|find the latest|search for the latest|busca(?:r)?\s+(?:en\s+)?(?:la\s+)?(?:web|internet)|busca(?:r)?\s+(?:las?\s+)?(?:ultimas?|recientes?)|investiga(?:r)?)\b/i.test(normalized);
    const freshRequest = /\b(?:today|right now|currently|current|latest|most recent|as of|live|real[-\s]time|up[-\s]to[-\s]date|hoy|ahora|actual|actualmente|ultimo|ultima|reciente)\b/i.test(normalized) &&
      /\b(?:who|what|when|where|how|tell me|find|quien|que|cuando|donde|como|dime|busca)\b/i.test(normalized);
    const webSearch = extraction || explicitSearch || freshRequest ||
      (weather && explicitPlace);
    const location = isLocationQuestion(content) ||
      /\b(?:nearby|nearest|closest|cercan[oa]s?|mas cercan[oa])\b/i.test(normalized) ||
      (weather && !explicitPlace);
    return { researchMode: extraction ? "extract" as const : webSearch ? "search" as const : undefined, location };
  }

  async function completeVoiceInput(
    content: string,
    autoSend: boolean,
    onRealtimeResult?: (answer: string | null) => void
  ): Promise<VoiceCompletionResult> {
    const command = matchVoiceCommand(content);
    if (command) {
      await runVoiceCommand(command);
      return "command";
    }

    const intent = voiceIntent(content);
    const asksResearch = Boolean(intent.researchMode);
    const researchEnabled = researchStatus?.enabled === true;
    const shouldResearch = research || persistentResearchEnabled || (asksResearch && researchEnabled);
    if (autoSend && asksResearch && !researchEnabled) {
      setText(content);
      toast.error("Web research is not configured; the transcript is available to send without live research.");
      return "keep";
    }
    const wantsLocation = shareLocation || device.alwaysShareLocation || intent.location;
    const coords = wantsLocation ? await device.request() : null;

    if (wantsLocation && !coords) {
      if (autoSend) setText(content);
      toast.error(device.error ?? "Allow location access to answer that local voice request.");
      return "keep";
    }

    if (!autoSend) {
      if (asksResearch && researchEnabled) {
        setResearch(true);
        setResearchMode(intent.researchMode ?? "auto");
        toast.info(intent.researchMode === "extract" ? "Website extraction is ready for the next message." : "Web research is ready for the next message.");
      } else if (asksResearch) {
        toast.error("Web research is not configured; the transcript is still available to send.");
      }
      if (intent.location && coords) {
        setShareLocation(true);
        toast.info("A fresh location is ready to share with this message.");
      }
      return "keep";
    }

    const turn: Turn = {
      content,
      files: [],
      research: shouldResearch,
      ...(shouldResearch && (persistentResearchEnabled || (research && researchMode === "search"))
        ? { researchMode: "search" as const }
        : shouldResearch && intent.researchMode ? { researchMode: intent.researchMode } : {}),
      coords: coords ? locationContextFor(coords) : null,
      responseLanguage: prefs.voiceLanguage,
      voice: true,
      silentVoice: Boolean(onRealtimeResult),
      onRealtimeResult,
      voiceUsesTool: Boolean(shouldResearch || intent.location),
      motion: motionTelemetryFor(device, coords)
    };
    if (!startTurn(turn)) return "keep";
    return "submitted";
  }

  async function handleLiveVoiceDelegation(
    transcript: string,
    _delegationId: string,
    sendResult: (content: string) => void
  ) {
    let resultSent = false;
    const deliver = (content: string) => {
      if (resultSent) return;
      resultSent = true;
      sendResult(content.slice(0, 2_000));
    };
    try {
      const result = await completeVoiceInput(transcript, true, (answer) => {
        deliver(answer || "I couldn't complete that response. Please try asking again.");
      });
      if (result === "command") {
        deliver("Done. I carried out that voice command.");
      } else if (result === "keep") {
        deliver("I couldn't complete that request. Please try again or continue in the text chat.");
      }
    } catch (error) {
      deliver(error instanceof Error ? error.message : "I couldn't complete that request. Please try again.");
    }
    if (!resultSent) setVoiceStatus("thinking");
  }

  /* ------------------------------------ sending -------------------------------- */
  async function requestSend() {
    if (sendLockRef.current || pendingTurn) return;
    const draftText = textRef.current;
    const draftFiles = filesRef.current;
    const content = draftText.trim();
    if (!content && !draftFiles.length) return;
    if (CAMERA_INSPECTION_QUESTION.test(content) && !draftFiles.some(isImage)) {
      toast.info("Capture a frame so I can inspect the scene or read the sign. Your message will remain here until you send it.");
      await captureCameraFrame();
      return;
    }
    if (new TextEncoder().encode(content).length > MAX_CONTENT_BYTES) { toast.error("That message is too long (32 KiB maximum)."); return; }
    const draft = { text: draftText, files: draftFiles, research, researchMode, shareLocation, cameraVision };
    sendLockRef.current = true;
    setPreparingSend(true);
    try {
      const locationQuestion = isLocationQuestion(content);
      const shouldShareLocation = shareLocation || device.alwaysShareLocation || locationQuestion;
      let sharedCoordinates: LocationFix | null = null;
      if (shouldShareLocation) {
        const currentLocation = device.coords && isLocationFresh(device.coords.timestamp) ? device.coords : null;
        sharedCoordinates = locationQuestion || !currentLocation
          ? await device.request()
          : currentLocation;
        if (!sharedCoordinates) {
          if (locationQuestion) {
            toast.error("Your location question was not sent because a fresh device fix is unavailable. Check location permission and device Location Services, then try again.");
            return;
          }
          toast.info("Your message will be sent without location because a current device fix is unavailable. The assistant may ask you to share one.");
        }
      }
      stopSpeaking();
      const turn: Turn = {
        content: content || "Please analyze the attached file(s).",
        files: draftFiles,
        conversationId: conversationIdRef.current ?? null,
        research: research || persistentResearchEnabled,
        ...(persistentResearchEnabled
          ? { researchMode: "search" as const }
          : research && researchMode !== "auto" ? { researchMode } : {}),
        coords: sharedCoordinates ? locationContextFor(sharedCoordinates) : null,
        motion: motionTelemetryFor(device, sharedCoordinates),
        ...(cameraVision && draftFiles.includes(cameraVision.file)
          ? { vision: { ocrText: cameraVision.ocrText, capturedAt: cameraVision.capturedAt } }
          : {}),
        responseLanguage: prefs.voiceLanguage
      };
      if (draftFiles.length && !consentRemembered()) { setPendingTurn(turn); return; }
      startTurn(turn, draft);
    } finally {
      sendLockRef.current = false;
      setPreparingSend(false);
    }
  }

  function startTurn(turn: Turn, draft?: {
    text: string;
    files: File[];
    research: boolean;
    researchMode: "auto" | "search" | "extract";
    shareLocation: boolean;
    cameraVision: typeof cameraVision;
  }) {
    if (runningTurnRef.current) {
      const queuedAttachmentBytes = turnQueueRef.current.reduce(
        (total, queued) => total + queued.files.reduce((size, file) => size + file.size, 0),
        0
      );
      const newAttachmentBytes = turn.files.reduce((size, file) => size + file.size, 0);
      if (turnQueueRef.current.length >= MAX_QUEUED_TURNS || queuedAttachmentBytes + newAttachmentBytes > MAX_QUEUED_ATTACHMENT_BYTES) {
        toast.error("The message queue is full. Wait for a reply before sending more.");
        return false;
      }
    }
    setPendingTurn(null);
    if (draft) {
      if (textRef.current === draft.text) {
        textRef.current = "";
        setText("");
      }
      filesRef.current = filesRef.current.filter((file) => !draft.files.includes(file));
      setFiles((current) => current.filter((file) => !draft.files.includes(file)));
      setResearch((current) => current === draft.research ? false : current);
      setResearchMode((current) => current === draft.researchMode ? "auto" : current);
      setShareLocation((current) => current === draft.shareLocation ? false : current);
      setCameraVision((current) => current === draft.cameraVision ? null : current);
    } else {
      textRef.current = "";
      setText("");
      filesRef.current = [];
      setFiles([]);
      setResearch(false);
      setResearchMode("auto");
      setShareLocation(false);
      setCameraVision(null);
    }
    if (turn.conversationId === undefined) turn.conversationId = conversationIdRef.current ?? null;
    if (runningTurnRef.current) {
      turnQueueRef.current.push(turn);
      setQueuedCount(turnQueueRef.current.length);
    } else {
      runningTurnRef.current = true;
      void runTurn(turn);
    }
    return true;
  }

  async function toggleAlwaysLocation() {
    if (device.alwaysShareLocation) {
      device.disableAlwaysShareLocation();
      return;
    }
    const coords = await device.request();
    if (coords) device.enableAlwaysShareLocation();
    else toast.error(device.error ?? "Could not enable continuous location sharing.");
  }

  async function toggleLocation() {
    if (shareLocation) { setShareLocation(false); return; }
    const coords = await device.request();
    if (coords) setShareLocation(true); else toast.error(device.error ?? "Could not get your location.");
  }

  async function runTurn(turn: Turn, retryKey?: string, retryAttempt = 0, retryUserKey?: string): Promise<TurnDone | null> {
    runningTurnRef.current = true;
    const turnGeneration = turnGenerationRef.current;
    const previousPersistedMessageId = lastPersistedMessageIdRef.current;
    stopSpeaking();
    const stamp = Date.now();
    const botKey = `a-${stamp}`;
    const userKey = `u-${stamp}`;
    const shown = turn.files.length ? `${turn.content}\n\n${turn.files.map((f) => `[Attached file: ${f.name}]`).join("\n\n")}` : turn.content;
    const failedIndex = retryKey ? messages.findIndex((message) => message.key === retryKey) : -1;
    const retryUser = retryUserKey
      ? { key: retryUserKey }
      : failedIndex > 0 && messages[failedIndex - 1].role === "user" ? messages[failedIndex - 1] : undefined;
    const userKeyToPersist = retryUser?.key ?? userKey;
    stick.current = true;
    setMessages((prev) => [
      ...(retryKey
        ? [...prev.filter((m) => m.key !== retryKey), ...(!retryUser ? [{ key: userKey, role: "user" as const, content: shown }] : [])]
        : [...prev, { key: userKey, role: "user" as const, content: shown }]),
      { key: botKey, role: "assistant", content: "", state: "streaming" }
    ]);
    lastTurn.current = turn;
    setSending(true);
    const voiceTurnActive = () => turn.voice === true;
    if (voiceTurnActive()) setVoiceStatus(turn.voiceUsesTool ? "using_tool" : "thinking");

    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const userTimeZone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    const patch = (fn: (m: UiMessage) => UiMessage) => setMessages((prev) => prev.map((m) => (m.key === botKey ? fn(m) : m)));
    let answer = "";
    let completedTurn: TurnDone | null = null;
    let automaticRetryTurn: Turn | null = null;
    let automaticRetryDelayMs = 500;

    try {
      let conversationId = turn.conversationId ?? conversationIdRef.current;
      if (!conversationId) {
        const created = await api<{ conversation: Conversation }>("/conversations", {
          method: "POST",
          body: lifeMode ? { title: "My Life Guide", kind: "life" } : {}
        });
        conversationId = created.conversation.id;
        conversationIdRef.current = conversationId;
        lastPersistedMessageIdRef.current = null;
        turn.conversationId = conversationId;
        if (lifeMode) {
          try { localStorage.setItem(lifeConversationKey, conversationId); }
          catch { /* the current Life Guide thread still works for this visit */ }
        }
        justCreated.current = conversationId;
        setStartedHere(true);
        chats.touch(created.conversation);
        navigate(lifeMode ? `/life/chat/${conversationId}` : `/chat/${conversationId}`, { replace: true });
      }

      let retryMessageId: string | undefined;
      if (retryKey) {
        const detail = await api<{ conversation: Conversation; messages: Message[] }>(`/conversations/${conversationId}?limit=100`);
        const lastMessage = detail.messages.at(-1);
        const previousMessage = detail.messages.at(-2);
        if (
          lastMessage?.role === "assistant" &&
          lastMessage.id !== previousPersistedMessageId &&
          previousMessage?.role === "user" &&
          previousMessage.content === shown
        ) {
          setMessages((prev) => prev.map((message) => {
            if (message.key === userKeyToPersist) return { ...message, key: previousMessage.id };
            if (message.key === botKey) return { ...message, key: lastMessage.id, content: lastMessage.content, state: undefined };
            return message;
          }));
          lastPersistedMessageIdRef.current = lastMessage.id;
          setThreadConv(detail.conversation);
          chats.touch(detail.conversation);
          turn.onRealtimeResult?.(lastMessage.content);
          turn.onRealtimeResult = undefined;
          return null;
        }
        if (lastMessage?.role === "user" && lastMessage.content === shown) retryMessageId = lastMessage.id;
      }

      let init;
      if (turn.files.length) {
        const form = new FormData();
        form.append("content", turn.content);
        form.append("confirmProviderProcessing", "true");
        if (retryMessageId) form.append("retryMessageId", retryMessageId);
        if (turn.research) form.append("research", "true");
        if (turn.research && turn.researchMode) form.append("researchMode", turn.researchMode);
        form.append("responseLanguage", turn.responseLanguage);
        form.append("userTimeZone", userTimeZone);
        if (turn.coords) form.append("locationContext", JSON.stringify(turn.coords));
        if (turn.motion) form.append("motion", JSON.stringify(turn.motion));
        if (turn.vision) form.append("vision", JSON.stringify(turn.vision));
        turn.files.forEach((f) => form.append("attachments", f, f.name));
        init = { method: "POST", form, signal: ctrl.signal };
      } else {
        init = { method: "POST", signal: ctrl.signal, body: {
          content: turn.content,
          ...(retryMessageId ? { retryMessageId } : {}),
          ...(turn.research ? { research: true } : {}),
          ...(turn.research && turn.researchMode ? { researchMode: turn.researchMode } : {}),
          responseLanguage: turn.responseLanguage,
          userTimeZone,
          ...(turn.coords ? { locationContext: turn.coords } : {}),
          ...(turn.motion ? { motion: turn.motion } : {}),
          ...(turn.vision ? { vision: turn.vision } : {})
        } };
      }

      const response = await apiStream(`/conversations/${conversationId}/stream`, init);
      if (response.status === 204) throw new ApiError("The assistant returned no response. Try again.", 204, "EMPTY");

      for await (const event of readSse(response)) {
        if (event.type === "text") {
          if (voiceTurnActive()) setVoiceStatus("thinking");
          answer += String(event.delta ?? "");
          patch((m) => ({ ...m, content: answer }));
        } else if (event.type === "tool_call") {
          if (voiceTurnActive()) setVoiceStatus("using_tool");
        } else if (event.type === "done") {
          const done = event.response as TurnDone;
          completedTurn = done;
          if (!answer && done.result?.text) answer = done.result.text;
          const visibleAnswer = done.result?.transient ? answer : done.assistantMessage?.content ?? answer;
          if (done.userMessage?.id) {
            setMessages((prev) => prev.map((m) => m.key === userKeyToPersist ? { ...m, key: done.userMessage.id } : m));
          }
          patch((m) => ({ ...m, key: done.assistantMessage?.id ?? m.key, content: visibleAnswer, state: undefined, meta: done.result }));
          if (done.assistantMessage?.id) lastPersistedMessageIdRef.current = done.assistantMessage.id;
          if (prefs.autoSpeak && !turn.silentVoice) {
            speakReply(visibleAnswer, done.assistantMessage?.id ?? botKey);
          }
          else if (voiceTurnActive()) setVoiceStatus("idle");
          chats.touch(done.conversation);
          if (done.conversation) setThreadConv(done.conversation);
        } else if (event.type === "error") {
          const err = event.error as { message?: string } | undefined;
          throw new ApiError(err?.message ?? "The response stream failed.", 500, "STREAM_ERROR");
        }
      }
      if (!completedTurn) {
        const detail = await api<{ conversation: Conversation; messages: Message[] }>(`/conversations/${conversationId}?limit=2`);
        const last = detail.messages.at(-1);
        const previous = detail.messages.at(-2);
        if (
          last?.role === "assistant" &&
          last.id !== previousPersistedMessageId &&
          previous?.role === "user" &&
          previous.content === shown
        ) {
          answer = last.content;
          setMessages((prev) => prev.map((message) => {
            if (message.key === userKeyToPersist) return { ...message, key: previous.id };
            if (message.key === botKey) return { ...message, key: last.id, content: last.content, state: undefined };
            return message;
          }));
          lastPersistedMessageIdRef.current = last.id;
          setThreadConv(detail.conversation);
          chats.touch(detail.conversation);
        } else if (retryAttempt === 0 && last?.role === "user" && last.content === shown) {
          automaticRetryTurn = turn;
          patch((m) => ({ ...m, state: "streaming", content: "The connection ended before the reply arrived. Retrying once…" }));
        } else {
          throw new ApiError(
            answer ? "The response stream ended early. Try again to get a complete reply." : "The response ended before the assistant replied.",
            502,
            "INCOMPLETE_STREAM"
          );
        }
      }
    } catch (e) {
      if ((e as Error).name === "AbortError") {
        patch((m) => ({ ...m, state: "stopped", content: answer || "Stopped." }));
        if (voiceTurnActive()) setVoiceStatus("interrupted");
      } else {
        let message = e instanceof ApiError ? e.message : "Something went wrong.";
        if (
          retryAttempt === 0 &&
          !answer &&
          Boolean(turn.conversationId) &&
          e instanceof ApiError &&
          e.status >= 500 &&
          e.code === "NO_SUITABLE_MODEL" &&
          !turn.vision &&
          turn.files.some(isImage)
        ) {
          patch((m) => ({ ...m, state: "streaming", content: "No image-capable model is available. Trying on-device text recognition…" }));
          const recognized: string[] = [];
          let ocrFailed = false;
          for (const file of turn.files.filter(isImage)) {
            try {
              const text = await readEnglishTextOnDevice(file);
              if (text) recognized.push(text);
            } catch {
              ocrFailed = true;
              break;
            }
          }
          const ocrText = recognized.join("\n").slice(0, 4000);
          if (ocrText) {
            automaticRetryTurn = { ...turn, vision: { ocrText, capturedAt: new Date().toISOString() } };
          } else if (/temporarily unavailable|try again shortly/i.test(message)) {
            automaticRetryTurn = turn;
            automaticRetryDelayMs = 2000;
          } else {
            message = `${message} ${ocrFailed
              ? "On-device text recognition also failed; try another image or a vision-capable model."
              : "No readable English text was found; on-device OCR reads English only, and visual analysis requires a vision-capable model."}`;
          }
        } else if (
          retryAttempt === 0 &&
          !answer &&
          Boolean(turn.conversationId) &&
          e instanceof ApiError &&
          (e.code === "NETWORK_ERROR" ||
            (e.status >= 500 && e.code !== "NO_SUITABLE_MODEL") ||
            (e.code === "NO_SUITABLE_MODEL" && /temporarily unavailable|try again shortly/i.test(message)))
        ) {
          automaticRetryTurn = turn;
          automaticRetryDelayMs = e.code === "NO_SUITABLE_MODEL" ? 2000 : 500;
        }

        if (automaticRetryTurn) {
          patch((m) => ({ ...m, state: "streaming", content: automaticRetryTurn?.vision
            ? "Retrying with text recognized from your image…"
            : "The response failed before it started. Retrying once…" }));
        } else {
          patch((m) => ({ ...m, state: "error", content: answer ? `${answer}\n\n(Response interrupted: ${message})` : message }));
          if (voiceTurnActive()) setVoiceStatus("unavailable");
          if (!answer) toast.error(message);
          void recheck();
        }
      }
    } finally {
      if (abortRef.current === ctrl) abortRef.current = null;
      if (turnGeneration !== turnGenerationRef.current) return null;
      if (ctrl.signal.aborted && automaticRetryTurn) {
        automaticRetryTurn = null;
        patch((m) => ({ ...m, state: "stopped", content: answer || "Stopped." }));
        if (voiceTurnActive()) setVoiceStatus("interrupted");
      }
      if (automaticRetryTurn) {
        retryCancelRef.current = () => {
          patch((m) => ({ ...m, state: "stopped", content: answer || "Stopped." }));
          if (voiceTurnActive()) setVoiceStatus("interrupted");
          turn.onRealtimeResult?.(answer || null);
          turn.onRealtimeResult = undefined;
          const nextTurn = turnQueueRef.current.shift();
          setQueuedCount(turnQueueRef.current.length);
          if (nextTurn) {
            void runTurn(nextTurn);
          } else {
            runningTurnRef.current = false;
            setSending(false);
            inputRef.current?.focus();
          }
        };
        retryTimerRef.current = window.setTimeout(() => {
          retryTimerRef.current = null;
          retryCancelRef.current = null;
          if (turnGeneration === turnGenerationRef.current) {
            void runTurn(automaticRetryTurn!, botKey, retryAttempt + 1, userKeyToPersist);
          }
        }, automaticRetryDelayMs);
      } else {
        const nextTurn = turnQueueRef.current.shift();
        setQueuedCount(turnQueueRef.current.length);
        if (nextTurn) {
          void runTurn(nextTurn);
        } else {
          runningTurnRef.current = false;
          setSending(false);
          inputRef.current?.focus();
        }
      }
    }
    if (!automaticRetryTurn && turn.onRealtimeResult) {
      turn.onRealtimeResult(answer || completedTurn?.assistantMessage?.content || null);
      turn.onRealtimeResult = undefined;
    }
    return completedTurn;
  }

  async function editMessage(messageId: string, content: string) {
    if (sending || !id) return;
    try {
      const { message } = await api<{ message: Message }>(`/conversations/${id}/messages/${messageId}`, {
        method: "PATCH",
        body: { content }
      });
      setMessages((prev) => prev.map((item) => item.key === messageId ? { ...item, content: message.content } : item));
      toast.success("Message updated.");
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : "Could not update that message.");
    }
  }

  async function deleteMessage(messageId: string) {
    if (!id) return;
    try {
      await api(`/conversations/${id}/messages/${messageId}`, { method: "DELETE" });
      setMessages((prev) => prev.filter((item) => item.key !== messageId));
      toast.success("Message deleted.");
    } catch (error) {
      toast.error(error instanceof ApiError ? error.message : "Could not delete that message.");
    }
  }

  function dismissMessage(key: string) { setMessages((prev) => prev.filter((m) => m.key !== key)); }

  function exportChat() {
    const title = threadConv?.title ?? "Conversation";
    const body = messages.filter((m) => m.content).map((m) => {
      const { text: t, names } = m.role === "user" ? splitAttachments(m.content) : { text: m.content, names: [] as string[] };
      return `**${m.role === "user" ? "You" : "DreamLine AI"}**\n\n${t}${names.length ? `\n\n_Attached: ${names.join(", ")}_` : ""}`;
    }).join("\n\n---\n\n");
    downloadText(`${slugify(title)}.md`, `# ${title}\n\n${body}\n`);
  }

  const active = chats.conversations.find((c) => c.id === id) ?? threadConv;
  const showGreeting = !id || startedHere;
  const fresh = showGreeting && messages.length === 0;
  const lastKey = messages.at(-1)?.key;
  const dark = theme === "dark" || (theme === "system" && typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: dark)").matches);

  const composer = (
    <Composer
      text={text} setText={(value) => { textRef.current = value; setText(value); }} files={files} onAddFiles={addFiles} onRemoveFile={(f) => {
        filesRef.current = filesRef.current.filter((item) => item !== f);
        setFiles((current) => current.filter((item) => item !== f));
        setCameraVision((current) => current?.file === f ? null : current);
      }}
      research={research} setResearch={setResearch} canResearch={researchStatus?.enabled === true}
      alwaysResearch={persistentResearchEnabled} alwaysResearchReady={alwaysResearchLoadedFor === alwaysResearchPreferenceKey} setAlwaysResearch={setAlwaysResearch}
      location={shareLocation} locating={device.loading} toggleLocation={() => void toggleLocation()}
      alwaysLocation={device.alwaysShareLocation} toggleAlwaysLocation={() => void toggleAlwaysLocation()}
      speechLanguage={prefs.voiceLanguage} recognitionMode={prefs.recognitionMode} autoSendVoice={prefs.autoSendVoice}
      liveVoiceEnabled={liveVoiceEnabled} bargeIn={prefs.bargeIn} speaking={speakingMessageKey !== null}
      onVoiceStart={stopSpeaking} onVoiceComplete={completeVoiceInput} onVoiceState={setVoiceStatus}
      onLiveVoiceDelegation={handleLiveVoiceDelegation}
      onToggleVoiceResponses={() => {
        const enabled = !prefs.autoSpeak;
        if (!enabled) stopSpeaking();
        setPrefs({ autoSpeak: enabled });
      }}
      sending={sending} preparingSend={preparingSend} queuedCount={queuedCount} onSend={requestSend} onStop={stopCurrentResponse} inputRef={inputRef}
      maxInputBytes={MAX_CONTENT_BYTES}
      onNewPlan={() => setPlanOpen(true)} onAudit={() => setAuditOpen(true)} onGenerateImage={() => navigate("/images")} onReadPage={() => navigate("/research")}
      onCaptureCamera={() => void captureCameraFrame()}
      placeholder={fresh
        ? lifeMode ? "Tell me about yourself, your day, or what’s on your mind…" : "Ask me anything…"
        : undefined}
    />
  );

  return (
    <div className="chat" {...dnd}>
      {dragging && <div className="drop-overlay"><FileUp size={30} /><strong>Drop to attach</strong><span>Images and text or source files, up to four per message</span></div>}

      <div className="thread-head">
        <div className="thread-id">
          <h1 className="thread-title">
            {lifeMode
              ? "My Life Guide"
              : id && active
              ? <button className="title-btn" onClick={() => chats.askRename(active)} title="Rename this chat">{active.title}</button>
              : "New chat"}
          </h1>
          <span className={`status-pill ${status}`} title="Conversation database readiness only; this does not report AI-provider or web-search availability."><i aria-hidden />{STATUS_LABEL[status]}</span>
        </div>
        <div className="row">
          <button className="icon-btn" onClick={() => setTheme(dark ? "light" : "dark")} aria-label={dark ? "Switch to light theme" : "Switch to dark theme"} title={dark ? "Light theme" : "Dark theme"}>
            {dark ? <Sun size={18} /> : <Moon size={18} />}
          </button>
          {id && (
            <button className="icon-btn" onClick={(e) => setHeadMenu(headMenu ? null : e.currentTarget)} aria-label="Conversation options" aria-haspopup="menu"><MoreHorizontal size={19} /></button>
          )}
        </div>
      </div>
      {lifeMode && (
        <details className="life-guide-notice">
          <summary><strong>Private Life Guide</strong><span> · Messages saved automatically</span></summary>
          <p>Talk naturally about your life, faith, skills, experiences, values, and plans. These messages are saved to My Life and used to personalize future guidance. Avoid passwords, payment details, and secret keys. Relevant saved details are sent to the configured AI provider when you chat.</p>
          <Link className="link" to="/life/memories">Manage saved memories</Link>
        </details>
      )}
      {headMenu && active && (
        <Menu anchor={headMenu} onClose={() => setHeadMenu(null)} align="end">
          <MenuItem icon={<Pencil size={16} />} onClick={() => { chats.askRename(active); setHeadMenu(null); }}>Rename</MenuItem>
          <MenuItem icon={<Download size={16} />} onClick={() => { exportChat(); setHeadMenu(null); }}>Export as Markdown</MenuItem>
          <MenuSep />
          <MenuItem icon={<Trash2 size={16} />} danger onClick={() => { chats.askDelete(active); setHeadMenu(null); }}>Delete</MenuItem>
        </Menu>
      )}

      <div className="messages" ref={scroller} onScroll={onScroll}>
        {loadingThread && <div className="center pad"><Spinner label="Opening conversation" /></div>}
        {threadError && <Notice tone="error">{threadError}</Notice>}
        {olderCursor !== null && <button className="btn ghost sm center-btn" onClick={() => void loadOlder()}>Load earlier messages</button>}
        <div className="message-col">
          {showGreeting && (
            <Standby name={firstName(user?.displayName ?? "there")} status={status}
              suggestions={fresh && prefs.showSuggestions ? lifeMode ? LIFE_SUGGESTIONS : SUGGESTIONS : []}
              onPick={(s) => { setText(s); inputRef.current?.focus(); }} />
          )}
          {messages.map((m) => (
            <MessageView key={m.key} message={m}
              onEdit={sending || m.key.startsWith("u-") ? undefined : (content) => void editMessage(m.key, content)}
              onDelete={sending || m.key.startsWith("u-") ? undefined : () => void deleteMessage(m.key)}
              onRetry={m.key === lastKey && !sending && lastTurn.current ? () => void runTurn(lastTurn.current!, m.key) : undefined}
              onDismiss={m.key === lastKey && !sending ? () => dismissMessage(m.key) : undefined}
              onSpeak={() => speakReply(m.content, m.key)}
              onStopSpeaking={stopSpeaking}
              speaking={speakingMessageKey === m.key} />
          ))}
        </div>
      </div>
      <div className="composer-wrap">
        <div className={`voice-status ${voiceStatus}`} role="status" aria-live="polite">
          <span aria-hidden />
          <strong>{VOICE_STATUS_LABEL[voiceStatus]}</strong>
          {voiceStatus === "idle" && (
            <span className="muted">
              {liveVoiceEnabled
                ? "Use the voice-wave button for a real-time audio conversation; the mic button is for dictation."
                : "Real-time voice is unavailable until OPENAI_LIVE_API_KEY is configured on the backend; the mic button remains available for dictation."}
            </span>
          )}
        </div>
        {speakingMessageKey && <p className="small muted" role="status">Speaking reply… <button className="link" onClick={stopSpeaking}>Stop speaking</button></p>}
        {showJump && <button className="jump" onClick={jumpToEnd} aria-label="Scroll to latest"><ArrowDown size={16} /></button>}
        {composerHidden ? (
          <button
            type="button"
            className="composer-restore"
            onClick={() => setComposerHidden(false)}
            onTouchStart={(e) => { composerTouchRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }}
            onTouchEnd={(e) => {
              const start = composerTouchRef.current;
              composerTouchRef.current = null;
              if (!start) return;
              const touch = e.changedTouches[0];
              if (start.y - touch.clientY > 40) setComposerHidden(false);
            }}
            aria-label="Show message box"
            title="Show message box"
          >
            <ChevronUp size={16} /> Show message box
          </button>
        ) : (
          <>
            <button
              type="button"
              className="composer-handle"
              onClick={() => setComposerHidden(true)}
              onTouchStart={(e) => { composerTouchRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }}
              onTouchEnd={(e) => {
                const start = composerTouchRef.current;
                composerTouchRef.current = null;
                if (!start) return;
                const touch = e.changedTouches[0];
                if (touch.clientY - start.y > 40) setComposerHidden(true);
              }}
              aria-label="Hide message box to read full page"
              title="Swipe down or tap to hide the message box and read full page"
            >
              <span className="composer-handle-pill" aria-hidden />
              <ChevronDown size={14} />
            </button>
            {composer}
          </>
        )}
      </div>

      {pendingTurn && <FileConsent files={pendingTurn.files} onCancel={() => setPendingTurn(null)}
        onConfirm={(remember) => { if (remember) { try { sessionStorage.setItem(CONSENT_KEY, "1"); } catch { /* storage blocked */ } } startTurn(pendingTurn); }} />}
      {cameraOpen && <CameraInspect onClose={() => setCameraOpen(false)} onCaptured={onCameraCaptured} />}
      {confirmVoiceTracking && (
        <ConfirmDialog title="Start location tracking?" confirmLabel="Start tracking" onCancel={() => setConfirmVoiceTracking(false)}
          onConfirm={() => { setConfirmVoiceTracking(false); device.startTracking(); }}>
          <p>Tracking uses browser location while this tab is visible, pauses when hidden, and keeps a bounded history in this tab only. You can stop it at any time.</p>
        </ConfirmDialog>
      )}
      {auditOpen && <Modal title="Audit a project" wide onClose={() => setAuditOpen(false)}><AuditFlow /></Modal>}
      {planOpen && <PlanForm initial={null} onClose={() => setPlanOpen(false)} onSaved={() => { setPlanOpen(false); toast.success("Plan added. The assistant will use it as context until it’s completed."); }} />}
    </div>
  );
}

/** The assistant's opening message in a new chat. It lives only in the browser and is not saved to the conversation. */
function Standby({ name, status, suggestions, onPick }: { name: string; status: ServiceStatus; suggestions: string[]; onPick: (s: string) => void }) {
  const offline = status === "offline";
  return (
    <article className="msg assistant standby">
      <span className="msg-avatar" aria-hidden><Logo size={26} /></span>
      <div className="msg-main">
        <div className="bubble">
          <div className="md">
            {offline
              ? <p><strong>{greeting()}, {name}.</strong> I can’t reach the server right now. Check that the backend is running and your connection is working; I’ll be ready as soon as it is.</p>
              : <p><strong>{greeting()}, {name}.</strong> I’m here and ready. Ask me anything, or tap <strong>+</strong> to add a file, image or project, or to turn on web research.</p>}
          </div>
        </div>
        {suggestions.length > 0 && (
          <div className="suggestions">
            {suggestions.map((s) => <button key={s} className="suggestion" onClick={() => onPick(s)}>{s}</button>)}
          </div>
        )}
      </div>
    </article>
  );
}

function FileConsent({ files, onConfirm, onCancel }: { files: File[]; onConfirm: (remember: boolean) => void; onCancel: () => void }) {
  const [remember, setRemember] = useState(false);
  return (
    <ConfirmDialog title="Send files to the AI provider?" confirmLabel="Send" onConfirm={() => onConfirm(remember)} onCancel={onCancel}>
      <p>The provider will receive the contents of:</p>
      <ul className="plain-list">{files.map((f) => <li key={f.name + f.size}>{f.name}{IMAGE_EXT.has(fileExt(f.name)) ? " (image)" : ""}</li>)}</ul>
      <p className="muted small">Only the file names are saved in your conversation history.</p>
      <label className="check"><input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} /><span>Don’t ask again in this browser tab</span></label>
    </ConfirmDialog>
  );
}
