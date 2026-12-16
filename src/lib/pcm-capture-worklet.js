class DreamlinePcmCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    this.pending = new Float32Array(0);
    this.position = 0;
    this.frame = new Int16Array(480);
    this.frameOffset = 0;
    this.step = sampleRate / 24000;
  }

  process(inputs) {
    const channels = inputs[0];
    if (!channels || !channels.length || !channels[0].length) return true;
    const length = channels[0].length;
    const samples = new Float32Array(this.pending.length + length);
    samples.set(this.pending);
    for (let index = 0; index < length; index++) {
      let sample = 0;
      for (const channel of channels) sample += channel[index] ?? 0;
      samples[this.pending.length + index] = sample / channels.length;
    }

    while (this.position + 1 < samples.length) {
      const lower = Math.floor(this.position);
      const fraction = this.position - lower;
      const sample = samples[lower] + (samples[lower + 1] - samples[lower]) * fraction;
      const clamped = Math.max(-1, Math.min(1, sample));
      this.frame[this.frameOffset++] = clamped < 0 ? clamped * 32768 : clamped * 32767;
      this.position += this.step;
      if (this.frameOffset === this.frame.length) {
        const output = this.frame;
        this.port.postMessage(output.buffer, [output.buffer]);
        this.frame = new Int16Array(480);
        this.frameOffset = 0;
      }
    }

    const consumed = Math.floor(this.position);
    this.pending = samples.slice(consumed);
    this.position -= consumed;
    return true;
  }
}

registerProcessor("dreamline-pcm-capture", DreamlinePcmCapture);
