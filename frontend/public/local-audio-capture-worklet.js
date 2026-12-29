class SalvacelPcmCapture extends AudioWorkletProcessor {
  constructor() {
    super();
    // Shorter windows reduce the delay before the first words reach Whisper.
    // A 0.5 s overlap keeps words across chunk boundaries without exceeding
    // the API's 24 audio requests/minute budget at the steady-state cadence.
    this.windowSamples = Math.round(sampleRate * 3);
    this.overlapSamples = Math.round(sampleRate * 0.5);
    this.buffer = new Float32Array(this.windowSamples + 2048);
    this.length = 0;
    this.port.onmessage = event => {
      if (event.data?.type === 'flush') {
        this.flush(event.data.id);
      }
    };
  }

  process(inputs, outputs) {
    const channels = inputs[0];
    const outputChannels = outputs[0];
    if (outputChannels) for (const output of outputChannels) output.fill(0);
    if (!channels?.length) return true;

    const frames = channels[0].length;
    for (let i = 0; i < frames; i += 1) {
      let sample = 0;
      for (const channel of channels) sample += channel[i] || 0;
      this.buffer[this.length++] = sample / channels.length;
    }

    while (this.length >= this.windowSamples) this.emitWindow(this.windowSamples, true);
    return true;
  }

  emitWindow(length, retainOverlap) {
    const chunk = this.buffer.slice(0, length);
    this.port.postMessage({ type: 'chunk', sampleRate, pcm: chunk.buffer }, [chunk.buffer]);
    if (!retainOverlap) { this.length = 0; return; }
    const overlap = Math.min(this.overlapSamples, length);
    const nextLength = overlap + this.length - length;
    this.buffer.copyWithin(0, length - overlap, this.length);
    this.length = nextLength;
  }

  flush(id) {
    if (this.length >= sampleRate * 0.75) this.emitWindow(this.length, false);
    this.length = 0;
    this.port.postMessage({ type: 'flushed', id });
  }
}

registerProcessor('salvacel-pcm-capture', SalvacelPcmCapture);
