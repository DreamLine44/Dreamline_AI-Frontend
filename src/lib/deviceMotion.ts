export type DeviceMotionSignal = "uncertain" | "motion_detected" | "no_significant_motion";
export type DeviceOrientation = "flat" | "upright" | "tilted" | "unknown";
export type CompassDirection = "N" | "NE" | "E" | "SE" | "S" | "SW" | "W" | "NW";
export type ActivityEstimate = "STATIONARY" | "HANDLING_OR_TILTING" | "WALKING" | "RUNNING" | "IN_VEHICLE" | "UNKNOWN";

export interface DeviceSensorReading {
  capturedAt: string;
  motionSignal: DeviceMotionSignal;
  orientation: DeviceOrientation;
  headingDegrees?: number;
  compassDirection?: CompassDirection;
  movementMagnitude?: number;
  movementVariance?: number;
}

export function estimateActivity(
  speedKmh: number | undefined,
  sensorReading: DeviceSensorReading | null,
  now = Date.now()
): ActivityEstimate {
  if (speedKmh === undefined || !Number.isFinite(speedKmh) || speedKmh < 0 || speedKmh > 1000) {
    return "UNKNOWN";
  }

  const readingAge = sensorReading ? now - Date.parse(sensorReading.capturedAt) : Infinity;
  const readingIsFresh = Number.isFinite(readingAge) && readingAge >= -60_000 && readingAge <= 4_000;
  const varianceIndicatesMovement = readingIsFresh &&
    sensorReading?.movementVariance !== undefined &&
    sensorReading.movementVariance >= 0.08;
  const motionDetected = readingIsFresh && (
    sensorReading?.motionSignal === "motion_detected" || varianceIndicatesMovement
  );

  if (speedKmh > 15) return "IN_VEHICLE";
  if (speedKmh < 1) {
    if (motionDetected) return "HANDLING_OR_TILTING";
    if (!readingIsFresh || sensorReading?.motionSignal === "no_significant_motion") return "STATIONARY";
    return "UNKNOWN";
  }
  if (readingIsFresh && !motionDetected && sensorReading?.motionSignal !== "uncertain") return "UNKNOWN";
  if (speedKmh < 7) return "WALKING";
  return "RUNNING";
}

type SensorPermissionConstructor = typeof DeviceMotionEvent & {
  requestPermission?: () => Promise<PermissionState>;
};
type OrientationPermissionConstructor = typeof DeviceOrientationEvent & {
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
  private availabilityTimer: number | null = null;

  async start(
    onSignal: (signal: DeviceMotionSignal) => void,
    onReading: (reading: DeviceSensorReading) => void,
    onMotionSupport: (supported: boolean) => void = () => {}
  ) {
    this.stop();
    if (!window.isSecureContext) {
      throw new Error("Motion sensing requires a secure connection (HTTPS or localhost).");
    }

    const motionConstructor = window.DeviceMotionEvent as SensorPermissionConstructor | undefined;
    const orientationConstructor = window.DeviceOrientationEvent as OrientationPermissionConstructor | undefined;
    if (!motionConstructor && !orientationConstructor) {
      onMotionSupport(false);
      throw new Error("This browser does not provide motion or orientation sensors.");
    }
    const permissionRequests: Array<{ kind: "motion" | "orientation"; request: Promise<PermissionState> }> = [];
    if (typeof motionConstructor?.requestPermission === "function") {
      permissionRequests.push({ kind: "motion", request: motionConstructor.requestPermission() });
    }
    if (typeof orientationConstructor?.requestPermission === "function") {
      permissionRequests.push({ kind: "orientation", request: orientationConstructor.requestPermission() });
    }
    const permissionResults = await Promise.all(permissionRequests.map(async ({ kind, request }) => {
      try {
        return { kind, permission: await request };
      } catch {
        return { kind, permission: "denied" as PermissionState };
      }
    }));
    if (permissionResults.some(({ kind, permission }) => kind === "motion" && permission !== "granted")) {
      throw new Error("Motion sensor permission was not granted.");
    }

    let reading: DeviceSensorReading = {
      capturedAt: new Date().toISOString(),
      motionSignal: "uncertain",
      orientation: "unknown"
    };
    let previous: { x: number; y: number; z: number } | null = null;
    let gravityEstimate: { x: number; y: number; z: number } | null = null;
    let hasUsableReadings = false;
    let movementSamples: number[] = [];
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
        const isUsable = (value: DeviceMotionEvent["acceleration"]) =>
          value && [value.x, value.y, value.z].every((axis) => typeof axis === "number" && Number.isFinite(axis));
        const linearAcceleration = isUsable(event.acceleration) ? event.acceleration : null;
        const accelerationIncludingGravity = !linearAcceleration && isUsable(event.accelerationIncludingGravity)
          ? event.accelerationIncludingGravity
          : null;
        const acceleration = linearAcceleration ?? accelerationIncludingGravity;
        if (!acceleration) {
          publish({ motionSignal: "uncertain", movementMagnitude: undefined });
          return;
        }
        const measured = {
          x: acceleration.x as number,
          y: acceleration.y as number,
          z: acceleration.z as number
        };
        let current = measured;
        if (accelerationIncludingGravity) {
          gravityEstimate = gravityEstimate
            ? {
                x: gravityEstimate.x * 0.8 + measured.x * 0.2,
                y: gravityEstimate.y * 0.8 + measured.y * 0.2,
                z: gravityEstimate.z * 0.8 + measured.z * 0.2
              }
            : measured;
          current = {
            x: measured.x - gravityEstimate.x,
            y: measured.y - gravityEstimate.y,
            z: measured.z - gravityEstimate.z
          };
        }
        if (!hasUsableReadings) onMotionSupport(true);
        hasUsableReadings = true;
        lastUsableReadingAt = Date.now();
        const movementMagnitude = previous
          ? Math.hypot(current.x - previous.x, current.y - previous.y, current.z - previous.z)
          : 0;
        movementSamples = [...movementSamples, movementMagnitude].slice(-12);
        const mean = movementSamples.reduce((sum, sample) => sum + sample, 0) / movementSamples.length;
        const movementVariance = movementSamples.reduce((sum, sample) => sum + (sample - mean) ** 2, 0) / movementSamples.length;
        if (movementMagnitude >= 0.8) {
          lastMotionAt = Date.now();
          onSignal("motion_detected");
          publish({ motionSignal: "motion_detected", movementMagnitude, movementVariance });
        } else {
          publish({ movementMagnitude, movementVariance });
        }
        previous = current;
      };
      window.addEventListener("devicemotion", this.motionListener);
      this.availabilityTimer = window.setTimeout(() => {
        if (!hasUsableReadings) onMotionSupport(false);
      }, 5000);
    } else {
      onMotionSupport(false);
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
    if (this.availabilityTimer !== null) {
      window.clearTimeout(this.availabilityTimer);
      this.availabilityTimer = null;
    }
  }
}
