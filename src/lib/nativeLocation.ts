import { Capacitor, registerPlugin } from "@capacitor/core";
import { Geolocation, type Position } from "@capacitor/geolocation";
import { LocalNotifications } from "@capacitor/local-notifications";
import type { BackgroundGeolocationPlugin, Location } from "@capacitor-community/background-geolocation";

const BackgroundGeolocation = registerPlugin<BackgroundGeolocationPlugin>("BackgroundGeolocation");

export const isNativeApp = () => Capacitor.isNativePlatform();

export type NativeLocationPermission = "granted" | "prompt" | "denied";

function normalizePermission(permission: string): NativeLocationPermission {
  if (permission === "granted") return "granted";
  if (permission === "denied") return "denied";
  return "prompt";
}

export async function checkNativeLocationPermission(): Promise<NativeLocationPermission> {
  if (!isNativeApp()) return "prompt";
  const status = await Geolocation.checkPermissions();
  return normalizePermission(status.location);
}

export async function requestNativeLocationPermission(): Promise<NativeLocationPermission> {
  if (!isNativeApp()) return "prompt";
  const permission = await checkNativeLocationPermission();
  if (permission === "granted") return permission;
  const requested = await Geolocation.requestPermissions({ permissions: ["location"] });
  return normalizePermission(requested.location);
}

export async function requestNativeBackgroundNotificationPermission(): Promise<boolean> {
  if (Capacitor.getPlatform() !== "android") return true;
  const status = await LocalNotifications.checkPermissions();
  if (status.display === "granted") return true;
  const requested = await LocalNotifications.requestPermissions();
  return requested.display === "granted";
}

export async function getNativeCurrentPosition(): Promise<Position> {
  const permission = await requestNativeLocationPermission();
  if (permission !== "granted") {
    throw new Error("Location permission was not granted. Allow location access in Android or iOS settings.");
  }

  return new Promise((resolve, reject) => {
    let watchId: string | null = null;
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let bestPosition: Position | null = null;
    let lastError: Error | null = null;
    let settled = false;

    const finish = (position: Position | null, error?: Error) => {
      if (settled) return;
      settled = true;
      if (timeoutId) clearTimeout(timeoutId);
      const complete = () => {
        if (position) resolve(position);
        else reject(error ?? lastError ?? new Error("The device did not return a current location."));
      };
      if (!watchId) {
        complete();
        return;
      }
      void Geolocation.clearWatch({ id: watchId }).then(complete, (cleanupError: unknown) => {
        reject(new Error(
          `The location watch could not be stopped: ${cleanupError instanceof Error ? cleanupError.message : "unknown cleanup error"}`
        ));
      });
    };

    timeoutId = setTimeout(() => finish(bestPosition), 30000);
    void Geolocation.watchPosition(
      {
        enableHighAccuracy: true,
        timeout: 30000,
        maximumAge: 0,
        minimumUpdateInterval: 1000,
        enableLocationFallback: true
      },
      (position, error) => {
        if (error) {
          lastError = error;
          return;
        }
        const age = position ? Date.now() - position.timestamp : Infinity;
        if (
          !position ||
          !Number.isFinite(position.coords.latitude) ||
          !Number.isFinite(position.coords.longitude) ||
          !Number.isFinite(position.coords.accuracy) ||
          position.coords.accuracy <= 0 ||
          !Number.isFinite(position.timestamp) ||
          age < -60_000 ||
          age > 2 * 60 * 1000
        ) return;

        if (!bestPosition || position.coords.accuracy < bestPosition.coords.accuracy) {
          bestPosition = position;
        }
        if (position.coords.accuracy <= 100) finish(position);
      }
    ).then((id) => {
      watchId = id;
      if (settled) {
        void Geolocation.clearWatch({ id }).catch((cleanupError: unknown) => {
          console.error("Could not clear a completed one-time native location watch.", cleanupError);
        });
        return;
      }
      if (bestPosition?.coords.accuracy && bestPosition.coords.accuracy <= 100) finish(bestPosition);
    }).catch((error: unknown) => {
      finish(null, error instanceof Error ? error : new Error("Could not start native location updates."));
    });
  });
}

export async function watchNativePosition(
  onPosition: (position: Position) => void,
  onError: (error: Error) => void
) {
  const permission = await requestNativeLocationPermission();
  if (permission !== "granted") {
    throw new Error("Location permission was not granted. Allow location access in Android or iOS settings.");
  }
  return Geolocation.watchPosition(
    { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 },
    (position, error) => {
      if (error) {
        onError(error);
        return;
      }
      if (position) onPosition(position);
    }
  );
}

export async function clearNativeWatch(id: string) {
  await Geolocation.clearWatch({ id });
}

export async function startNativeBackgroundLocation(
  onPosition: (position: Location) => void,
  onError: (error: Error) => void
) {
  const permission = await requestNativeLocationPermission();
  if (permission !== "granted") {
    throw new Error("Location permission was not granted. Allow location access in Android or iOS settings.");
  }
  return BackgroundGeolocation.addWatcher({
    backgroundMessage: "DreamLine AI is keeping your device location current while you explicitly enable tracking.",
    backgroundTitle: "DreamLine AI location tracking",
    requestPermissions: true,
    stale: false,
    distanceFilter: 10
  }, (position, error) => {
    if (error) onError(error);
    else if (position) onPosition(position);
  });
}

export async function stopNativeBackgroundLocation(id: string) {
  await BackgroundGeolocation.removeWatcher({ id });
}

export async function openNativeLocationSettings() {
  await BackgroundGeolocation.openSettings();
}
