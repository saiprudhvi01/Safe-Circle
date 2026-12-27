/**
 * Client-side 16 kHz PCM AudioWorklet windowing with Voice Activity Detection (VAD).
 * Captures clean 2.5-second speech windows, filters silence/steady noise before Groq Whisper
 * transcription, and encodes 16-bit mono WAV blobs.
 */

const WORKLET_PROCESSOR_SOURCE = `
class PcmWindowProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.buffer = [];
    this.targetWindow = 40000; // 2.5s window at 16 kHz for accurate multi-word Whisper STT
  }
  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input || input.length === 0) return true;
    const ratio = sampleRate / 16000;
    for (let i = 0; i < input.length; i += ratio) {
      const idx = Math.min(input.length - 1, Math.floor(i));
      this.buffer.push(input[idx]);
    }
    if (this.buffer.length >= this.targetWindow) {
      const chunk = new Float32Array(this.buffer.slice(0, this.targetWindow));
      // Keep 0.4s overlap so rapid words straddling window boundaries are never dropped
      this.buffer = this.buffer.slice(this.targetWindow - 6400);
      this.port.postMessage(chunk, [chunk.buffer]);
    }
    return true;
  }
}
registerProcessor('pcm-window-processor', PcmWindowProcessor);
`;

export interface AcousticWindowFeatures {
  rmsEnergy: number;
  zeroCrossingRate: number;
  peakFrequencyHz: number;
  spectralFlux: number;
  isSpeechActive: boolean;
  wavBlob: Blob;
}

export function encodePcm16Wav(samples: Float32Array, sampleRate = 16000): Blob {
  const buffer = new ArrayBuffer(44 + samples.length * 2);
  const view = new DataView(buffer);
  const writeStr = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };

  writeStr(0, 'RIFF');
  view.setUint32(4, 36 + samples.length * 2, true);
  writeStr(8, 'WAVE');
  writeStr(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * 2, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  writeStr(36, 'data');
  view.setUint32(40, samples.length * 2, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([buffer], { type: 'audio/wav' });
}

export function computeWindowFeatures(samples: Float32Array, prevRms: number): AcousticWindowFeatures {
  let sumSq = 0;
  let crossings = 0;
  let activeFrames = 0;
  const frameSize = 400; // 25 ms @ 16 kHz

  for (let i = 0; i < samples.length; i++) {
    const v = samples[i];
    sumSq += v * v;
    if (i > 0 && ((samples[i - 1] >= 0 && v < 0) || (samples[i - 1] < 0 && v >= 0))) {
      crossings++;
    }
  }

  for (let start = 0; start < samples.length; start += frameSize) {
    let fSq = 0;
    const end = Math.min(samples.length, start + frameSize);
    for (let j = start; j < end; j++) fSq += samples[j] * samples[j];
    const fRms = Math.sqrt(fSq / Math.max(1, end - start));
    if (fRms > 0.018) activeFrames++;
  }

  const totalFrames = Math.max(1, Math.ceil(samples.length / frameSize));
  const speechRatio = activeFrames / totalFrames;

  const rmsEnergy = Math.min(1, Math.sqrt(sumSq / samples.length) * 3.8);
  const zeroCrossingRate = Math.min(1, crossings / samples.length);
  const peakFrequencyHz = Math.round((crossings / 2) * (16000 / samples.length));
  const spectralFlux = Math.min(1, Math.abs(rmsEnergy - prevRms) * 2.5);

  // Voice Activity Detection gate: filters background silence and steady hum
  const isSpeechActive = rmsEnergy >= 0.14 && speechRatio >= 0.12 && zeroCrossingRate >= 0.015 && zeroCrossingRate <= 0.45;

  return {
    rmsEnergy: Number(rmsEnergy.toFixed(3)),
    zeroCrossingRate: Number(zeroCrossingRate.toFixed(3)),
    peakFrequencyHz,
    spectralFlux: Number(spectralFlux.toFixed(3)),
    isSpeechActive,
    wavBlob: encodePcm16Wav(samples, 16000),
  };
}

export async function createPcmWorkletNode(ctx: AudioContext): Promise<AudioWorkletNode | null> {
  if (!('audioWorklet' in ctx)) return null;
  const blob = new Blob([WORKLET_PROCESSOR_SOURCE], { type: 'application/javascript' });
  const url = URL.createObjectURL(blob);
  try {
    await ctx.audioWorklet.addModule(url);
    return new AudioWorkletNode(ctx, 'pcm-window-processor');
  } catch {
    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}
