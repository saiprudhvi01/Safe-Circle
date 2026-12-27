import { config } from '../config.js';
import type { DetectionEventType, DetectionStatus } from '../types/domain.js';
import { kinematicsClassifier, signalFusionEngine, type AcousticTelemetryVector, type KinematicsVector } from './engines.js';
import { groqService, type GroqKeyOverride } from './groqService.js';

export interface AudioSampleInput {
  rmsEnergy?: number;
  peakFrequencyHz?: number;
  zeroCrossingRate?: number;
  spectralFlux?: number;
  durationMs?: number;
  transcript?: string;
  preset?: 'SCREAM' | 'DISTRESS' | 'HELP_REQUEST' | 'VOICE_HELP_ME' | 'VOICE_EMERGENCY' | 'NORMAL';
}

export interface FallSampleInput {
  samples?: Array<{ x: number; y: number; z: number; gyro?: number; t?: number }>;
  peakG?: number;
  minG?: number;
  postImpactImmobilitySec?: number;
  gyroPeakRadS?: number;
  preset?: 'HARD_FALL' | 'SLIP_FALL' | 'WALKING' | 'RUNNING' | 'PHONE_DROP';
}

export interface DetectionInferenceResult {
  eventType: DetectionEventType;
  detectionStatus: DetectionStatus;
  classificationLabel: string;
  confidence: number;
  fusionScore: number;
  thresholdUsed: number;
  algorithmVersion: string;
  modelVersion: string; // compatibility alias for existing schema/UI columns
  shouldEscalate: boolean;
  graceCountdownSeconds: number;
  rationale: string;
  telemetryVector: Record<string, unknown>;
  features: Record<string, unknown>;
}

const AUDIO_CALIBRATION_PROFILES: Record<NonNullable<AudioSampleInput['preset']>, { vector: AcousticTelemetryVector; transcript?: string }> = {
  VOICE_HELP_ME: { vector: { rmsEnergy: 0.78, peakFrequencyHz: 1120, zeroCrossingRate: 0.21, spectralFlux: 0.45 }, transcript: 'help me' },
  VOICE_EMERGENCY: { vector: { rmsEnergy: 0.84, peakFrequencyHz: 1240, zeroCrossingRate: 0.24, spectralFlux: 0.52 }, transcript: 'emergency' },
  SCREAM: { vector: { rmsEnergy: 0.92, peakFrequencyHz: 2450, zeroCrossingRate: 0.34, spectralFlux: 0.76 } },
  DISTRESS: { vector: { rmsEnergy: 0.78, peakFrequencyHz: 1480, zeroCrossingRate: 0.22, spectralFlux: 0.71 } },
  HELP_REQUEST: { vector: { rmsEnergy: 0.74, peakFrequencyHz: 980, zeroCrossingRate: 0.19, spectralFlux: 0.48 }, transcript: 'somebody please help me' },
  NORMAL: { vector: { rmsEnergy: 0.18, peakFrequencyHz: 420, zeroCrossingRate: 0.07, spectralFlux: 0.12 } },
};

const KINEMATICS_CALIBRATION_PROFILES: Record<NonNullable<FallSampleInput['preset']>, KinematicsVector> = {
  HARD_FALL: { peakG: 3.85, minG: 0.28, gyroPeakRadS: 5.4, postImpactImmobilitySec: 6.2, sampleCount: 50 },
  SLIP_FALL: { peakG: 3.05, minG: 0.41, gyroPeakRadS: 4.2, postImpactImmobilitySec: 4.5, sampleCount: 50 },
  PHONE_DROP: { peakG: 2.9, minG: 0.15, gyroPeakRadS: 3.1, postImpactImmobilitySec: 1.1, sampleCount: 50 },
  RUNNING: { peakG: 2.15, minG: 0.72, gyroPeakRadS: 1.6, postImpactImmobilitySec: 0, sampleCount: 50 },
  WALKING: { peakG: 1.32, minG: 0.85, gyroPeakRadS: 0.6, postImpactImmobilitySec: 0, sampleCount: 50 },
};

export class AudioDetectionService {
  readonly algorithmVersion = signalFusionEngine.algorithmVersion;

  analyze(input: AudioSampleInput): DetectionInferenceResult {
    const profile = input.preset ? AUDIO_CALIBRATION_PROFILES[input.preset] : null;
    const vector: AcousticTelemetryVector = profile
      ? profile.vector
      : {
          rmsEnergy: Math.max(0, Math.min(1, input.rmsEnergy ?? 0.2)),
          peakFrequencyHz: Math.max(0, input.peakFrequencyHz ?? 400),
          zeroCrossingRate: Math.max(0, Math.min(1, input.zeroCrossingRate ?? 0.08)),
          spectralFlux: Math.max(0, Math.min(1, input.spectralFlux ?? 0.2)),
        };

    const transcript = profile?.transcript ?? input.transcript;
    const fused = signalFusionEngine.evaluate({ transcript, telemetryVector: vector });

    return {
      ...fused,
      modelVersion: fused.algorithmVersion,
      telemetryVector: { ...fused.telemetryVector },
      features: { ...fused.telemetryVector, ...(transcript ? { transcript } : {}), rationale: fused.rationale },
    };
  }

  async analyzeWithGroq(input: AudioSampleInput, override?: GroqKeyOverride): Promise<DetectionInferenceResult> {
    const profile = input.preset ? AUDIO_CALIBRATION_PROFILES[input.preset] : null;
    const vector: AcousticTelemetryVector = profile
      ? profile.vector
      : {
          rmsEnergy: Math.max(0, Math.min(1, input.rmsEnergy ?? 0.2)),
          peakFrequencyHz: Math.max(0, input.peakFrequencyHz ?? 400),
          zeroCrossingRate: Math.max(0, Math.min(1, input.zeroCrossingRate ?? 0.08)),
          spectralFlux: Math.max(0, Math.min(1, input.spectralFlux ?? 0.2)),
        };

    const transcript = profile?.transcript ?? input.transcript ?? '';
    const groqResult = transcript ? await groqService.classifyTranscript(transcript, vector, override) : null;
    const fused = signalFusionEngine.evaluate({
      transcript,
      telemetryVector: vector,
      groqClassification: groqResult,
    });

    return {
      ...fused,
      modelVersion: fused.algorithmVersion,
      telemetryVector: { ...fused.telemetryVector },
      features: {
        ...fused.telemetryVector,
        ...(transcript ? { transcript } : {}),
        rationale: fused.rationale,
        engine: groqResult ? `groq:${override?.model?.trim() || config.ai.groqModel}` : signalFusionEngine.algorithmVersion,
      },
    };
  }
}

export class FallDetectionService {
  readonly algorithmVersion = kinematicsClassifier.algorithmVersion;

  analyze(input: FallSampleInput): DetectionInferenceResult {
    let vector: KinematicsVector;

    if (input.preset) {
      vector = KINEMATICS_CALIBRATION_PROFILES[input.preset];
    } else if (input.samples && input.samples.length > 0) {
      let maxMag = 0;
      let minMag = 99;
      let maxGyro = 0;
      for (const s of input.samples) {
        const mag = Math.sqrt(s.x * s.x + s.y * s.y + s.z * s.z) / 9.81;
        if (mag > maxMag) maxMag = mag;
        if (mag < minMag) minMag = mag;
        if (s.gyro && Math.abs(s.gyro) > maxGyro) maxGyro = Math.abs(s.gyro);
      }
      vector = {
        peakG: Number(maxMag.toFixed(2)),
        minG: Number(minMag.toFixed(2)),
        gyroPeakRadS: Number(maxGyro.toFixed(2)),
        postImpactImmobilitySec: input.postImpactImmobilitySec ?? 0,
        sampleCount: input.samples.length,
      };
    } else {
      vector = {
        peakG: input.peakG ?? 1.0,
        minG: input.minG ?? 0.95,
        gyroPeakRadS: input.gyroPeakRadS ?? 0.4,
        postImpactImmobilitySec: input.postImpactImmobilitySec ?? 0,
        sampleCount: 1,
      };
    }

    const classified = kinematicsClassifier.classify(vector);
    return {
      ...classified,
      modelVersion: classified.algorithmVersion,
      telemetryVector: { ...classified.telemetryVector },
      features: { ...classified.telemetryVector, rationale: classified.rationale },
    };
  }
}

/**
 * Transcribes raw 16 kHz PCM/WAV audio windows via Groq Whisper (primary) or Deepgram Nova-2.
 */
export async function transcribeAudioChunk(
  buffer: Buffer,
  mimeType = 'audio/wav',
  language?: string,
  override?: GroqKeyOverride
): Promise<{ transcript: string; provider: string } | null> {
  if (groqService.isConfigured(override) && (config.ai.audioProvider === 'groq' || config.ai.audioProvider === 'local-fusion')) {
    const res = await groqService.transcribeAudioBuffer(buffer, mimeType, { language, override });
    if (res) return { transcript: res.transcript, provider: `groq:${res.model}` };
  }

  if (config.ai.audioProvider === 'deepgram' && config.ai.deepgramApiKey) {
    const res = await fetch('https://api.deepgram.com/v1/listen?model=nova-2&smart_format=true', {
      method: 'POST',
      headers: {
        Authorization: `Token ${config.ai.deepgramApiKey}`,
        'Content-Type': mimeType,
      },
      body: new Uint8Array(buffer),
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) {
      const json = (await res.json()) as { results?: { channels?: Array<{ alternatives?: Array<{ transcript?: string }> }> } };
      const transcript = json.results?.channels?.[0]?.alternatives?.[0]?.transcript?.trim() ?? '';
      return { transcript, provider: 'deepgram-nova-2' };
    }
  }

  return null;
}

export const audioDetectionService = new AudioDetectionService();
export const fallDetectionService = new FallDetectionService();
