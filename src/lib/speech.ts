export type RecognitionMode = "browser" | "local";
export type VoiceAssistantStatus =
  | "idle"
  | "listening"
  | "transcribing"
  | "thinking"
  | "using_tool"
  | "speaking"
  | "interrupted"
  | "unavailable";
export type OnDeviceSpeechAvailability = "unsupported" | "available" | "downloadable" | "downloading" | "unavailable" | "error";

export interface SpeechRecognitionAlternativeLike { transcript: string }
export interface SpeechRecognitionResultLike { 0: SpeechRecognitionAlternativeLike; isFinal: boolean }
export interface SpeechRecognitionEventLike { results: ArrayLike<SpeechRecognitionResultLike>; resultIndex: number }
export interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  processLocally?: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onstart?: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

interface OnDeviceSpeechOptions {
  langs: string[];
  quality: "dictation";
  processLocally?: boolean;
}
interface SpeechRecognitionConstructor {
  new (): SpeechRecognitionLike;
  prototype: SpeechRecognitionLike;
  available?: (options: OnDeviceSpeechOptions) => Promise<string>;
  install?: (options: OnDeviceSpeechOptions) => Promise<boolean>;
}

function recognitionConstructor(): SpeechRecognitionConstructor | undefined {
  if (typeof window === "undefined") return undefined;
  const browser = window as Window & {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}

export function createSpeechRecognition(mode: RecognitionMode): SpeechRecognitionLike {
  const Recognition = recognitionConstructor();
  if (!Recognition) {
    throw new Error("Speech recognition is not available in this browser. Try a supported browser or your device's keyboard dictation.");
  }
  const recognition = new Recognition();
  if (mode === "local") {
    if (!("processLocally" in recognition)) {
      throw new Error("On-device speech is not supported in this browser. To try voice here, change Speech recognition processing to Browser service in Settings; browser speech recognition may process audio remotely.");
    }
    recognition.processLocally = true;
  }
  return recognition;
}

export async function checkOnDeviceSpeech(language: string): Promise<{ availability: OnDeviceSpeechAvailability; message?: string }> {
  const Recognition = recognitionConstructor();
  if (!Recognition?.available || !Recognition.install || !("processLocally" in Recognition.prototype)) {
    return { availability: "unsupported", message: "This browser does not expose on-device speech recognition." };
  }
  try {
    const result = await Recognition.available({ langs: [language], quality: "dictation", processLocally: true });
    if (result === "available" || result === "downloadable" || result === "downloading" || result === "unavailable") {
      return { availability: result };
    }
    return { availability: "unavailable", message: "The browser did not confirm on-device language support." };
  } catch (error) {
    return {
      availability: "error",
      message: error instanceof Error ? error.message : "Could not check on-device speech availability."
    };
  }
}

export async function installOnDeviceSpeech(language: string): Promise<boolean> {
  const Recognition = recognitionConstructor();
  if (!Recognition?.install || !("processLocally" in Recognition.prototype)) {
    throw new Error("On-device speech language packs are not supported in this browser.");
  }
  return Recognition.install({ langs: [language], quality: "dictation", processLocally: true });
}
