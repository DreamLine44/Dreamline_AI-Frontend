import { Capacitor, registerPlugin } from "@capacitor/core";

export interface NativeSensorSample {
  capturedAt: string;
  accelerationX: number | null;
  accelerationY: number | null;
  accelerationZ: number | null;
  rotationX: number | null;
  rotationY: number | null;
  rotationZ: number | null;
  headingDegrees: number | null;
  orientation: "flat" | "upright" | "tilted" | "unknown";
}

interface NativeSensorPlugin {
  start(options?: { intervalMs?: number }): Promise<{ started: true }>;
  stop(): Promise<{ stopped: true }>;
  getSample(): Promise<NativeSensorSample>;
  addListener(
    eventName: "sample",
    listener: (sample: NativeSensorSample) => void
  ): Promise<{ remove: () => Promise<void> }>;
}

const NativeSensors = registerPlugin<NativeSensorPlugin>("NativeSensors");

export const isNativeSensorsAvailable = () =>
  Capacitor.getPlatform() === "android";

export async function startNativeSensorStream(listener: (sample: NativeSensorSample) => void) {
  if (!isNativeSensorsAvailable()) throw new Error("Native sensors are available only inside the Android app.");
  await NativeSensors.start({ intervalMs: 500 });
  try {
    return await NativeSensors.addListener("sample", listener);
  } catch (error) {
    try {
      await NativeSensors.stop();
    } catch (stopError) {
      const startMessage = error instanceof Error ? error.message : "Could not register the native sensor listener.";
      const stopMessage = stopError instanceof Error ? stopError.message : "Could not stop the native sensor stream.";
      throw new Error(`${startMessage} Cleanup also failed: ${stopMessage}`);
    }
    throw error;
  }
}

export async function stopNativeSensorStream() {
  if (isNativeSensorsAvailable()) await NativeSensors.stop();
}

export async function getNativeSensorSample() {
  if (!isNativeSensorsAvailable()) return null;
  return NativeSensors.getSample();
}
