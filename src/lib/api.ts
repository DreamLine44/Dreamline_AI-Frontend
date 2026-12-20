import { Capacitor } from "@capacitor/core";

const configuredBase = Capacitor.isNativePlatform()
  ? (import.meta.env.VITE_NATIVE_API_BASE_URL as string | undefined)
  : (import.meta.env.VITE_API_BASE_URL as string | undefined);
const BASE = (configuredBase ?? "").replace(/\/$/, "") || "/api/v1";
const TOKEN_KEY = "dreamline.token";

export class ApiError extends Error {
  constructor(message: string, public status = 0, public code = "UNKNOWN", public requestId?: string) {
    super(message);
  }
}

// The access token lives in sessionStorage: it is cleared when the tab closes and the backend
// issues short-lived (15 minute) tokens anyway.
export const tokenStore = {
  get: () => { try { return sessionStorage.getItem(TOKEN_KEY); } catch { return null; } },
  set: (value: string) => { try { sessionStorage.setItem(TOKEN_KEY, value); } catch { /* storage blocked */ } },
  clear: () => { try { sessionStorage.removeItem(TOKEN_KEY); } catch { /* storage blocked */ } }
};

let onUnauthorized: (() => void) | null = null;
export const setUnauthorizedHandler = (fn: (() => void) | null) => { onUnauthorized = fn; };

interface Options { method?: string; body?: unknown; form?: FormData; signal?: AbortSignal; headers?: Record<string, string> }

function buildInit({ method = "GET", body, form, signal, headers = {} }: Options, accept?: string): RequestInit {
  const h: Record<string, string> = { ...headers };
  const token = tokenStore.get();
  if (token) h.Authorization = `Bearer ${token}`;
  if (accept) h.Accept = accept;
  let payload: BodyInit | undefined;
  if (form) payload = form;
  else if (body !== undefined) { h["Content-Type"] = "application/json"; payload = JSON.stringify(body); }
  return { method, headers: h, body: payload, signal };
}

async function failure(response: Response, hadToken: boolean, path: string): Promise<ApiError> {
  const payload = await response.json().catch(() => null);
  const error = payload?.error;
  if (response.status === 401 && hadToken && !path.startsWith("/auth/login") && !path.startsWith("/auth/register")) {
    onUnauthorized?.();
    return new ApiError("Your session expired. Sign in again.", 401, "SESSION_EXPIRED");
  }
  const message = error?.details?.[0]?.message || error?.message || `Request failed (${response.status}).`;
  return new ApiError(message, response.status, error?.code ?? "HTTP_ERROR", payload?.requestId);
}

async function send(path: string, options: Options, accept?: string): Promise<Response> {
  const hadToken = Boolean(tokenStore.get());
  let response: Response;
  try {
    response = await fetch(`${BASE}${path}`, buildInit(options, accept));
  } catch (error) {
    if ((error as Error).name === "AbortError") throw error;
    throw new ApiError(
      "Cannot reach DreamLine's API. Check that the backend is online and allows this site in CORS. For Vercel + Railway, verify VITE_API_BASE_URL ends in /api/v1 and Railway CLIENT_ORIGIN exactly matches the Vercel origin, then redeploy.",
      0,
      "NETWORK_ERROR"
    );
  }
  if (!response.ok) throw await failure(response, hadToken, path);
  return response;
}

/** JSON request. Unwraps the backend's `{ success, data }` envelope. */
export async function api<T>(path: string, options: Options = {}): Promise<T> {
  const response = await send(path, options);
  if (response.status === 204) return undefined as T;
  const payload = await response.json().catch(() => null);
  if (!payload || typeof payload !== "object" || payload.success !== true || !Object.hasOwn(payload, "data")) {
    throw new ApiError(
      "The server returned an invalid response. Please try again.",
      response.status,
      "INVALID_RESPONSE",
      typeof payload?.requestId === "string" ? payload.requestId : undefined
    );
  }
  return payload.data as T;
}

/** Request that returns a file (project audit). */
export async function apiBlob(path: string, options: Options): Promise<{ blob: Blob; headers: Headers }> {
  const response = await send(path, options);
  return { blob: await response.blob(), headers: response.headers };
}

/** Open a server-sent-events request and return the raw response once headers arrive. */
export async function apiStream(path: string, options: Options): Promise<Response> {
  return send(path, options, "text/event-stream");
}

export const API_BASE = BASE;

export function websocketUrl(path: string): string {
  const url = new URL(BASE, window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.pathname = `${url.pathname.replace(/\/+$/, "")}${path.startsWith("/") ? path : `/${path}`}`;
  url.search = "";
  url.hash = "";
  return url.toString();
}
