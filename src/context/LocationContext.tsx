import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type MutableRefObject, type ReactNode } from "react";
import type { Location as BackgroundLocation } from "@capacitor-community/background-geolocation";
import type { Position as NativePosition } from "@capacitor/geolocation";
import type { Coordinates, Nearby } from "../lib/types";
import { api } from "../lib/api";
import {
  DeviceMotionService,
  estimateActivity,
  type DeviceMotionSignal,
  type DeviceSensorReading
} from "../lib/deviceMotion";
import {
  checkNativeLocationPermission,
  clearNativeWatch,
  getNativeCurrentPosition,
  isNativeApp,
  requestNativeBackgroundNotificationPermission,
  requestNativeLocationPermission,
  startNativeBackgroundLocation,
  stopNativeBackgroundLocation,
  watchNativePosition
} from "../lib/nativeLocation";
import {
  isNativeSensorsAvailable,
  startNativeSensorStream,
  stopNativeSensorStream,
  type NativeSensorSample
} from "../lib/nativeSensors";
import { useAuth } from "./AuthContext";

const STALE_AFTER_MS = 2 * 60 * 1000;
const MAX_HISTORY = 100;
const MAX_MOVEMENT_GAP_MS = 5 * 60 * 1000;
const MAX_MOVEMENT_FIX_GAP_MS = 2 * 60 * 1000;
const SURROUNDINGS_RADIUS_METERS = 5000;
const SURROUNDINGS_MAX_ACCURACY_METERS = 100;
const SURROUNDINGS_MIN_MOVEMENT_METERS = 500;
const SURROUNDINGS_REFRESH_COOLDOWN_MS = 15 * 60 * 1000;
const SURROUNDINGS_MAX_AGE_MS = 10 * 60 * 1000;

export type LocationPermission = "granted" | "prompt" | "denied" | "unknown";
export type MovementState = "moving" | "stationary" | "uncertain";
export type LocationMovementSource = "location_speed" | "location_delta" | "unknown";
export type ActivityEstimate = "STATIONARY" | "HANDLING_OR_TILTING" | "WALKING" | "RUNNING" | "IN_VEHICLE" | "UNKNOWN";
export type DeviceFormFactor = "mobile" | "tablet" | "desktop" | "unknown";

export interface LocationFix extends Coordinates {
  movementState: MovementState;
  movementSource: LocationMovementSource;
}

export interface LocationHistoryEntry extends LocationFix {
  source: "browser_geolocation" | "native_geolocation" | "native_background_geolocation";
  movement: MovementState;
  confidence: "high" | "medium" | "low";
  distanceFromPreviousMeters?: number;
}

interface LocationValue {
  coords: LocationFix | null;
  isCurrent: boolean;
  loading: boolean;
  error: string | null;
  permission: LocationPermission;
  trackingState: "off" | "starting" | "active" | "paused";
  trackingMode: "foreground" | "background";
  trackingNotice: string | null;
  alwaysShareLocation: boolean;
  autoResearchSurroundings: boolean;
  surroundings: Nearby | null;
  surroundingsState: "off" | "idle" | "searching" | "ready" | "error";
  surroundingsError: string | null;
  setAutoResearchSurroundings: (enabled: boolean) => void;
  shareMotionTelemetry: boolean;
  setShareMotionTelemetry: (enabled: boolean) => void;
  history: LocationHistoryEntry[];
  movement: MovementState;
  distanceTravelledMeters: number;
  motionState: "off" | "starting" | "active" | "paused" | "unavailable";
  motionSupported: boolean | null;
  deviceFormFactor: DeviceFormFactor;
  motionSignal: DeviceMotionSignal;
  sensorReading: DeviceSensorReading | null;
  activityEstimate: ActivityEstimate;
  wakeLockEnabled: boolean;
  wakeLockActive: boolean;
  wakeLockError: string | null;
  motionError: string | null;
  request: (options?: { forceFresh?: boolean }) => Promise<LocationFix | null>;
  discardConfirmedLocation: () => void;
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
  confirmLocation: (latitude: number, longitude: number, plusCode?: string) => void;
}

const Ctx = createContext<LocationValue | null>(null);

const MESSAGES: Record<number, string> = {
  1: "Location permission is blocked for this site. Turn on device location, then use the address-bar or lock icon to open site settings, set Location to Allow, and reload. DreamLine cannot change browser permission from inside the app.",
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

function detectDeviceFormFactor(): DeviceFormFactor {
  if (typeof navigator === "undefined" || typeof window === "undefined") return "unknown";
  const userAgent = navigator.userAgent;
  if (/\b(iPad|Tablet|PlayBook|Silk)\b/i.test(userAgent) ||
      (/Macintosh/i.test(userAgent) && navigator.maxTouchPoints > 1)) return "tablet";
  if (/\b(iPhone|iPod|Android.*Mobile|Windows Phone|Mobile)\b/i.test(userAgent)) return "mobile";
  if (window.matchMedia("(pointer: fine)").matches) return "desktop";
  return "unknown";
}

function clearWatch(watchId: MutableRefObject<number | null>) {
  if (watchId.current === null) return;
  navigator.geolocation.clearWatch(watchId.current);
  watchId.current = null;
}

async function clearNativeLocationWatches(
  foregroundWatchId: MutableRefObject<string | null>,
  backgroundWatchId: MutableRefObject<string | null>
) {
  const errors: string[] = [];
  if (foregroundWatchId.current) {
    const id = foregroundWatchId.current;
    try {
      await clearNativeWatch(id);
      if (foregroundWatchId.current === id) foregroundWatchId.current = null;
    } catch (error) {
      errors.push(error instanceof Error ? error.message : "Could not remove the native foreground location watcher.");
    }
  }
  if (backgroundWatchId.current) {
    const id = backgroundWatchId.current;
    try {
      await stopNativeBackgroundLocation(id);
      if (backgroundWatchId.current === id) backgroundWatchId.current = null;
    } catch (error) {
      errors.push(error instanceof Error ? error.message : "Could not remove the native background location watcher.");
    }
  }
  if (errors.length) throw new Error(errors.join(" "));
}

async function releaseNativeSensors(listener: { remove: () => Promise<void> } | null) {
  const errors: string[] = [];
  try {
    await listener?.remove();
  } catch (error) {
    errors.push(error instanceof Error ? error.message : "Could not remove the native sensor listener.");
  }
  try {
    await stopNativeSensorStream();
  } catch (error) {
    errors.push(error instanceof Error ? error.message : "Could not stop the native sensor stream.");
  }
  if (errors.length) throw new Error(errors.join(" "));
}

export function LocationProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const alwaysSharePreferenceKey = `dreamline.location.alwaysShare.${user?.id ?? "unknown"}`;
  const autoResearchPreferenceKey = `dreamline.location.autoResearchSurroundings.${user?.id ?? "unknown"}`;
  const [coords, setCoords] = useState<LocationFix | null>(null);
  const [clock, setClock] = useState(Date.now());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [permission, setPermission] = useState<LocationPermission>("unknown");
  const [trackingState, setTrackingState] = useState<LocationValue["trackingState"]>("off");
  const [trackingMode, setTrackingMode] = useState<LocationValue["trackingMode"]>("foreground");
  const [trackingNotice, setTrackingNotice] = useState<string | null>(null);
  const [alwaysShareLocation, setAlwaysShareLocation] = useState(false);
  const [alwaysSharePreferenceLoadedFor, setAlwaysSharePreferenceLoadedFor] = useState<string | null>(null);
  const [autoResearchSurroundings, setAutoResearchSurroundingsState] = useState(false);
  const [autoResearchPreferenceLoadedFor, setAutoResearchPreferenceLoadedFor] = useState<string | null>(null);
  const [surroundings, setSurroundings] = useState<Nearby | null>(null);
  const [surroundingsState, setSurroundingsState] = useState<LocationValue["surroundingsState"]>("off");
  const [surroundingsError, setSurroundingsError] = useState<string | null>(null);
  const motionTelemetryPreferenceKey = `dreamline.motion.shareTelemetry.${user?.id ?? "unknown"}`;
  const [shareMotionTelemetry, setShareMotionTelemetry] = useState(false);
  const [motionTelemetryPreferenceLoadedFor, setMotionTelemetryPreferenceLoadedFor] = useState<string | null>(null);
  const [history, setHistory] = useState<LocationHistoryEntry[]>([]);
  const [movement, setMovement] = useState<MovementState>("uncertain");
  const [distanceTravelledMeters, setDistanceTravelledMeters] = useState(0);
  const watchId = useRef<number | null>(null);
  const nativeWatchId = useRef<string | null>(null);
  const nativeBackgroundWatchId = useRef<string | null>(null);
  const oneShotWatchCleanup = useRef<(() => void) | null>(null);
  const latestRef = useRef<LocationHistoryEntry | null>(null);
  const historyRef = useRef<LocationHistoryEntry[]>([]);
  const surroundingsFixRef = useRef<LocationFix | null>(null);
  const surroundingsRequestRef = useRef<AbortController | null>(null);
  const surroundingsAttemptRef = useRef<{ at: number; fix: LocationFix } | null>(null);
  const trackingStateRef = useRef<LocationValue["trackingState"]>("off");
  const trackingRequestedRef = useRef(false);
  const nativeTrackingGeneration = useRef(0);
  const activeLocationPreferenceKey = useRef(alwaysSharePreferenceKey);
  const alwaysShareLocationRef = useRef(alwaysShareLocation);
  const autoResearchSurroundingsRef = useRef(autoResearchSurroundings);
  const requestGeneration = useRef(0);
  const distanceRef = useRef(0);
  const motionService = useRef(new DeviceMotionService());
  const motionGeneration = useRef(0);
  const nativeSensorListener = useRef<{ remove: () => Promise<void> } | null>(null);
  const nativeMotionAvailabilityTimer = useRef<number | null>(null);
  const motionStateRef = useRef<LocationValue["motionState"]>("off");
  const motionRequestedRef = useRef(false);
  const motionStartedByTrackingRef = useRef(false);
  const stopMotionMonitoringRef = useRef<() => void>(() => {});
  const latestNativeAcceleration = useRef<{ x: number; y: number; z: number } | null>(null);
  const nativeMovementSamples = useRef<number[]>([]);
  const [motionState, setMotionState] = useState<LocationValue["motionState"]>("off");
  const [motionSupported, setMotionSupported] = useState<boolean | null>(null);
  const deviceFormFactor = useMemo(detectDeviceFormFactor, []);
  const [motionSignal, setMotionSignal] = useState<DeviceMotionSignal>("uncertain");
  const [sensorReading, setSensorReading] = useState<DeviceSensorReading | null>(null);
  const [motionError, setMotionError] = useState<string | null>(null);
  const [wakeLockEnabled, setWakeLockEnabled] = useState(false);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [wakeLockError, setWakeLockError] = useState<string | null>(null);
  const wakeLockDesired = useRef(false);
  const wakeLock = useRef<WakeLockSentinel | null>(null);
  const wakeLockRetry = useRef<(() => Promise<void>) | null>(null);
  const updateMotionState = useCallback((state: LocationValue["motionState"]) => {
    motionStateRef.current = state;
    setMotionState(state);
  }, []);

  const isCurrent = coords ? isLocationFresh(coords.timestamp, clock) : false;

  useEffect(() => {
    try {
      const enabled = localStorage.getItem(alwaysSharePreferenceKey) === "true";
      alwaysShareLocationRef.current = enabled;
      setAlwaysShareLocation(enabled);
      setAlwaysSharePreferenceLoadedFor(alwaysSharePreferenceKey);
    } catch {
      alwaysShareLocationRef.current = false;
      setAlwaysShareLocation(false);
      setAlwaysSharePreferenceLoadedFor(alwaysSharePreferenceKey);
    }
    try {
      const autoResearchEnabled = localStorage.getItem(autoResearchPreferenceKey) === "true";
      autoResearchSurroundingsRef.current = autoResearchEnabled;
      setAutoResearchSurroundingsState(autoResearchEnabled);
      setAutoResearchPreferenceLoadedFor(autoResearchPreferenceKey);
    } catch {
      autoResearchSurroundingsRef.current = false;
      setAutoResearchSurroundingsState(false);
      setAutoResearchPreferenceLoadedFor(autoResearchPreferenceKey);
    }
  }, [alwaysSharePreferenceKey]);

  useEffect(() => {
    let enabled = false;
    try {
      enabled = localStorage.getItem(autoResearchPreferenceKey) === "true";
    } catch {
      enabled = false;
    }
    autoResearchSurroundingsRef.current = enabled;
    setAutoResearchSurroundingsState(enabled);
    setAutoResearchPreferenceLoadedFor(autoResearchPreferenceKey);
  }, [autoResearchPreferenceKey]);

  useEffect(() => {
    let enabled = false;
    try {
      enabled = localStorage.getItem(motionTelemetryPreferenceKey) === "true";
    } catch {
      enabled = false;
    }
    setShareMotionTelemetry(enabled);
    setMotionTelemetryPreferenceLoadedFor(motionTelemetryPreferenceKey);
  }, [motionTelemetryPreferenceKey]);

  const setMotionTelemetryConsent = useCallback((enabled: boolean) => {
    setShareMotionTelemetry(enabled);
    setMotionTelemetryPreferenceLoadedFor(motionTelemetryPreferenceKey);
    try {
      if (enabled) localStorage.setItem(motionTelemetryPreferenceKey, "true");
      else localStorage.removeItem(motionTelemetryPreferenceKey);
    } catch {
      setShareMotionTelemetry(false);
      setError("Motion sharing was turned off because its preference could not be saved.");
    }
  }, [motionTelemetryPreferenceKey]);

  const stopMotionStartedByTracking = useCallback(() => {
    if (!motionStartedByTrackingRef.current) return;
    motionStartedByTrackingRef.current = false;
    stopMotionMonitoringRef.current();
  }, []);

  const clearSurroundings = useCallback(() => {
    surroundingsRequestRef.current?.abort();
    surroundingsRequestRef.current = null;
    surroundingsFixRef.current = null;
    setSurroundings(null);
    setSurroundingsError(null);
    setSurroundingsState(autoResearchSurroundingsRef.current ? "idle" : "off");
  }, []);

  const setAutoResearchSurroundings = useCallback((enabled: boolean) => {
    if (enabled && !alwaysShareLocationRef.current) {
      setSurroundingsError("Enable continuous location sharing before automatically researching surroundings.");
      return;
    }
    autoResearchSurroundingsRef.current = enabled;
    setAutoResearchSurroundingsState(enabled);
    setAutoResearchPreferenceLoadedFor(autoResearchPreferenceKey);
    setSurroundingsError(null);
    try {
      if (enabled) localStorage.setItem(autoResearchPreferenceKey, "true");
      else localStorage.removeItem(autoResearchPreferenceKey);
    } catch {
      if (enabled) setSurroundingsError("Automatic research is on for this session, but its preference could not be saved.");
    }
    if (!enabled) clearSurroundings();
    else setSurroundingsState("idle");
  }, [autoResearchPreferenceKey, clearSurroundings]);

  const stopTracking = useCallback(() => {
    trackingRequestedRef.current = false;
    stopMotionStartedByTracking();
    if (autoResearchSurroundingsRef.current) setAutoResearchSurroundings(false);
    const generation = ++nativeTrackingGeneration.current;
    clearWatch(watchId);
    void clearNativeLocationWatches(nativeWatchId, nativeBackgroundWatchId).catch((error: unknown) => {
      if (generation === nativeTrackingGeneration.current) {
        setError(`Could not confirm native location tracking stopped: ${error instanceof Error ? error.message : "native watcher cleanup failed"}`);
      }
    });
    trackingStateRef.current = "off";
    setTrackingState("off");
    setTrackingMode("foreground");
    setTrackingNotice(null);
    if (alwaysShareLocationRef.current) {
      alwaysShareLocationRef.current = false;
      setAlwaysShareLocation(false);
      try { localStorage.removeItem(alwaysSharePreferenceKey); }
      catch { setError("Automatic location sharing stopped, but its saved preference could not be cleared."); }
    }
  }, [alwaysSharePreferenceKey, setAutoResearchSurroundings, stopMotionStartedByTracking]);

  const pauseTracking = useCallback(() => {
    trackingRequestedRef.current = false;
    stopMotionStartedByTracking();
    if (autoResearchSurroundingsRef.current) setAutoResearchSurroundings(false);
    const generation = ++nativeTrackingGeneration.current;
    clearWatch(watchId);
    void clearNativeLocationWatches(nativeWatchId, nativeBackgroundWatchId).catch((error: unknown) => {
      if (generation === nativeTrackingGeneration.current) {
        setError(`Could not confirm native location tracking paused: ${error instanceof Error ? error.message : "native watcher cleanup failed"}`);
      }
    });
    trackingStateRef.current = "paused";
    setTrackingState("paused");
    setTrackingMode("foreground");
    setTrackingNotice(null);
    if (alwaysShareLocationRef.current) {
      alwaysShareLocationRef.current = false;
      setAlwaysShareLocation(false);
      try { localStorage.removeItem(alwaysSharePreferenceKey); }
      catch { setError("Location tracking paused, but its saved preference could not be cleared."); }
    }
  }, [alwaysSharePreferenceKey, setAutoResearchSurroundings, stopMotionStartedByTracking]);

  const disableAlwaysShareLocation = useCallback(() => {
    alwaysShareLocationRef.current = false;
    trackingRequestedRef.current = false;
    stopMotionStartedByTracking();
    if (autoResearchSurroundingsRef.current) setAutoResearchSurroundings(false);
    const generation = ++nativeTrackingGeneration.current;
    clearWatch(watchId);
    void clearNativeLocationWatches(nativeWatchId, nativeBackgroundWatchId).catch((error: unknown) => {
      if (generation === nativeTrackingGeneration.current) {
        setError(`Could not confirm native location tracking stopped: ${error instanceof Error ? error.message : "native watcher cleanup failed"}`);
      }
    });
    trackingStateRef.current = "off";
    setTrackingState("off");
    setTrackingMode("foreground");
    setTrackingNotice(null);
    setAlwaysShareLocation(false);
    try { localStorage.removeItem(alwaysSharePreferenceKey); }
    catch { setError("Automatic location sharing stopped, but its saved preference could not be cleared."); }
  }, [alwaysSharePreferenceKey, setAutoResearchSurroundings, stopMotionStartedByTracking]);

  const stopNativeSensors = useCallback(() => {
    if (nativeMotionAvailabilityTimer.current !== null) {
      window.clearTimeout(nativeMotionAvailabilityTimer.current);
      nativeMotionAvailabilityTimer.current = null;
    }
    const listener = nativeSensorListener.current;
    nativeSensorListener.current = null;
    void releaseNativeSensors(listener).catch((error: unknown) => {
      setMotionError(`Could not fully stop native motion sensing: ${error instanceof Error ? error.message : "sensor cleanup failed"}`);
    });
  }, []);

  const stopMotionMonitoring = useCallback(() => {
    motionGeneration.current++;
    motionRequestedRef.current = false;
    motionStartedByTrackingRef.current = false;
    motionService.current.stop();
    stopNativeSensors();
    updateMotionState("off");
    setMotionSupported(null);
    setMotionSignal("uncertain");
    setSensorReading(null);
    setMotionError(null);
  }, [stopNativeSensors, updateMotionState]);

  const pauseMotionMonitoring = useCallback(() => {
    if (motionStateRef.current === "active" || motionStateRef.current === "starting") {
      motionGeneration.current++;
      motionService.current.stop();
      stopNativeSensors();
      updateMotionState("paused");
      setMotionSupported(null);
      setMotionSignal("uncertain");
      setSensorReading(null);
    }
  }, [stopNativeSensors, updateMotionState]);

  const startMotionMonitoring = useCallback(async () => {
    if (document.visibilityState === "hidden") {
      setMotionError("Motion sensing can start only while this tab is visible.");
      return;
    }
    if (motionStateRef.current === "active" || motionStateRef.current === "starting") return;
    motionRequestedRef.current = true;
    const generation = ++motionGeneration.current;
    setMotionError(null);
    setMotionSupported(null);
    latestNativeAcceleration.current = null;
    nativeMovementSamples.current = [];
    setMotionSignal("uncertain");
    updateMotionState("starting");
    try {
      if (isNativeSensorsAvailable()) {
        let nativeStartError: unknown = null;
        nativeMotionAvailabilityTimer.current = window.setTimeout(() => {
          nativeMotionAvailabilityTimer.current = null;
          if (generation === motionGeneration.current) setMotionSupported(false);
        }, 5000);
        try {
          const listener = await startNativeSensorStream((sample: NativeSensorSample) => {
            if (generation !== motionGeneration.current) return;
            const acceleration = [
              sample.accelerationX,
              sample.accelerationY,
              sample.accelerationZ
            ].every((value) => typeof value === "number")
              ? {
                  x: sample.accelerationX as number,
                  y: sample.accelerationY as number,
                  z: sample.accelerationZ as number
                }
              : null;
            if (acceleration) {
              setMotionSupported(true);
              if (nativeMotionAvailabilityTimer.current !== null) {
                window.clearTimeout(nativeMotionAvailabilityTimer.current);
                nativeMotionAvailabilityTimer.current = null;
              }
            }
            const previous = latestNativeAcceleration.current;
            const movementMagnitude = acceleration && previous
              ? Math.hypot(
                  acceleration.x - previous.x,
                  acceleration.y - previous.y,
                  acceleration.z - previous.z
                )
              : null;
            latestNativeAcceleration.current = acceleration;
            if (!acceleration) nativeMovementSamples.current = [];
            if (movementMagnitude !== null) {
              nativeMovementSamples.current = [...nativeMovementSamples.current, movementMagnitude].slice(-12);
            }
            const samples = nativeMovementSamples.current;
            const mean = samples.length ? samples.reduce((sum, value) => sum + value, 0) / samples.length : 0;
            const movementVariance = samples.length
              ? samples.reduce((sum, value) => sum + (value - mean) ** 2, 0) / samples.length
              : null;
            const isMotion = movementMagnitude !== null && movementMagnitude >= 0.8;
            setMotionSignal(movementMagnitude === null ? "uncertain" : isMotion ? "motion_detected" : "no_significant_motion");
            setSensorReading({
              capturedAt: sample.capturedAt,
              motionSignal: movementMagnitude === null ? "uncertain" : isMotion ? "motion_detected" : "no_significant_motion",
              orientation: sample.orientation,
              ...(movementMagnitude !== null ? { movementMagnitude } : {}),
              ...(movementVariance !== null ? { movementVariance } : {}),
              ...(sample.headingDegrees !== null
                ? {
                    headingDegrees: sample.headingDegrees,
                    compassDirection: (["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const)[
                      Math.round(sample.headingDegrees / 45) % 8
                    ]
                  }
                : {})
            });
          });
          if (generation !== motionGeneration.current) {
            if (nativeMotionAvailabilityTimer.current !== null) {
              window.clearTimeout(nativeMotionAvailabilityTimer.current);
              nativeMotionAvailabilityTimer.current = null;
            }
            await releaseNativeSensors(listener);
            return;
          }
          nativeSensorListener.current = listener;
          if (generation === motionGeneration.current) updateMotionState("active");
          return;
        } catch (error) {
          nativeStartError = error;
          if (nativeMotionAvailabilityTimer.current !== null) {
            window.clearTimeout(nativeMotionAvailabilityTimer.current);
            nativeMotionAvailabilityTimer.current = null;
          }
          nativeSensorListener.current = null;
        }
        try {
          await motionService.current.start((signal) => {
            if (generation === motionGeneration.current) setMotionSignal(signal);
          }, (reading) => {
            if (generation === motionGeneration.current) setSensorReading(reading);
          }, (supported) => {
            if (generation === motionGeneration.current) setMotionSupported(supported);
          });
          if (generation === motionGeneration.current) updateMotionState("active");
          else motionService.current.stop();
          return;
        } catch (error) {
          const fallbackMessage = nativeStartError instanceof Error
            ? ` Native sensor startup also failed: ${nativeStartError.message}`
            : "";
          throw new Error(`${error instanceof Error ? error.message : "Could not start browser motion sensing."}${fallbackMessage}`);
        }
      }
      await motionService.current.start((signal) => {
        if (generation === motionGeneration.current) setMotionSignal(signal);
      }, (reading) => {
        if (generation === motionGeneration.current) setSensorReading(reading);
      }, (supported) => {
        if (generation === motionGeneration.current) setMotionSupported(supported);
      });
      if (generation === motionGeneration.current) updateMotionState("active");
      else motionService.current.stop();
    } catch (error) {
      if (generation !== motionGeneration.current) return;
      motionRequestedRef.current = false;
      motionStartedByTrackingRef.current = false;
      updateMotionState("unavailable");
      setMotionError(error instanceof Error ? error.message : "Could not start motion sensing.");
    }
  }, [updateMotionState]);

  stopMotionMonitoringRef.current = stopMotionMonitoring;

  useEffect(() => {
    if (activeLocationPreferenceKey.current === alwaysSharePreferenceKey) return;
    activeLocationPreferenceKey.current = alwaysSharePreferenceKey;
    surroundingsRequestRef.current?.abort();
    surroundingsRequestRef.current = null;
    surroundingsAttemptRef.current = null;
    surroundingsFixRef.current = null;
    autoResearchSurroundingsRef.current = false;
    setAutoResearchSurroundingsState(false);
    setSurroundings(null);
    setSurroundingsError(null);
    setSurroundingsState("off");
    requestGeneration.current++;
    oneShotWatchCleanup.current?.();
    setLoading(false);
    trackingRequestedRef.current = false;
    nativeTrackingGeneration.current++;
    clearWatch(watchId);
    void clearNativeLocationWatches(nativeWatchId, nativeBackgroundWatchId).catch((error: unknown) => {
      console.error("Could not stop the previous user's location watchers.", error);
    });
    trackingStateRef.current = "off";
    alwaysShareLocationRef.current = false;
    setTrackingState("off");
    setTrackingMode("foreground");
    setTrackingNotice(null);
    try {
      const enabled = localStorage.getItem(alwaysSharePreferenceKey) === "true";
      alwaysShareLocationRef.current = enabled;
      setAlwaysShareLocation(enabled);
      setAlwaysSharePreferenceLoadedFor(alwaysSharePreferenceKey);
    } catch {
      alwaysShareLocationRef.current = false;
      setAlwaysShareLocation(false);
      setAlwaysSharePreferenceLoadedFor(alwaysSharePreferenceKey);
    }
    setCoords(null);
    setPermission("unknown");
    setError(null);
    latestRef.current = null;
    historyRef.current = [];
    distanceRef.current = 0;
    setHistory([]);
    setMovement("uncertain");
    setDistanceTravelledMeters(0);
    stopMotionMonitoring();
  }, [alwaysSharePreferenceKey, autoResearchPreferenceKey, stopMotionMonitoring]);

  const attachWakeLock = useCallback((sentinel: WakeLockSentinel) => {
    wakeLock.current = sentinel;
    setWakeLockActive(true);
    sentinel.addEventListener("release", () => {
      if (wakeLock.current !== sentinel) return;
      wakeLock.current = null;
      setWakeLockActive(false);
      if (wakeLockDesired.current && document.visibilityState === "visible") {
        window.setTimeout(() => {
          if (wakeLockDesired.current && !wakeLock.current) {
            void wakeLockRetry.current?.().catch((error: unknown) => {
              setWakeLockError(error instanceof Error ? error.message : "Could not reacquire the screen wake lock.");
            });
          }
        }, 500);
      }
    }, { once: true });
  }, []);

  const acquireWakeLock = useCallback(async () => {
    if (!("wakeLock" in navigator)) {
      throw new Error("This browser does not support screen wake lock.");
    }
    if (!window.isSecureContext) {
      throw new Error("Screen wake lock requires HTTPS or localhost.");
    }
    if (!wakeLockDesired.current || document.visibilityState !== "visible") return;
    const sentinel = await navigator.wakeLock.request("screen");
    if (!wakeLockDesired.current || document.visibilityState !== "visible") {
      await sentinel.release();
      return;
    }
    attachWakeLock(sentinel);
  }, [attachWakeLock]);

  const retryWakeLock = useCallback(async () => {
    if (!wakeLockDesired.current || document.visibilityState !== "visible" || wakeLock.current) return;
    try {
      await acquireWakeLock();
      setWakeLockError(null);
    } catch (error) {
      wakeLockDesired.current = false;
      setWakeLockEnabled(false);
      setWakeLockError(error instanceof Error ? error.message : "Could not keep the screen awake.");
    }
  }, [acquireWakeLock]);

  useEffect(() => {
    wakeLockRetry.current = retryWakeLock;
    return () => { wakeLockRetry.current = null; };
  }, [retryWakeLock]);

  const toggleScreenWakeLock = useCallback(async () => {
    setWakeLockError(null);
    if (wakeLockDesired.current) {
      wakeLockDesired.current = false;
      setWakeLockEnabled(false);
      try {
        await wakeLock.current?.release();
      } catch (error) {
        setWakeLockError(error instanceof Error ? error.message : "Could not release the screen wake lock.");
      }
      wakeLock.current = null;
      setWakeLockActive(false);
      return;
    }
    wakeLockDesired.current = true;
    setWakeLockEnabled(true);
    await retryWakeLock();
  }, [retryWakeLock]);

  const activityEstimate = useMemo<ActivityEstimate>(() => {
    const speed = coords && isLocationFresh(coords.timestamp, clock) && coords.accuracy <= 100
      ? coords.speed
      : undefined;
    const speedKmh = speed === undefined ? undefined : speed * 3.6;
    const activeReading = motionSupported === true && motionState === "active" ? sensorReading : null;
    return estimateActivity(speedKmh, activeReading, clock);
  }, [clock, coords, motionState, motionSupported, sensorReading]);

  const recordPosition = useCallback((
    position: GeolocationPosition,
    saveHistory: boolean,
    source: LocationHistoryEntry["source"] = "browser_geolocation",
    replaceConfirmedLocation = false
  ): LocationFix | null => {
    const current = latestRef.current;
    if (!replaceConfirmedLocation && current?.userConfirmed && isLocationFresh(current.timestamp)) {
      return current;
    }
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

    const positionFix: Coordinates = {
      latitude: point.latitude,
      longitude: point.longitude,
      accuracy: Math.max(1, point.accuracy),
      timestamp: new Date(position.timestamp).toISOString(),
      ...(point.altitude !== null && Number.isFinite(point.altitude) ? { altitude: point.altitude } : {}),
      ...(point.heading !== null && Number.isFinite(point.heading) ? { heading: point.heading } : {}),
      ...(point.speed !== null && Number.isFinite(point.speed) && point.speed >= 0 ? { speed: point.speed } : {})
    };
    const fresh = isLocationFresh(positionFix.timestamp);
    let movementState: MovementState = "uncertain";
    let movementSource: LocationMovementSource = "unknown";
    let segmentDistance: number | undefined;
    let deltaMovement: MovementState | null = null;
    const previous = latestRef.current?.userConfirmed ? null : latestRef.current;
    if (previous && fresh && positionFix.accuracy <= 100 && previous.accuracy <= 100) {
      const elapsedMs = Date.parse(positionFix.timestamp) - Date.parse(previous.timestamp);
      if (elapsedMs > 0 && elapsedMs <= MAX_MOVEMENT_GAP_MS) {
        const distance = distanceBetween(previous, positionFix);
        const noiseThreshold = Math.max(12, (previous.accuracy + positionFix.accuracy) / 2);
        if (distance > noiseThreshold) {
          segmentDistance = distance;
        }
        if (elapsedMs <= MAX_MOVEMENT_FIX_GAP_MS) {
          deltaMovement = distance > noiseThreshold ? "moving" : "stationary";
        }
      }
    }
    const speed = positionFix.speed;
    const speedIsReliable = fresh &&
      positionFix.accuracy <= 100 &&
      typeof speed === "number" &&
      Number.isFinite(speed) &&
      speed <= 1000 / 3.6;
    if (deltaMovement === "moving") {
      movementState = "moving";
      movementSource = "location_delta";
    } else if (speedIsReliable && typeof speed === "number" && speed >= 0.5) {
      movementState = "moving";
      movementSource = "location_speed";
    } else if (deltaMovement === "stationary") {
      movementState = "stationary";
      movementSource = "location_delta";
    } else if (speedIsReliable && typeof speed === "number" && speed <= 0.2) {
      movementState = "stationary";
      movementSource = "location_speed";
    }
    const next: LocationFix = { ...positionFix, movementState, movementSource };
    setCoords(next);
    setError(fresh ? null : "The device returned an old location reading. It is shown as last known, not current.");
    setPermission("granted");
    setMovement(movementState);
    latestRef.current = {
      ...next,
      source,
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

  const startMotionForLocationTracking = useCallback(() => {
    if (motionStateRef.current === "active" || motionStateRef.current === "starting") return;
    motionStartedByTrackingRef.current = true;
    void startMotionMonitoring();
  }, [startMotionMonitoring]);

  const request = useCallback((options?: { forceFresh?: boolean }) => new Promise<LocationFix | null>((resolve) => {
    const current = latestRef.current;
    if (!options?.forceFresh && current?.userConfirmed && isLocationFresh(current.timestamp)) {
      resolve(current);
      return;
    }
    if (isNativeApp()) {
      setLoading(true);
      setError(null);
      const generation = ++requestGeneration.current;
      oneShotWatchCleanup.current?.();
      void requestNativeLocationPermission()
        .then((nativePermission) => {
          setPermission(nativePermission);
          if (nativePermission !== "granted") {
            throw new Error("Location permission was not granted. Allow location access in Android or iOS settings.");
          }
          return getNativeCurrentPosition();
        })
        .then((position) => {
          if (generation !== requestGeneration.current) { resolve(null); return; }
          const point = position.coords;
          const browserPosition = {
            coords: {
              latitude: point.latitude,
              longitude: point.longitude,
              accuracy: point.accuracy,
              altitude: point.altitude,
              heading: point.heading,
              speed: point.speed,
              altitudeAccuracy: point.altitudeAccuracy
            },
            timestamp: position.timestamp
          } as GeolocationPosition;
          const next = recordPosition(browserPosition, false, undefined, options?.forceFresh === true);
          setLoading(false);
          resolve(next);
        })
        .catch((error) => {
          if (generation !== requestGeneration.current) { resolve(null); return; }
          setError(error instanceof Error ? error.message : "Could not get your native location.");
          setLoading(false);
          resolve(null);
        });
      return;
    }
    if (!("geolocation" in navigator)) {
      setError("This browser does not support location sharing.");
      resolve(null);
      return;
    }
    setLoading(true);
    setError(null);
    const generation = ++requestGeneration.current;
    oneShotWatchCleanup.current?.();
    let bestPosition: GeolocationPosition | null = null;
    let lastError: string | null = null;
    let watchId: number | null = null;
    let timeoutId: number | null = null;
    let settled = false;
    const finish = (position: GeolocationPosition | null, message?: string) => {
      if (settled) return;
      settled = true;
      if (timeoutId !== null) window.clearTimeout(timeoutId);
      if (watchId !== null) navigator.geolocation.clearWatch(watchId);
      if (oneShotWatchCleanup.current === cancel) oneShotWatchCleanup.current = null;
      if (generation !== requestGeneration.current) {
        resolve(null);
        return;
      }
      if (position) {
        const next = recordPosition(position, false, undefined, options?.forceFresh === true);
        setLoading(false);
        resolve(next);
      } else {
        setError(message ?? lastError ?? "The device did not return a current location.");
        setLoading(false);
        resolve(null);
      }
    };
    const cancel = () => finish(null, "Location request was cancelled.");
    oneShotWatchCleanup.current = cancel;
    try {
      watchId = navigator.geolocation.watchPosition(
        (position) => {
          const age = Date.now() - position.timestamp;
          if (
            !Number.isFinite(position.coords.accuracy) ||
            position.coords.accuracy <= 0 ||
            !Number.isFinite(position.timestamp) ||
            age < -60_000 ||
            age > STALE_AFTER_MS
          ) return;
          if (!bestPosition || position.coords.accuracy < bestPosition.coords.accuracy) {
            bestPosition = position;
          }
          if (position.coords.accuracy <= 100) finish(position);
        },
        (err) => {
          lastError = MESSAGES[err.code] ?? "Could not get your location.";
          if (err.code === 1) {
            setPermission("denied");
            finish(null, lastError);
          }
        },
        { enableHighAccuracy: true, timeout: 30000, maximumAge: 0 }
      );
      if (settled) {
        navigator.geolocation.clearWatch(watchId);
        return;
      }
      timeoutId = window.setTimeout(() => finish(bestPosition), 30000);
    } catch (watchError) {
      finish(null, watchError instanceof Error ? watchError.message : "Could not start location updates.");
    }
  }), [recordPosition]);

  const startTracking = useCallback(() => {
    if (isNativeApp()) {
      if (trackingRequestedRef.current && (
        trackingStateRef.current === "starting" || trackingStateRef.current === "active"
      )) return;
      if (trackingStateRef.current === "off") {
        if (!latestRef.current?.userConfirmed) latestRef.current = null;
        distanceRef.current = 0;
        setDistanceTravelledMeters(0);
      }
      startMotionForLocationTracking();
      const generation = ++nativeTrackingGeneration.current;
      trackingRequestedRef.current = true;
      trackingStateRef.current = "starting";
      setTrackingState("starting");
      setTrackingMode("foreground");
      setTrackingNotice(null);
      setError(null);
      void (async () => {
        let foregroundFallbackStarted = false;
        const isCurrentGeneration = () =>
          generation === nativeTrackingGeneration.current && trackingRequestedRef.current;
        const asGeolocationPosition = (
          point: {
            latitude: number;
            longitude: number;
            accuracy: number;
            altitude: number | null;
            heading?: number | null;
            bearing?: number | null;
            speed: number | null;
            altitudeAccuracy?: number | null;
          },
          timestamp: number
        ): GeolocationPosition => ({
          coords: {
            latitude: point.latitude,
            longitude: point.longitude,
            accuracy: point.accuracy,
            altitude: point.altitude,
            heading: point.heading ?? point.bearing ?? null,
            speed: point.speed,
            altitudeAccuracy: point.altitudeAccuracy ?? null
          },
          timestamp
        } as GeolocationPosition);
        const onBackgroundPosition = (position: BackgroundLocation) => {
          if (!isCurrentGeneration()) return;
          recordPosition(asGeolocationPosition(position, position.time ?? Date.now()), true, "native_background_geolocation", true);
        };
        const onForegroundPosition = (position: NativePosition) => {
          if (!isCurrentGeneration()) return;
          recordPosition(asGeolocationPosition(position.coords, position.timestamp), true, "native_geolocation", true);
        };
        const startForegroundFallback = async (reason: string) => {
          if (foregroundFallbackStarted || !isCurrentGeneration()) return;
          foregroundFallbackStarted = true;
          setTrackingNotice(reason);
          try {
            if (nativeBackgroundWatchId.current) {
              const backgroundId = nativeBackgroundWatchId.current;
              await stopNativeBackgroundLocation(backgroundId);
              if (nativeBackgroundWatchId.current === backgroundId) nativeBackgroundWatchId.current = null;
            }
            if (!isCurrentGeneration()) return;
            const id = await watchNativePosition(onForegroundPosition, (error) => {
              if (isCurrentGeneration()) setError(`Native foreground location update failed: ${error.message}`);
            });
            if (!isCurrentGeneration()) {
              await clearNativeWatch(id);
              return;
            }
            nativeWatchId.current = id;
            trackingStateRef.current = "active";
            setTrackingState("active");
            setTrackingMode("foreground");
            setTrackingNotice(`${reason} Tracking continues only while the app is in the foreground.`);
          } catch (error) {
            if (!isCurrentGeneration()) return;
            stopTracking();
            trackingRequestedRef.current = false;
            trackingStateRef.current = "off";
            setTrackingState("off");
            setTrackingMode("foreground");
            setTrackingNotice(null);
            stopMotionStartedByTracking();
            setError(error instanceof Error ? error.message : "Could not start native foreground location tracking.");
          }
        };

        try {
          await clearNativeLocationWatches(nativeWatchId, nativeBackgroundWatchId);
          const nativePermission = await requestNativeLocationPermission();
          setPermission(nativePermission);
          if (nativePermission !== "granted") {
            throw new Error("Location permission was not granted. Allow location access in Android or iOS settings.");
          }
          if (!isCurrentGeneration()) return;

          let notificationsAllowed = false;
          try {
            notificationsAllowed = await requestNativeBackgroundNotificationPermission();
          } catch (error) {
            if (!isCurrentGeneration()) return;
            await startForegroundFallback(
              `Background notification permission could not be checked: ${error instanceof Error ? error.message : "permission check failed."}`
            );
            return;
          }
          if (!isCurrentGeneration()) return;
          if (!notificationsAllowed) {
            await startForegroundFallback("Background tracking needs notification permission on this Android version.");
            return;
          }

          try {
            const id = await startNativeBackgroundLocation(
              onBackgroundPosition,
              (error) => { void startForegroundFallback(`Background location failed: ${error.message}`); }
            );
            if (!isCurrentGeneration() || foregroundFallbackStarted) {
              await stopNativeBackgroundLocation(id);
              return;
            }
            nativeBackgroundWatchId.current = id;
            trackingStateRef.current = "active";
            setTrackingState("active");
            setTrackingMode("background");
            setTrackingNotice(null);
          } catch (error) {
            if (!isCurrentGeneration()) return;
            await startForegroundFallback(
              `Background location is unavailable: ${error instanceof Error ? error.message : "permission or platform support is unavailable."}`
            );
          }
        } catch (error) {
          if (!isCurrentGeneration()) return;
          stopTracking();
          trackingRequestedRef.current = false;
          trackingStateRef.current = "off";
          setTrackingState("off");
          setTrackingMode("foreground");
          setTrackingNotice(null);
          stopMotionStartedByTracking();
          setError(error instanceof Error ? error.message : "Could not start native location tracking.");
        }
      })();
      return;
    }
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
      if (!latestRef.current?.userConfirmed) latestRef.current = null;
      distanceRef.current = 0;
      setDistanceTravelledMeters(0);
    }
    startMotionForLocationTracking();
    clearWatch(watchId);
    setError(null);
    trackingStateRef.current = "active";
    setTrackingState("active");
    setTrackingMode("foreground");
    setTrackingNotice(null);
    try {
      watchId.current = navigator.geolocation.watchPosition(
        (position) => { recordPosition(position, true, undefined, true); },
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
  }, [recordPosition, startMotionForLocationTracking, stopMotionStartedByTracking, stopTracking]);

  const enableAlwaysShareLocation = useCallback(() => {
    alwaysShareLocationRef.current = true;
    setAlwaysShareLocation(true);
    setAlwaysSharePreferenceLoadedFor(alwaysSharePreferenceKey);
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
    const automaticResearchWasEnabled = autoResearchSurroundingsRef.current;
    requestGeneration.current++;
    stopTracking();
    setLoading(false);
    setCoords(null);
    setError(null);
    clearHistory();
    if (!automaticResearchWasEnabled) clearSurroundings();
  }, [clearHistory, clearSurroundings, stopTracking]);

  const confirmLocation = useCallback((latitude: number, longitude: number, plusCode?: string) => {
    if (
      !Number.isFinite(latitude) || latitude < -90 || latitude > 90 ||
      !Number.isFinite(longitude) || longitude < -180 || longitude > 180
    ) {
      setError("Invalid confirmed location coordinates.");
      return;
    }

    requestGeneration.current++;
    oneShotWatchCleanup.current?.();
    setLoading(false);

    const now = new Date().toISOString();
    const confirmedFix: LocationFix = {
      latitude,
      longitude,
      accuracy: 10, // User-confirmed location is treated as high accuracy
      timestamp: now,
      movementState: "stationary",
      movementSource: "unknown",
      userConfirmed: true,
      ...(plusCode ? { plusCode } : {})
    };

    setCoords(confirmedFix);
    setError(null);
    setPermission("granted");
    setMovement("stationary");

    latestRef.current = {
      ...confirmedFix,
      source: isNativeApp() ? "native_geolocation" : "browser_geolocation",
      movement: "stationary",
      confidence: "high"
    };

    clearSurroundings();
  }, [clearSurroundings]);

  const discardConfirmedLocation = useCallback(() => {
    if (!latestRef.current?.userConfirmed) return;
    latestRef.current = null;
    setCoords(null);
    setMovement("uncertain");
  }, []);
  const currentAlwaysShareLocation = alwaysSharePreferenceLoadedFor === alwaysSharePreferenceKey && alwaysShareLocation;
  const currentAutoResearchSurroundings = autoResearchPreferenceLoadedFor === autoResearchPreferenceKey && autoResearchSurroundings;
  const currentShareMotionTelemetry = motionTelemetryPreferenceLoadedFor === motionTelemetryPreferenceKey && shareMotionTelemetry;

  useEffect(() => {
    const timer = window.setInterval(() => setClock(Date.now()), 15000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!coords || !isLocationFresh(coords.timestamp, clock)) setMovement("uncertain");
  }, [coords, clock]);

  useEffect(() => {
    if (!currentAutoResearchSurroundings || !currentAlwaysShareLocation) {
      setSurroundingsState("off");
      return;
    }
    if (
      trackingState !== "active" ||
      !coords ||
      !isLocationFresh(coords.timestamp, clock)
    ) {
      setSurroundingsState("idle");
      return;
    }
    if (coords.accuracy > SURROUNDINGS_MAX_ACCURACY_METERS) {
      setSurroundingsState("error");
      setSurroundingsError("Automatic surroundings research needs a fresh device fix accurate to ±100 m or better.");
      return;
    }

    const previousAttempt = surroundingsAttemptRef.current;
    if (previousAttempt && Date.now() - previousAttempt.at < SURROUNDINGS_REFRESH_COOLDOWN_MS) return;
    if (surroundings && surroundingsFixRef.current) {
      const currentResultsFresh = Date.now() - Date.parse(surroundings.retrievedAt ?? "") <= SURROUNDINGS_MAX_AGE_MS;
      const remainedNearby = distanceBetween(surroundingsFixRef.current, coords) <=
        Math.max(SURROUNDINGS_MIN_MOVEMENT_METERS, surroundingsFixRef.current.accuracy + coords.accuracy);
      if (currentResultsFresh && remainedNearby) return;
    }

    const controller = new AbortController();
    surroundingsRequestRef.current = controller;
    const fix = coords;
    surroundingsAttemptRef.current = { at: Date.now(), fix };
    setSurroundingsError(null);
    setSurroundingsState("searching");
    void api<Nearby>("/location/nearby", {
      method: "POST",
      signal: controller.signal,
      body: {
        latitude: fix.latitude,
        longitude: fix.longitude,
        accuracy: fix.accuracy,
        timestamp: fix.timestamp,
        category: "places",
        radiusMeters: SURROUNDINGS_RADIUS_METERS
      }
    }).then((result) => {
      if (controller.signal.aborted || surroundingsRequestRef.current !== controller) return;
      const latest = latestRef.current ?? coords;
      const stillSameArea = latest && isLocationFresh(latest.timestamp) &&
        distanceBetween(fix, latest) <= Math.max(
          SURROUNDINGS_MIN_MOVEMENT_METERS,
          fix.accuracy + latest.accuracy
        );
      if (!autoResearchSurroundingsRef.current || !alwaysShareLocationRef.current || !stillSameArea) {
        setSurroundingsState("idle");
        return;
      }
      surroundingsFixRef.current = fix;
      setSurroundings(result);
      setSurroundingsState("ready");
    }).catch((error: unknown) => {
      if (controller.signal.aborted || surroundingsRequestRef.current !== controller) return;
      setSurroundingsState("error");
      setSurroundingsError(error instanceof Error ? error.message : "Could not research nearby places.");
    }).finally(() => {
      if (surroundingsRequestRef.current === controller) surroundingsRequestRef.current = null;
    });
  }, [
    clock, coords, currentAlwaysShareLocation, currentAutoResearchSurroundings,
    surroundings, trackingState
  ]);

  useEffect(() => {
    const fix = surroundingsFixRef.current;
    if (!surroundings || !fix) return;
    const retrievedAt = Date.parse(surroundings.retrievedAt ?? "");
    const expired = !Number.isFinite(retrievedAt) || Date.now() - retrievedAt > SURROUNDINGS_MAX_AGE_MS;
    const fixIsFresh = coords ? isLocationFresh(coords.timestamp, clock) : false;
    const fixIsTooImprecise = Boolean(
      coords && fixIsFresh && coords.accuracy > SURROUNDINGS_MAX_ACCURACY_METERS
    );
    const moved = !coords || !fixIsFresh || fixIsTooImprecise ||
      distanceBetween(fix, coords) > Math.max(SURROUNDINGS_MIN_MOVEMENT_METERS, fix.accuracy + coords.accuracy);
    if (expired || moved) {
      surroundingsFixRef.current = null;
      setSurroundings(null);
      setSurroundingsState(autoResearchSurroundingsRef.current
        ? fixIsTooImprecise ? "error" : "idle"
        : "off");
    }
  }, [autoResearchPreferenceLoadedFor, coords, clock, surroundings]);

  useEffect(() => {
    if (isNativeApp()) return;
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
    if (!isNativeApp()) return;
    let active = true;
    void checkNativeLocationPermission().then((status) => {
      if (!active) return;
      setPermission(status);
      if (status === "denied") stopTracking();
    }).catch((error: unknown) => {
      if (active) setError(`Could not check native location permission: ${error instanceof Error ? error.message : "permission check failed."}`);
    });
    return () => { active = false; };
  }, [stopTracking]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible" && isNativeApp()) {
        void checkNativeLocationPermission().then((status) => {
          setPermission(status);
          if (status === "denied") stopTracking();
        }).catch((error: unknown) => {
          setError(`Could not refresh native location permission: ${error instanceof Error ? error.message : "permission check failed."}`);
        });
      }
      if (document.visibilityState === "hidden") {
        if (!isNativeApp() && trackingStateRef.current === "active") {
          clearWatch(watchId);
          trackingStateRef.current = "paused";
          setTrackingState("paused");
        }
        if (!isNativeApp() || trackingStateRef.current !== "active") {
          pauseMotionMonitoring();
        }
      } else {
        if (
          trackingRequestedRef.current &&
          trackingStateRef.current !== "active" &&
          trackingStateRef.current !== "starting"
        ) startTracking();
        if (motionRequestedRef.current && motionStateRef.current === "paused") {
          void startMotionMonitoring();
        }
        if (wakeLockDesired.current && !wakeLock.current) void retryWakeLock();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => document.removeEventListener("visibilitychange", onVisibilityChange);
  }, [pauseMotionMonitoring, retryWakeLock, startMotionMonitoring, startTracking, stopTracking]);

  useEffect(() => {
    if (alwaysSharePreferenceLoadedFor !== alwaysSharePreferenceKey) return;
    alwaysShareLocationRef.current = alwaysShareLocation;
    if (
      alwaysShareLocation &&
      document.visibilityState === "visible" &&
      trackingStateRef.current !== "active" &&
      trackingStateRef.current !== "starting"
    ) {
      startTracking();
    }
  }, [alwaysShareLocation, alwaysSharePreferenceLoadedFor, alwaysSharePreferenceKey, startTracking]);

  useEffect(() => () => {
    surroundingsRequestRef.current?.abort();
    requestGeneration.current++;
    oneShotWatchCleanup.current?.();
    nativeTrackingGeneration.current++;
    trackingRequestedRef.current = false;
    clearWatch(watchId);
    void clearNativeLocationWatches(nativeWatchId, nativeBackgroundWatchId).catch((error: unknown) => {
      console.error("Could not confirm native location tracking stopped during cleanup.", error);
    });
    motionGeneration.current++;
    motionService.current.stop();
    const listener = nativeSensorListener.current;
    nativeSensorListener.current = null;
    void releaseNativeSensors(listener).catch((error: unknown) => {
      console.error("Could not fully stop native motion sensing during cleanup.", error);
    });
    void wakeLock.current?.release().catch((error: unknown) => {
      console.error("Could not release screen wake lock during cleanup.", error);
    });
  }, []);

  const value = useMemo(() => ({
    coords,
    isCurrent,
    loading,
    error,
    permission,
    trackingState,
    trackingMode,
    trackingNotice,
    alwaysShareLocation: currentAlwaysShareLocation,
    autoResearchSurroundings: currentAutoResearchSurroundings,
    surroundings,
    surroundingsState,
    surroundingsError,
    setAutoResearchSurroundings,
    shareMotionTelemetry: currentShareMotionTelemetry,
    setShareMotionTelemetry: setMotionTelemetryConsent,
    history,
    movement,
    distanceTravelledMeters,
    motionState,
    motionSupported,
    deviceFormFactor,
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
    clear,
    confirmLocation,
    discardConfirmedLocation
  }), [
    coords, isCurrent, loading, error, permission, trackingState, trackingMode, trackingNotice,
    currentAlwaysShareLocation, currentAutoResearchSurroundings, surroundings, surroundingsState, surroundingsError,
    setAutoResearchSurroundings, currentShareMotionTelemetry, setMotionTelemetryConsent, history, movement,
    distanceTravelledMeters, motionState, motionSupported, deviceFormFactor, motionSignal, motionError, request, startTracking,
    pauseTracking, stopTracking, enableAlwaysShareLocation, disableAlwaysShareLocation,
    startMotionMonitoring, stopMotionMonitoring, sensorReading, activityEstimate,
    wakeLockEnabled, wakeLockActive, wakeLockError, toggleScreenWakeLock, clearHistory, clear, confirmLocation,
    discardConfirmedLocation
  ]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useDeviceLocation() {
  const value = useContext(Ctx);
  if (!value) throw new Error("useDeviceLocation must be used inside LocationProvider");
  return value;
}
