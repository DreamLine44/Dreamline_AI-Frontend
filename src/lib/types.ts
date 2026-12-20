export interface User { id: string; email: string; displayName: string; role: string; createdAt: string }
export interface AuthResult { user: User; accessToken: string }

export interface Conversation {
  id: string; title: string; messageCount: number;
  kind?: "general" | "life";
  createdAt: string; updatedAt: string; lastMessageAt?: string | null;
  archived?: boolean; pinned?: boolean;
}
export interface Message { id: string; role: "user" | "assistant" | "system"; content: string; sequence: number; createdAt: string; sources?: Source[] }
export interface Source { title: string; url: string; domain?: string; publishedAt?: string; retrievedAt?: string }
export interface TurnResult {
  text: string; sources?: Source[];
  notSaved?: boolean;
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
  enabled: boolean; websiteExtractionEnabled: boolean; deepResearchEnabled: boolean;
}
export interface PlaceResearchResult {
  query: string;
  searchedAt: string;
  partial: boolean;
  pageReads: { attempted: number; succeeded: number };
  sources: (Source & { content: string; pageRead?: boolean; extractedAt?: string })[];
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
  source: { title: string; url: string; pageRead: boolean; freshness: "recent" | "undated" | "older" | "stale"; publishedAt?: string };
}
export interface JobSearchResult {
  role: string;
  location: string;
  searchedAt: string;
  pageReads: { attempted: number; succeeded: number };
  opportunities: JobOpportunity[];
  notice: string;
}
export type TaskStatus = "submitting" | "pending" | "in_progress" | "completed" | "failed";
export interface ResearchTask {
  id: string; input: string; depth: "standard" | "advanced"; status: TaskStatus; createdAt: string; updatedAt: string;
  report?: string; sources?: Source[];
}
export interface Extraction {
  content: string; truncated: boolean; extractedAt: string; trustNotice: string;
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
  attribution?: string;
}
export interface Forecast {
  location: string | null; countryCode: string | null;
  periods: { at: string; condition: string; temperatureC: number }[];
  attribution?: string;
}
export interface Place {
  name: string; category: string; distanceMeters: number; coordinates: { latitude: number; longitude: number };
  mapEligible: boolean;
  openStreetMapUrl?: string; googleMapsUri?: string; directionsUrl: string; address?: string; phone?: string; website?: string; openingHours?: string;
}
export interface Nearby {
  category: string; radiusMeters: number; results: Place[]; attribution: string; attributionUrl: string; retrievedAt?: string;
  attributions?: { attribution: string; attributionUrl: string }[];
  mapAttributions?: { attribution: string; attributionUrl: string }[];
  hasUnavailableSources?: boolean;
}
export interface Geocode {
  label: string;
  precision: "area" | "address";
  hasAlternativeMatch?: boolean;
  plusCode?: string;
  countryCode?: string;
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
}
