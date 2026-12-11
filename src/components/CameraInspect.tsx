import { useCallback, useEffect, useRef, useState } from "react";
import { Camera, RotateCw } from "lucide-react";
import { Modal, Notice, Spinner } from "./ui";
import { readEnglishTextOnDevice } from "../lib/onDeviceOcr";

const MAX_CAPTURE_BYTES = 4 * 1024 * 1024;
const MAX_FRAME_EDGE = 1600;

interface CameraDevice {
  deviceId: string;
  label: string;
}

interface CameraInspectProps {
  onClose: () => void;
  onCaptured: (file: File, ocrText: string, capturedAt: string, ocrError?: string) => void;
}

export default function CameraInspect({ onClose, onCaptured }: CameraInspectProps) {
  const video = useRef<HTMLVideoElement>(null);
  const stream = useRef<MediaStream | null>(null);
  const active = useRef(true);
  const streamRequest = useRef(0);
  const [devices, setDevices] = useState<CameraDevice[]>([]);
  const [selectedDevice, setSelectedDevice] = useState("");
  const [starting, setStarting] = useState(true);
  const [capturing, setCapturing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [deviceWarning, setDeviceWarning] = useState<string | null>(null);

  const stopStream = useCallback(() => {
    stream.current?.getTracks().forEach((track) => track.stop());
    stream.current = null;
    if (video.current) video.current.srcObject = null;
  }, []);

  const startStream = useCallback(async (deviceId?: string) => {
    const requestId = ++streamRequest.current;
    setStarting(true);
    setError(null);
    setDeviceWarning(null);
    setDevices([]);
    stopStream();
    let nextStream: MediaStream | null = null;
    try {
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error("Camera capture is not supported by this browser.");
      }
      const videoConstraints: MediaTrackConstraints = deviceId
        ? { deviceId: { exact: deviceId }, width: { ideal: 1280 }, height: { ideal: 720 } }
        : { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } };
      nextStream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints, audio: false });
      if (!active.current || requestId !== streamRequest.current) {
        nextStream.getTracks().forEach((track) => track.stop());
        return;
      }
      stream.current = nextStream;
      const element = video.current;
      if (!element) throw new Error("The camera preview could not be opened.");
      element.srcObject = nextStream;
      await element.play();
      if (!active.current || requestId !== streamRequest.current) {
        nextStream.getTracks().forEach((track) => track.stop());
        if (element.srcObject === nextStream) element.srcObject = null;
        if (stream.current === nextStream) stream.current = null;
        return;
      }

      try {
        const available = (await navigator.mediaDevices.enumerateDevices())
          .filter((device) => device.kind === "videoinput")
          .map((device, index) => ({ deviceId: device.deviceId, label: device.label || `Camera ${index + 1}` }));
        if (active.current && requestId === streamRequest.current) {
          setDevices(available);
          const currentId = nextStream.getVideoTracks()[0]?.getSettings().deviceId ?? deviceId ?? "";
          setSelectedDevice(currentId);
        }
      } catch {
        if (active.current && requestId === streamRequest.current) {
          setDeviceWarning("The camera is open, but available camera options could not be listed.");
        }
      }
    } catch (cameraError) {
      if (nextStream && stream.current !== nextStream) {
        nextStream.getTracks().forEach((track) => track.stop());
      }
      if (active.current && requestId === streamRequest.current) {
        stopStream();
        setError(cameraError instanceof Error ? cameraError.message : "Camera access was not available.");
      }
    } finally {
      if (active.current && requestId === streamRequest.current) setStarting(false);
    }
  }, [stopStream]);

  useEffect(() => {
    active.current = true;
    void startStream();
    return () => {
      active.current = false;
      streamRequest.current++;
      stopStream();
    };
  }, [startStream, stopStream]);

  async function captureFrame() {
    const element = video.current;
    if (!element || !element.videoWidth || !element.videoHeight) {
      setError("The camera has not produced a usable frame yet.");
      return;
    }
    setCapturing(true);
    setError(null);
    const capturedAt = new Date().toISOString();
    try {
      const scale = Math.min(1, MAX_FRAME_EDGE / Math.max(element.videoWidth, element.videoHeight));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(element.videoWidth * scale));
      canvas.height = Math.max(1, Math.round(element.videoHeight * scale));
      const context = canvas.getContext("2d");
      if (!context) throw new Error("Could not prepare the camera frame.");
      context.drawImage(element, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob(
          (value) => value ? resolve(value) : reject(new Error("Could not encode the camera frame.")),
          "image/jpeg",
          0.8
        );
      });
      if (blob.size > MAX_CAPTURE_BYTES) {
        throw new Error("This camera frame exceeds the 4 MiB attachment limit. Move closer or try a lower-resolution camera.");
      }
      const file = new File([blob], `camera-${capturedAt.replace(/[:.]/g, "-")}.jpg`, { type: "image/jpeg" });
      stopStream();

      let ocrText = "";
      let ocrError: string | undefined;
      try {
        ocrText = await readEnglishTextOnDevice(file);
      } catch {
        ocrError = "On-device OCR could not finish; the captured image is still available for visual analysis.";
      }
      if (!active.current) return;
      onCaptured(file, ocrText, capturedAt, ocrError);
      onClose();
    } catch (captureError) {
      if (active.current) setError(captureError instanceof Error ? captureError.message : "Could not capture this camera frame.");
    } finally {
      if (active.current) setCapturing(false);
    }
  }

  const canSwitch = devices.length > 1;
  return (
    <Modal title="Inspect with camera" onClose={onClose} wide footer={
      <>
        <button className="btn ghost" onClick={onClose} disabled={capturing}>Cancel</button>
        <button className="btn primary" onClick={() => void captureFrame()} disabled={starting || capturing || !!error}>
          {capturing ? <Spinner label="Reading text" /> : <><Camera size={16} /> Capture frame</>}
        </button>
      </>
    }>
      <div className="stack">
        <p className="small muted">The camera stays on this device until you capture or close this view. OCR runs on this device; first use loads several megabytes of runtime and English model files from this app. The OCR library caches the language data locally; other assets follow browser caching policies. The image is attached to your message, and sending it to the configured AI provider requires the usual attachment confirmation.</p>
        {error && <Notice tone="error">{error}</Notice>}
        {deviceWarning && <Notice tone="info">{deviceWarning}</Notice>}
        {starting && <Spinner label="Opening camera" />}
        <video
          ref={video}
          muted
          playsInline
          aria-label="Live camera preview"
          style={{ display: error ? "none" : "block", width: "100%", maxHeight: "60vh", objectFit: "contain", background: "#080808", borderRadius: "12px" }}
        />
        {canSwitch && (
          <label className="field">
            Switch camera
            <select
              className="select"
              value={selectedDevice}
              disabled={starting || capturing}
              onChange={(event) => {
                setSelectedDevice(event.target.value);
                void startStream(event.target.value);
              }}
            >
              {devices.map((device) => <option key={device.deviceId} value={device.deviceId}>{device.label}</option>)}
            </select>
          </label>
        )}
        {canSwitch && <p className="small muted"><RotateCw size={13} /> Choose a rear-facing camera for the surroundings or switch to another available camera.</p>}
      </div>
    </Modal>
  );
}
