import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import type { Coordinates } from "../lib/types";
import {
  DeviceMotionService,
  type DeviceMotionSignal,
  type DeviceSensorReading
} from "../lib/deviceMotion";
import { useAuth } from "./AuthContext";

const STALE_AFTER_MS = 2 * 60 * 1000;
const MAX_HISTORY = 100;
const MAX_MOVEMENT_GAP_MS = 5 * 60 * 1000;

export type LocationPermission = "granted" | "prompt" | "denied" | "unknown";
export type MovementState = "moving" | "stationary" | "uncertain";
export type ActivityEstimate = "STATIONARY" | "HANDLING_OR_TILTING" | "WALKING" | "RUNNING" | "IN_VEHICLE" | "UNKNOWN";

export interface LocationHistoryEntry extends Coordinates {
  source: "browser_geolocation";
  movement: MovementState;
  confidence: "high" | "medium" | "low";
  distanceFromPreviousMeters?: number;
}

interface LocationValue {
  coords: Coordinates | null;
  isCurrent: boolean;
  loading: boolean;
  error: string | null;
  permission: LocationPermission;
  trackingState: "off" | "active" | "paused";
  alwaysShareLocation: boolean;
  history: LocationHistoryEntry[];
  movement: MovementState;
  distanceTravelledMeters: number;
  motionState: "off" | "starting" | "active" | "paused" | "unavailable";
  motionSignal: DeviceMotionSignal;
  sensorReading: DeviceSensorReading | null;
  activityEstimate: ActivityEstimate;
  wakeLockEnabled: boolean;
  wakeLockActive: boolean;
  wakeLockError: string | null;
  motionError: string | null;
  request: () => Promise<Coordinates | null>;
  startTracking: () => void;
  pauseTracking: () => void;
  stopTracking: () => void;
  enableAlwaysShareLocation: () => void;
  disableAlwaysShareLocation: () => void;
  startMotionMonitoring: () => Promise<void>;
  stopMotionMonitoring: () => void;
  toggleScreenWakeLock: () => Promise<void>;
  clearHistory: () => void;
  clear: () => void;
}

const Ctx = createContext<LocationValue | null>(null);

const MESSAGES: Record<number, string> = {
  1: "Location permission was denied. Allow it in your browser's site settings to share your position.",
  2: "Your device could not determine its position. Try again somewhere with better signal.",
  3: "Finding your position took too long. Try again."
};

export function isLocationFresh(timestamp: string, now = Date.now()) {
  const capturedAt = Date.parse(timestamp);
  const age = now - capturedAt;
  return Number.isFinite(capturedAt) && age >= -60_000 && age <= STALE_AFTER_MS;
}

function distanceBetween(a: Coordinates, b: Coordinates) {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const lat1 = radians(a.latitude);
  const lat2 = radians(b.latitude);
  const deltaLat = lat2 - lat1;
  const deltaLon = radians(b.longitude - a.longitude);
  const haversine = Math.sin(deltaLat / 2) ** 2
    + Math.cos(lat1) * Math.cos(lat2) * Math.sin(deltaLon / 2) ** 2;
  const bounded = Math.min(1, Math.max(0, haversine));
  return 6_371_000 * 2 * Math.atan2(Math.sqrt(bounded), Math.sqrt(1 - bounded));
}

function confidenceFor(accuracy: number): LocationHistoryEntry["confidence"] {
  if (accuracy <= 25) return "high";
  if (accuracy <= 100) return "medium";
  return "low";
}

function clearWatch(watchId: MutableRefObject<number | null>) {
  if (watchId.current === null) return;
  navigator.geolocation.clearWatch(watchId.current);
  watchId.current = null;
}

export function LocationProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const alwaysSharePreferenceKey = `dreamline.location.alwaysShare.${user?.id ?? "unknown"}`;
  const [coords, setCoords] = useState<Coordinates | null>(null);
  const [clock, setClock] = useState(Date.now());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [permission, setPermission] = useState<LocationPermission>("unknown");
  const [trackingState, setTrackingState] = useState<LocationValue["trackingState"]>("off");
  const [alwaysShareLocation, setAlwaysShareLocation] = useState(() => {
    try { return localStorage.getItem(alwaysSharePreferenceKey) === "true"; }
    catch { return false; }
  });
  const [history, setHistory] = useState<LocationHistoryEntry[]>([]);
  const [movement, setMovement] = useState<MovementState>("uncertain");
  const [distanceTravelledMeters, setDistanceTravelledMeters] = useState(0);
  const watchId = useRef<number | null>(null);
  const latestRef = useRef<LocationHistoryEntry | null>(null);
  const historyRef = useRef<LocationHistoryEntry[]>([]);
  const trackingStateRef = useRef<LocationValue["trackingState"]>("off");
  const trackingRequestedRef = useRef(false);
  const alwaysShareLocationRef = useRef(alwaysShareLocation);
  const requestGeneration = useRef(0);
  const distanceRef = useRef(0);
  const motionService = useRef(new DeviceMotionService());
  const motionGeneration = useRef(0);
  const [motionState, setMotionState] = useState<LocationValue["motionState"]>("off");
  const [motionSignal, setMotionSignal] = useState<DeviceMotionSignal>("uncertain");
  const [sensorReading, setSensorReading] = useState<DeviceSensorReading | null>(null);
  const [motionError, setMotionError] = useState<string | null>(null);
  const [wakeLockEnabled, setWakeLockEnabled] = useState(false);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [wakeLockError, setWakeLockError] = useState<string | null>(null);
  const wakeLockDesired = useRef(false);
  const wakeLock = useRef<WakeLockSentinel | null>(null);

  const isCurrent = coords ? isLocationFresh(coords.timestamp, clock) : false;

  const stopTracking = useCallback(() => {
    trackingRequestedRef.current = false;
    clearWatch(watchId);
    trackingStateRef.current = "off";
    setTrackingState("off");
    if (alwaysShareLocationRef.current) {
      alwaysShareLocationRef.current = false;
      setAlwaysShareLocation(false);
      try { localStorage.removeItem(alwaysSharePreferenceKey); }
      catch { setError("Automatic location sharing stopped, but its saved preference could not be cleared."); }
    }
  }, [alwaysSharePreferenceKey]);

  const pauseTracking = useCallback(() => {
    trackingRequestedRef.current = false;
    clearWatch(watchId);
    trackingStateRef.current = "paused";
    setTrackingState("paused");
    if (alwaysShareLocationRef.current) {
      alwaysShareLocationRef.current = false;
      setAlwaysShareLocation(false);
      try { localStorage.removeItem(alwaysSharePreferenceKey); }
      catch { setError("Location tracking paused, but its saved preference could not be cleared."); }
    }
  }, [alwaysSharePreferenceKey]);

  const disableAlwaysShareLocation = useCallback(() => {
    alwaysShareLocationRef.current = false;
    trackingRequestedRef.current = false;
    clearWatch(watchId);
    trackingStateRef.current = "off";
    setTrackingState("off");
    setAlwaysShareLocation(false);
    try { localStorage.removeItem(alwaysSharePreferenceKey); }
    catch { setError("Automatic location sharing stopped, but its saved preference could not be cleared."); }
  }, [alwaysSharePreferenceKey]);

  const stopMotionMonitoring = useCallback(() => {
    motionGeneration.current++;
    motionService.current.stop();
    setMotionState("off");
    setMotionSignal("uncertain");
    setSensorReading(null);
    setMotionError(null);
  }, []);

  const pauseMotionMonitoring = useCallback(() => {
    if (motionState === "active" || motionState === "starting") {
      motionGeneration.current++;
      motionService.current.stop();
      setMotionState("paused");
      setMotionSignal("uncertain");
      setSensorReading(null);
    }
  }, [motionState]);

  const startMotionMonitoring = useCallback(async () => {
    if (document.visibilityState === "hidden") {
      setMotionError("Motion sensing can start only while this tab is visible.");
      return;
    }
    const generation = ++motionGeneration.current;
    setMotionError(null);
    setMotionSignal("uncertain");
    setMotionState("starting");
    try {
      await motionService.current.start((signal) => {
        if (generation === motionGeneration.current) setMotionSignal(signal);
      }, (reading) => {
        if (generation === motionGeneration.current) setSensorReading(reading);
      });
      if (generation === motionGeneration.current) setMotionState("active");
      else motionService.current.stop();
    } catch (error) {
      if (generation !== motionGeneration.current) return;
      setMotionState("unavailable");
      setMotionError(error instanceof Error ? error.message : "Could not start motion sensing.");
    }
  }, []);

  const acquireWakeLock = useCallback(async () => {
    if (!("wakeLock" in navigator)) {
      throw new Error("This browser does not support screen wake lock.");
    }
    if (!window.isSecureContext) {
      throw new Error("Screen wake lock requires HTTPS or localhost.");
    }
    const sentinel = await navigator.wakeLock.request("screen");
    wakeLock.current = sentinel;
    setWakeLockActive(true);
    sentinel.addEventListener("release", () => {
      if (wakeLock.current === sentinel) {
        wakeLock.current = null;
        setWakeLockActive(false);
      }
    }, { once: true });
  }, []);

  const toggleScreenWakeLock = useCallback(async () => {
    setWakeLockError(null);
    if (wakeLockDesired.current) {
      wakeLockDesired.current = false;
      setWakeLockEnabled(false);
      await wakeLock.current?.release();
      wakeLock.current = null;
      setWakeLockActive(false);
      return;
    }
    wakeLockDesired.current = true;
    setWakeLockEnabled(true);
    try {
      await acquireWakeLock();
    } catch (error) {
      wakeLockDesired.current = false;
      setWakeLockEnabled(false);
      setWakeLockError(error instanceof Error ? error.message : "Could not keep the screen awake.");
    }
  }, [acquireWakeLock]);

  const activityEstimate = useMemo<ActivityEstimate>(() => {
    if (motionState !== "active" || !sensorReading) return "UNKNOWN";
    const speed = coords && isLocationFresh(coords.timestamp) && coords.accuracy <= 100
      ? coords.speed
      : undefined;
    if (speed !== undefined && speed >= 7) return "IN_VEHICLE";
    if (speed !== undefined && speed >= 2.5) return "RUNNING";
    if (speed !== undefined && speed >= 0.5) return "WALKING";
    if (sensorReading.motionSignal === "motion_detected") return "HANDLING_OR_TILTING";
    if (speed !== undefined && sensorReading.motionSignal === "no_significant_motion") return "STATIONARY";
    return "UNKNOWN";
  }, [coords, motionState, sensorReading]);

  const recordPosition = useCallback((position: GeolocationPosition, saveHistory: boolean) => {
    const point = position.coords;
    if (
      !Number.isFinite(point.latitude) || point.latitude < -90 || point.latitude > 90 ||
      !Number.isFinite(point.longitude) || point.longitude < -180 || point.longitude > 180 ||
      !Number.isFinite(point.accuracy) || point.accuracy <= 0 ||
      !Number.isFinite(position.timestamp)
    ) {
      setError("Your device returned an invalid location reading.");
      return null;
    }

    const next: Coordinates = {
      latitude: point.latitude,
      longitude: point.longitude,
      accuracy: Math.max(1, point.accuracy),
      timestamp: new Date(position.timestamp).toISOString(),
      ...(point.altitude !== null && Number.isFinite(point.altitude) ? { altitude: point.altitude } : {}),
      ...(point.heading !== null && Number.isFinite(point.heading) ? { heading: point.heading } : {}),
      ...(point.speed !== null && Number.isFinite(point.speed) && point.speed >= 0 ? { speed: point.speed } : {})
    };
    const fresh = isLocationFresh(next.timestamp);
    let movementState: MovementState = "uncertain";
    let segmentDistance: number | undefined;
    const previous = latestRef.current;
    if (previous && fresh && next.accuracy <= 100 && previous.accuracy <= 100) {
      const elapsedMs = Date.parse(next.timestamp) - Date.parse(previous.timestamp);
      if (elapsedMs > 0 && elapsedMs <= MAX_MOVEMENT_GAP_MS) {
        const distance = distanceBetween(previous, next);
        const noiseThreshold = Math.max(12, (previous.accuracy + next.accuracy) / 2);
        if (distance > noiseThreshold) {
          movementState = "moving";
          segmentDistance = distance;
        } else {
          movementState = "stationary";
        }
      }
    }
    if (movementState === "uncertain" && next.speed !== undefined && next.accuracy <= 100) {
      movementState = next.speed >= 0.5 ? "moving" : "stationary";
    }
    setCoords(next);
    setError(fresh ? null : "The device returned an old location reading. It is shown as last known, not current.");
    setPermission("granted");
    setMovement(movementState);
    latestRef.current = {
      ...next,
      source: "browser_geolocation",
      movement: movementState,
      confidence: confidenceFor(next.accuracy),
      ...(segmentDistance !== undefined ? { distanceFromPreviousMeters: segmentDistance } : {})
    };

    if (saveHistory && trackingStateRef.current === "active") {
      const entry = latestRef.current;
      const nextHistory = [entry, ...historyRef.current].slice(0, MAX_HISTORY);
      historyRef.current = nextHistory;
      setHistory(nextHistory);
      if (segmentDistance !== undefined) {
        distanceRef.current += segmentDistance;
        setDistanceTravelledMeters(distanceRef.current);
      }
    }
    return fresh ? next : null;
  }, []);

  const request = useCallback(() => new Promise<Coordinates | null>((resolve) => {
    if (!("geolocation" in navigator)) {
      setError("This browser does not support location sharing.");
      resolve(null);
      return;
    }
    setLoading(true);
    setError(null);
    const generation = ++requestGeneration.current;
    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (generation !== requestGeneration.current) { resolve(null); return; }
        const next = recordPosition(position, false);
        setLoading(false);
        resolve(next);
      },
      (err) => {
        if (generation !== requestGeneration.current) { resolve(null); return; }
        setError(MESSAGES[err.code] ?? "Could not get your location.");
        if (err.code === 1) setPermission("denied");
        setLoading(false);
        resolve(null);
      },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 }
    );
  }), [recordPosition]);

  const startTracking = useCallback(() => {
    if (!("geolocation" in navigator)) {
      setError("This browser does not support location tracking.");
      return;
    }
    if (document.visibilityState === "hidden") {
      setError("Location tracking starts only while this tab is visible.");
      return;
    }
    trackingRequestedRef.current = true;
    if (trackingStateRef.current === "off") {
      latestRef.current = null;
      distanceRef.current = 0;
      setDistanceTravelledMeters(0);
    }
    clearWatch(watchId);
    setError(null);
    trackingStateRef.current = "active";
    setTrackingState("active");
    try {
      watchId.current = navigator.geolocation.watchPosition(
        (position) => { recordPosition(position, true); },
        (err) => {
          setError(MESSAGES[err.code] ?? "Location tracking could not update your position.");
          if (err.code === 1) {
            setPermission("denied");
            stopTracking();
          }
        },
        { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 }
      );
    } catch (watchError) {
      stopTracking();
      setError(watchError instanceof Error ? watchError.message : "Could not start location tracking.");
    }
  }, [recordPosition, stopTracking]);

  const enableAlwaysShareLocation = useCallback(() => {
    alwaysShareLocationRef.current = true;
    setAlwaysShareLocation(true);
    try { localStorage.setItem(alwaysSharePreferenceKey, "true"); }
    catch { setError("Location sharing is on for this session, but the preference could not be saved."); }
    startTracking();
  }, [alwaysSharePreferenceKey, startTracking]);

  const clearHistory = useCallback(() => {
    historyRef.current = [];
    setHistory([]);
    distanceRef.current = 0;
    setDistanceTravelledMeters(0);
    latestRef.current = null;
    setMovement("uncertain");
  }, []);

  const clear = useCallback(() => {
    requestGeneration.current++;
    stopTracking();
    setLoading(false);
    setCoords(null);
    setError(null);
    clearHistory();
  }, [clearHistory, stopTracking]);

  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!navigator.permissions?.query) return;
    let active = true;
    let status: PermissionStatus | undefined;
    const update = () => {
      if (!active || !status) return;
      setPermission(status.state);
      if (status.state === "denied") stopTracking();
    };
    navigator.permissions.query({ name: "geolocation" }).then((result) => {
      if (!active) return;
      status = result;
      update();
      status.addEventListener("change", update);
    }).catch(() => {
      if (active) setPermission("unknown");
    });
    return () => {
      active = false;
      status?.removeEventListener("change", update);
    };
  }, [stopTracking]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        if (trackingStateRef.current === "active") {
          clearWatch(watchId);
          trackingStateRef.current = "paused";
          setTrackingState("paused");
        }
        pauseMotionMonitoring();
      } else {
        if (trackingRequestedRef.current && trackingStateRef.current !== "active") startTracking();
        if (wakeLockDesired.current && !wakeLock.current) void acquireWakeLock().catch((error) => {
          setWakeLockError(error instanceof Error ? error.message : "Could not keep the screen awake.");
        });
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [pauseMotionMonitoring, startTracking]);

  useEffect(() => {
    alwaysShareLocationRef.current = alwaysShareLocation;
    if (alwaysShareLocation && document.visibilityState === "visible" && trackingStateRef.current !== "active") {
      startTracking();
    }
  }, [alwaysShareLocation, startTracking]);

  useEffect(() => () => {
    clearWatch(watchId);
    motionGeneration.current++;
    motionService.current.stop();
    void wakeLock.current?.release();
  }, []);

  const value = useMemo(() => ({
    coords,
    isCurrent,
    loading,
    error,
    permission,
    trackingState,
    alwaysShareLocation,
    history,
    movement,
    distanceTravelledMeters,
    motionState,
    motionSignal,
    sensorReading,
    activityEstimate,
    wakeLockEnabled,
    wakeLockActive,
    wakeLockError,
    motionError,
    request,
    startTracking,
    pauseTracking,
    stopTracking,
    enableAlwaysShareLocation,
    disableAlwaysShareLocation,
    startMotionMonitoring,
    stopMotionMonitoring,
    toggleScreenWakeLock,
    clearHistory,
    clear
  }), [
    coords, isCurrent, loading, error, permission, trackingState, alwaysShareLocation, history, movement,
    distanceTravelledMeters, motionState, motionSignal, motionError, request, startTracking,
    pauseTracking, stopTracking, enableAlwaysShareLocation, disableAlwaysShareLocation,
    startMotionMonitoring, stopMotionMonitoring, sensorReading, activityEstimate,
    wakeLockEnabled, wakeLockActive, wakeLockError, toggleScreenWakeLock, clearHistory, clear
  ]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useDeviceLocation() {
  const value = useContext(Ctx);
  if (!value) throw new Error("useDeviceLocation must be used inside LocationProvider");
  return value;
}
