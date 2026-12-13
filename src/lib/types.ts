export interface User { id: string; email: string; displayName: string; role: string; createdAt: string }
export interface AuthResult { user: User; accessToken: string }

export interface Conversation {
  id: string; title: string; messageCount: number;
  createdAt: string; updatedAt: string; lastMessageAt?: string | null;
  archived?: boolean; pinned?: boolean;
}
export interface Message { id: string; role: "user" | "assistant" | "system"; content: string; sequence: number; createdAt: string; sources?: Source[] }
export interface Source { title: string; url: string; domain?: string; publishedAt?: string; provider?: string; retrievedAt?: string }
export interface ModelInfo { ref: string; providerId: string; id: string; displayName?: string }
export interface TurnResult {
  text: string; sources?: Source[]; model?: ModelInfo;
  transient?: boolean;
  routing?: { fallbackUsed?: boolean }; latencyMs?: number;
}
export interface TurnDone {
  conversation: Conversation | null; userMessage: Message; assistantMessage: Message; result: TurnResult;
}

export type ActivityStatus = "planned" | "in_progress" | "paused" | "completed";
export interface Activity { id: string; title: string; notes: string; status: ActivityStatus; createdAt: string; updatedAt: string }

export interface ResearchStatus {
  enabled: boolean; provider: string | null; websiteExtractionEnabled: boolean;
  deepResearchEnabled: boolean; deepResearchProvider: string | null;
}
export type TaskStatus = "submitting" | "pending" | "in_progress" | "completed" | "failed";
export interface ResearchTask {
  id: string; input: string; model: "mini" | "pro"; status: TaskStatus; createdAt: string; updatedAt: string;
  report?: string; sources?: Source[]; usageCredits?: number; errorCode?: string;
}
export interface Extraction {
  provider: string; content: string; truncated: boolean; extractedAt: string; trustNotice: string;
  source: { url: string; title: string | null; description: string | null; publishedAt?: string };
}

export interface Coordinates {
  latitude: number;
  longitude: number;
  accuracy: number;
  timestamp: string;
  altitude?: number;
  heading?: number;
  speed?: number;
}
export interface Weather {
  location: string; countryCode: string | null; observedAt: string; condition: string;
  temperatureC: number; feelsLikeC: number; humidityPercent: number; windSpeedMetersPerSecond: number;
  provider?: string; attribution?: string;
}
export interface Forecast {
  location: string | null; countryCode: string | null;
  periods: { at: string; condition: string; temperatureC: number }[];
  provider?: string; attribution?: string;
}
export interface Place {
  name: string; category: string; distanceMeters: number; coordinates: { latitude: number; longitude: number };
  provider?: string; providers?: string[];
  openStreetMapUrl?: string; googleMapsUri?: string; directionsUrl: string; address?: string; phone?: string; website?: string; openingHours?: string;
}
export interface Nearby {
  provider?: "google_places" | "openstreetmap" | "geoapify" | "locationiq" | "tomtom";
  providers?: { id: string; attribution: string; attributionUrl: string }[];
  unavailableProviders?: string[];
  category: string; radiusMeters: number; results: Place[]; attribution: string; attributionUrl: string; retrievedAt?: string;
}
export interface Geocode {
  label: string;
  precision: "area" | "address";
  providerMatches?: { provider: string; label: string; attribution: string; attributionUrl: string }[];
  locality?: string;
  administrativeArea?: string;
  street?: string;
  neighbourhood?: string;
  region?: string;
  country?: string;
  attribution: string;
  attributionUrl: string;
}
export interface GeneratedImage {
  image: { data?: string; url?: string; mimeType?: string };
  model?: ModelInfo; latencyMs?: number;
}
