export type LocalAudioCapture = {
  pause(): Promise<void>;
  resume(): Promise<void>;
  flush(): Promise<void>;
  close(): Promise<void>;
};

function wavFromPcm(input: Float32Array, sourceRate: number): Uint8Array {
  const targetRate = 16_000;
  const sampleCount = Math.floor(input.length * targetRate / sourceRate);
  const bytes = new Uint8Array(44 + sampleCount * 2);
  const view = new DataView(bytes.buffer);
  const write = (offset: number, value: string) => { for (let i = 0; i < value.length; i += 1) bytes[offset + i] = value.charCodeAt(i); };
  write(0, 'RIFF'); view.setUint32(4, bytes.length - 8, true); write(8, 'WAVE');
  write(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, targetRate, true); view.setUint32(28, targetRate * 2, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); write(36, 'data'); view.setUint32(40, sampleCount * 2, true);
  const ratio = sourceRate / targetRate;
  for (let i = 0; i < sampleCount; i += 1) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = start; j < end; j += 1) sum += input[j];
    const sample = Math.max(-1, Math.min(1, sum / (end - start)));
    view.setInt16(44 + i * 2, sample < 0 ? sample * 0x8000 : sample * 0x7fff, true);
  }
  return bytes;
}

export async function startLocalAudioCapture(onChunk: (wav: Uint8Array) => void): Promise<LocalAudioCapture> {
  if (!navigator.mediaDevices?.getUserMedia || !window.AudioContext) throw new Error('Este navegador no permite capturar audio localmente. Puedes escribir las notas.');
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
  const context = new AudioContext();
  let source: MediaStreamAudioSourceNode | null = null;
  let capture: AudioWorkletNode | null = null;
  let silence: GainNode | null = null;
  let closed = false;
  let flushId = 0;
  const flushWaiters = new Map<number, () => void>();
  try {
    await context.audioWorklet.addModule('/local-audio-capture-worklet.js');
    capture = new AudioWorkletNode(context, 'salvacel-pcm-capture', { numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [1] });
    source = context.createMediaStreamSource(stream);
    silence = context.createGain();
    silence.gain.value = 0;
    capture.port.onmessage = event => {
      if (event.data?.type === 'chunk' && event.data.pcm instanceof ArrayBuffer) onChunk(wavFromPcm(new Float32Array(event.data.pcm), event.data.sampleRate));
      if (event.data?.type === 'flushed' && typeof event.data.id === 'number') { flushWaiters.get(event.data.id)?.(); flushWaiters.delete(event.data.id); }
    };
    source.connect(capture);
    capture.connect(silence);
    silence.connect(context.destination);
  } catch (error) {
    stream.getTracks().forEach(track => track.stop());
    await context.close().catch(() => undefined);
    throw error instanceof Error ? error : new Error('No se pudo preparar la captura local de audio.');
  }

  return {
    async pause() { stream.getAudioTracks().forEach(track => { track.enabled = false; }); await context.suspend(); },
    async resume() { stream.getAudioTracks().forEach(track => { track.enabled = true; }); await context.resume(); },
    flush() {
      if (!capture || closed) return Promise.resolve();
      const id = ++flushId;
      return new Promise<void>(resolve => { flushWaiters.set(id, resolve); capture!.port.postMessage({ type: 'flush', id }); });
    },
    async close() {
      if (closed) return;
      closed = true;
      flushWaiters.forEach(resolve => resolve()); flushWaiters.clear();
      if (source) source.disconnect();
      if (capture) { capture.port.onmessage = null; capture.port.close(); capture.disconnect(); }
      if (silence) { silence.disconnect(); silence.gain.value = 0; }
      stream.getTracks().forEach(track => track.stop());
      if (context.state !== 'closed') await context.close();
    },
  };
}
