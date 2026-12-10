export type VoiceCommandId =
  | "stop"
  | "pause"
  | "continue"
  | "repeat"
  | "slower"
  | "new_chat"
  | "open_chat"
  | "open_research"
  | "open_nearby"
  | "open_plans"
  | "open_settings"
  | "enable_research"
  | "disable_research"
  | "start_location_tracking"
  | "stop_location_tracking"
  | "stop_sharing_location"
  | "share_location"
  | "switch_english"
  | "switch_spanish";

export const VOICE_ACTIONS: ReadonlyArray<{ id: VoiceCommandId; phrases: readonly string[] }> = [
  { id: "stop", phrases: ["stop", "stop speaking", "stop talking", "be quiet", "cancel response", "para", "detente", "deja de hablar", "silencio"] },
  { id: "pause", phrases: ["wait", "pause", "pause speaking", "espera", "pausa"] },
  { id: "continue", phrases: ["continue", "resume", "continue speaking", "resume speaking", "continua", "sigue", "continua hablando"] },
  { id: "repeat", phrases: ["repeat that", "repeat the last answer", "say that again", "read that again", "repite eso", "repite la ultima respuesta", "dilo otra vez"] },
  { id: "slower", phrases: ["speak slower", "speak more slowly", "slow down", "habla mas despacio", "mas despacio"] },
  { id: "new_chat", phrases: ["new conversation", "start a new conversation", "new chat", "nueva conversacion", "nueva charla"] },
  { id: "open_chat", phrases: ["open chat", "go to chat", "abre el chat", "abre chat"] },
  { id: "open_research", phrases: ["open research", "go to research", "abre investigacion"] },
  { id: "open_nearby", phrases: ["open nearby", "open nearby places", "go to nearby", "abre lugares cercanos"] },
  { id: "open_plans", phrases: ["open plans", "open my plans", "go to plans"] },
  { id: "open_settings", phrases: ["open settings", "open voice settings", "go to settings", "abre ajustes", "abre configuracion"] },
  { id: "enable_research", phrases: ["enable web research", "turn on web research", "search the web next time", "activa la investigacion web"] },
  { id: "disable_research", phrases: ["disable web research", "turn off web research", "desactiva la investigacion web"] },
  { id: "start_location_tracking", phrases: ["start location tracking", "turn on location tracking", "activa el seguimiento de ubicacion"] },
  { id: "stop_location_tracking", phrases: ["stop location tracking", "turn off location tracking", "deten el seguimiento de ubicacion"] },
  { id: "stop_sharing_location", phrases: ["stop sharing my location", "stop sharing location", "deja de compartir mi ubicacion"] },
  { id: "share_location", phrases: ["share my location", "share my location for this message", "comparte mi ubicacion"] },
  { id: "switch_english", phrases: ["switch to english", "change to english"] },
  { id: "switch_spanish", phrases: ["switch to spanish", "change to spanish", "habla español"] }
];

function normalizeCommand(text: string) {
  return text.trim().toLocaleLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[.!?,;:¿¡]+/g, "").replace(/\s+/g, " ");
}

export function matchVoiceCommand(text: string): VoiceCommandId | null {
  const normalized = normalizeCommand(text);
  if (!normalized) return null;
  return VOICE_ACTIONS.find((action) => action.phrases.some((phrase) => normalizeCommand(phrase) === normalized))?.id ?? null;
}
