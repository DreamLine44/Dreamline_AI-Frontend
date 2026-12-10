export type DeviceMotionSignal = "uncertain" | "motion_detected" | "no_significant_motion";
export type DeviceOrientation = "flat" | "upright" | "tilted" | "unknown";
export type CompassDirection = "N" | "NE" | "E" | "SE" | "S" | "SW" | "W" | "NW";

export interface DeviceSensorReading {
  capturedAt: string;
  motionSignal: DeviceMotionSignal;
  orientation: DeviceOrientation;
  headingDegrees?: number;
  compassDirection?: CompassDirection;
  movementMagnitude?: number;
}

type MotionPermissionConstructor = typeof DeviceMotionEvent & {
  requestPermission?: () => Promise<PermissionState>;
};
type ExtendedOrientationEvent = DeviceOrientationEvent & { webkitCompassHeading?: number };

function compassDirection(degrees: number): CompassDirection {
  return (["N", "NE", "E", "SE", "S", "SW", "W", "NW"] as const)[Math.round(degrees / 45) % 8];
}

function orientationFor(beta: number | null, gamma: number | null): DeviceOrientation {
  if (beta === null || gamma === null || !Number.isFinite(beta) || !Number.isFinite(gamma)) return "unknown";
  if (Math.abs(beta) <= 20 && Math.abs(gamma) <= 20) return "flat";
  if (Math.abs(beta) >= 50 && Math.abs(beta) <= 130 && Math.abs(gamma) <= 35) return "upright";
  return "tilted";
}

export class DeviceMotionService {
  private motionListener: ((event: DeviceMotionEvent) => void) | null = null;
  private orientationListener: ((event: DeviceOrientationEvent) => void) | null = null;
  private quietTimer: number | null = null;

  async start(
    onSignal: (signal: DeviceMotionSignal) => void,
    onReading: (reading: DeviceSensorReading) => void
  ) {
    this.stop();
    if (!window.isSecureContext) {
      throw new Error("Motion sensing requires a secure connection (HTTPS or localhost).");
    }

    const motionConstructor = window.DeviceMotionEvent as MotionPermissionConstructor | undefined;
    const orientationConstructor = window.DeviceOrientationEvent;
    if (!motionConstructor && !orientationConstructor) {
      throw new Error("This browser does not provide motion or orientation sensors.");
    }
    if (typeof motionConstructor?.requestPermission === "function") {
      const permission = await motionConstructor.requestPermission();
      if (permission !== "granted") throw new Error("Motion sensor permission was not granted.");
    }

    let reading: DeviceSensorReading = {
      capturedAt: new Date().toISOString(),
      motionSignal: "uncertain",
      orientation: "unknown"
    };
    let previous: { x: number; y: number; z: number } | null = null;
    let hasUsableReadings = false;
    let lastMotionAt = Date.now();
    let lastUsableReadingAt = 0;
    let lastPublishedAt = 0;

    const publish = (next: Partial<DeviceSensorReading>, force = false) => {
      reading = { ...reading, ...next, capturedAt: new Date().toISOString() };
      const now = Date.now();
      if (!force && now - lastPublishedAt < 500) return;
      lastPublishedAt = now;
      onReading(reading);
    };

    if (motionConstructor) {
      this.motionListener = (event) => {
        const acceleration = event.acceleration ?? event.accelerationIncludingGravity;
        const { x, y, z } = acceleration ?? {};
        if (![x, y, z].every((value) => typeof value === "number" && Number.isFinite(value))) {
          publish({ motionSignal: "uncertain", movementMagnitude: undefined });
          return;
        }
        const current = { x: x as number, y: y as number, z: z as number };
        hasUsableReadings = true;
        lastUsableReadingAt = Date.now();
        const movementMagnitude = previous
          ? Math.hypot(current.x - previous.x, current.y - previous.y, current.z - previous.z)
          : 0;
        if (movementMagnitude >= 0.8) {
          lastMotionAt = Date.now();
          onSignal("motion_detected");
          publish({ motionSignal: "motion_detected", movementMagnitude });
        } else {
          publish({ movementMagnitude });
        }
        previous = current;
      };
      window.addEventListener("devicemotion", this.motionListener);
    }

    this.orientationListener = (event) => {
      const extended = event as ExtendedOrientationEvent;
      const compassCandidate = extended.webkitCompassHeading;
      const rawHeading = typeof compassCandidate === "number" && Number.isFinite(compassCandidate)
        ? compassCandidate
        : event.absolute && event.alpha !== null
          ? (360 - event.alpha) % 360
          : null;
      const headingDegrees = rawHeading === null || !Number.isFinite(rawHeading)
        ? undefined
        : (rawHeading + 360) % 360;
      publish({
        orientation: orientationFor(event.beta, event.gamma),
        ...(headingDegrees === undefined
          ? { headingDegrees: undefined, compassDirection: undefined }
          : { headingDegrees, compassDirection: compassDirection(headingDegrees) })
      });
    };
    window.addEventListener("deviceorientation", this.orientationListener);
    window.addEventListener("deviceorientationabsolute", this.orientationListener as EventListener);
    onSignal("uncertain");
    publish({}, true);
    this.quietTimer = window.setInterval(() => {
      const signal: DeviceMotionSignal = hasUsableReadings
        && Date.now() - lastUsableReadingAt <= 4000
        && Date.now() - lastMotionAt >= 5000
        ? "no_significant_motion"
        : "uncertain";
      onSignal(signal);
      publish({ motionSignal: signal }, true);
    }, 2000);
  }

  stop() {
    if (this.motionListener) {
      window.removeEventListener("devicemotion", this.motionListener);
      this.motionListener = null;
    }
    if (this.orientationListener) {
      window.removeEventListener("deviceorientation", this.orientationListener);
      window.removeEventListener("deviceorientationabsolute", this.orientationListener as EventListener);
      this.orientationListener = null;
    }
    if (this.quietTimer !== null) {
      window.clearInterval(this.quietTimer);
      this.quietTimer = null;
    }
  }
}
