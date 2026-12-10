export async function monitorLocalSpeech(onSpeech: () => void, signal: AbortSignal): Promise<() => void> {
  if (!window.isSecureContext) throw new Error("Microphone monitoring requires HTTPS or localhost.");
  if (!navigator.mediaDevices?.getUserMedia) throw new Error("This browser cannot monitor microphone input.");
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
  });
  let audioContext: AudioContext | undefined;
  let frame = 0;
  let stopped = false;
  let speechStartedAt: number | null = null;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    cancelAnimationFrame(frame);
    stream.getTracks().forEach((track) => track.stop());
    if (audioContext && audioContext.state !== "closed") void audioContext.close().catch(() => {});
  };

  if (signal.aborted) {
    stop();
    throw new DOMException("Microphone monitoring was cancelled.", "AbortError");
  }

  signal.addEventListener("abort", stop, { once: true });
  try {
    const AudioContextConstructor = window.AudioContext
      ?? (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioContextConstructor) throw new Error("This browser cannot create the local audio monitor.");
    audioContext = new AudioContextConstructor();
    if (audioContext.state === "suspended") await audioContext.resume();
    if (signal.aborted) {
      stop();
      throw new DOMException("Microphone monitoring was cancelled.", "AbortError");
    }
    const source = audioContext.createMediaStreamSource(stream);
    const analyser = audioContext.createAnalyser();
    analyser.fftSize = 1024;
    source.connect(analyser);
    const samples = new Float32Array(analyser.fftSize);

    const sample = () => {
      if (stopped) return;
      analyser.getFloatTimeDomainData(samples);
      let sum = 0;
      for (const value of samples) sum += value * value;
      const rms = Math.sqrt(sum / samples.length);
      const now = performance.now();
      if (rms >= 0.045) {
        speechStartedAt ??= now;
        if (now - speechStartedAt >= 250) {
          stop();
          signal.removeEventListener("abort", stop);
          onSpeech();
          return;
        }
      } else {
        speechStartedAt = null;
      }
      frame = requestAnimationFrame(sample);
    };
    frame = requestAnimationFrame(sample);
    return () => {
      signal.removeEventListener("abort", stop);
      stop();
    };
  } catch (error) {
    stop();
    signal.removeEventListener("abort", stop);
    throw error;
  }
}
