export interface User { id: string; email: string; displayName: string; role: string; createdAt: string }
export interface AuthResult { user: User; accessToken: string }

export interface Conversation {
  id: string; title: string; messageCount: number;
  kind?: "general" | "life";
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
export type LifeMemoryCategory = "profile" | "social" | "value" | "preference" | "experience" | "health" | "hygiene" | "activity" | "purchase" | "ledger" | "milestone" | "dream" | "goal" | "plan" | "reflection";
export interface LifeMemory {
  id: string;
  title: string;
  content: string;
  category: LifeMemoryCategory;
  occurredAt: string | null;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface ResearchStatus {
  enabled: boolean; provider: string | null; websiteExtractionEnabled: boolean;
  deepResearchEnabled: boolean; deepResearchProvider: string | null;
  providers?: { id: string; name: string; configured: boolean }[];
  deepResearchProviders?: { id: string; name: string; type: "deep" | "search"; configured: boolean }[];
}
export interface PlaceResearchResult {
  query: string;
  searchedAt: string;
  partial: boolean;
  providers: { id: string; name: string; status: "searched" | "failed"; resultCount: number; errorCode?: string }[];
  pageReads: { attempted: number; succeeded: number; provider: string | null };
  sources: (Source & { content: string; pageRead?: boolean })[];
}
export interface JobOpportunity {
  title: string;
  employer: string | null;
  location: string | null;
  requestedLocation: string;
  recruitingStatus: "open_claimed" | "closed_claimed" | "unverified";
  recruitingEvidence: string | null;
  deadline: string | null;
  deadlineAt: string | null;
  deadlinePassed: boolean;
  salary: string | null;
  contacts: { emails: string[]; phones: string[] };
  excerpt: string;
  source: { title: string; url: string; provider: string; pageRead: boolean; freshness: "recent" | "undated" | "older" | "stale"; publishedAt?: string };
}
export interface JobSearchResult {
  role: string;
  location: string;
  searchedAt: string;
  pageReads: { attempted: number; succeeded: number; provider: string | null };
  opportunities: JobOpportunity[];
  providers: { id: string; name: string; status: "searched" | "failed"; resultCount: number; errorCode?: string }[];
  notice: string;
}
export type TaskStatus = "submitting" | "pending" | "in_progress" | "completed" | "failed";
export interface ResearchTask {
  id: string; input: string; model: "mini" | "pro"; status: TaskStatus; createdAt: string; updatedAt: string;
  report?: string; sources?: Source[]; providers?: { id: string; name: string; status: "searched" | "failed"; resultCount: number; errorCode?: string }[];
  usageCredits?: number; errorCode?: string;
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
  userConfirmed?: boolean;
  plusCode?: string;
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
  plusCode?: string;
  countryCode?: string;
  providerMatches?: { provider: string; label: string; attribution: string; attributionUrl: string }[];
  ignoredProviders?: string[];
  locality?: string;
  administrativeArea?: string;
  street?: string;
  houseNumber?: string;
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
