import { useCallback, useEffect, useState } from "react";
import { API_BASE } from "./api";

export type ServiceStatus = "checking" | "ready" | "not_ready" | "offline";

/** Polls the backend's MongoDB readiness endpoint; it does not check AI or web-search providers. */
export function useServiceStatus(everyMs = 60_000) {
  const [status, setStatus] = useState<ServiceStatus>("checking");

  const check = useCallback(async () => {
    try {
      const response = await fetch(`${API_BASE}/health/ready`, { cache: "no-store" });
      setStatus(response.ok ? "ready" : "not_ready");
    } catch {
      setStatus("offline");
    }
  }, []);

  useEffect(() => {
    void check();
    const timer = window.setInterval(() => void check(), everyMs);
    const onFocus = () => void check();
    window.addEventListener("focus", onFocus);
    return () => { window.clearInterval(timer); window.removeEventListener("focus", onFocus); };
  }, [check, everyMs]);

  return { status, recheck: check };
}

export const STATUS_LABEL: Record<ServiceStatus, string> = {
  checking: "Checking database…",
  ready: "Database ready",
  not_ready: "Database unavailable",
  offline: "Offline"
};
