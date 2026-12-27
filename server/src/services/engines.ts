import { config } from '../config.js';
import type { DetectionEventType, DetectionStatus, RiskFactor, RiskLevel } from '../types/domain.js';
import type { GroqTranscriptResult } from './groqService.js';

export interface AcousticTelemetryVector {
  rmsEnergy: number;
  peakFrequencyHz: number;
  zeroCrossingRate: number;
  spectralFlux: number;
}

export interface SignalFusionOutput {
  eventType: DetectionEventType;
  detectionStatus: DetectionStatus;
  classificationLabel: string;
  confidence: number;
  fusionScore: number;
  thresholdUsed: number;
  algorithmVersion: string;
  shouldEscalate: boolean;
  graceCountdownSeconds: number;
  rationale: string;
  telemetryVector: AcousticTelemetryVector;
}

export interface KinematicsVector {
  peakG: number;
  minG: number;
  gyroPeakRadS: number;
  postImpactImmobilitySec: number;
  sampleCount: number;
}

const WAKE_EMERGENCY_TOKENS = ['emergency', 'danger', 'call 112', 'call 911', 'sos', 'stop hurting me'];
const WAKE_HELP_TOKENS = ['help me', 'please help', 'save me', 'somebody help', 'call police'];

function clamp01(n: number): number {
  return Math.max(0, Math.min(1, n));
}

function round3(n: number): number {
  return Number(n.toFixed(3));
}

/**
 * SignalFusionEngine:
 * Deterministically combines acoustic spectral telemetry vectors with Groq semantic
 * classification outputs into a calibrated fusion score and structured rationale.
 */
export class SignalFusionEngine {
  readonly algorithmVersion = 'sc-signal-fusion-v2.1';

  evaluate(params: {
    transcript?: string;
    telemetryVector: AcousticTelemetryVector;
    groqClassification?: GroqTranscriptResult | null;
  }): SignalFusionOutput {
    const v = params.telemetryVector;
    const transcript = (params.transcript ?? '').trim().toLowerCase();

    // Spectral band weighting for high-frequency vocal peaks (1.5–4.5 kHz) and distress modulation
    const highBandResonance = v.peakFrequencyHz >= 1500 && v.peakFrequencyHz <= 4500 ? 0.94 : v.peakFrequencyHz >= 1100 ? 0.56 : 0.16;
    const midBandResonance = v.peakFrequencyHz >= 650 && v.peakFrequencyHz <= 2200 ? 0.88 : 0.22;

    const screamAcousticScore = clamp01(v.rmsEnergy * 0.42 + highBandResonance * 0.36 + v.zeroCrossingRate * 0.22);
    const distressAcousticScore = clamp01(v.rmsEnergy * 0.44 + v.spectralFlux * 0.34 + midBandResonance * 0.22);

    // Priority 1: Groq structured classification fused with acoustic vector
    if (params.groqClassification) {
      const g = params.groqClassification;
      const acousticPeak = Math.max(screamAcousticScore, distressAcousticScore);
      const fused = clamp01(g.confidence * 0.72 + acousticPeak * 0.28);

      const mapEvent: Record<GroqTranscriptResult['label'], DetectionEventType> = {
        NORMAL: 'NORMAL_ACTIVITY',
        HELP_REQUEST: 'HELP_REQUEST',
        DISTRESS: 'DISTRESS_SOUND',
        SCREAM: 'SCREAM',
        EMERGENCY: 'VOICE_COMMAND',
      };

      const eventType = mapEvent[g.label];
      const isAlert = g.label !== 'NORMAL' && fused >= Math.min(config.ai.distressThreshold, 0.62);
      const labelText =
        g.label === 'NORMAL'
          ? 'Normal Ambient Acoustic Profile'
          : `${g.label.replace(/_/g, ' ')} — Groq Signal Fusion`;

      return {
        eventType,
        detectionStatus: isAlert ? 'CONFIRMED' : g.label === 'NORMAL' ? 'MONITORING' : 'SUSPECTED',
        classificationLabel: labelText,
        confidence: round3(fused),
        fusionScore: round3(fused),
        thresholdUsed: config.ai.distressThreshold,
        algorithmVersion: `${this.algorithmVersion}+groq`,
        shouldEscalate: isAlert,
        graceCountdownSeconds: isAlert ? config.ai.graceCountdownSeconds : 0,
        rationale: g.rationale,
        telemetryVector: v,
      };
    }

    // Priority 2: Deterministic wake-token correlation with acoustic telemetry
    if (transcript) {
      if (transcript.includes('help me')) {
        const fusionScore = round3(clamp01(0.84 + v.rmsEnergy * 0.14));
        return this.format('VOICE_COMMAND', 'CONFIRMED', 'Voice Command: "Help Me"', fusionScore, 0.7, true, 'Primary wake phrase correlated with microphone input stream.', v);
      }
      if (transcript.includes('emergency')) {
        const fusionScore = round3(clamp01(0.86 + v.rmsEnergy * 0.13));
        return this.format('VOICE_COMMAND', 'CONFIRMED', 'Voice Command: "Emergency"', fusionScore, 0.7, true, 'Critical emergency command token matched on audio channel.', v);
      }
      if (WAKE_EMERGENCY_TOKENS.some((t) => transcript.includes(t)) || WAKE_HELP_TOKENS.some((t) => transcript.includes(t))) {
        const fusionScore = round3(clamp01(0.76 + v.rmsEnergy * 0.16));
        return this.format('HELP_REQUEST', 'CONFIRMED', 'Help Request Speech Pattern', fusionScore, 0.68, true, 'Urgent assistance vocabulary detected in transcript vector.', v);
      }
    }

    // Priority 3: Pure acoustic spectral scoring
    if (screamAcousticScore >= config.ai.screamThreshold) {
      return this.format(
        'SCREAM',
        'CONFIRMED',
        'High-Pitch Scream Signature',
        round3(screamAcousticScore),
        config.ai.screamThreshold,
        true,
        `Elevated energy (${Math.round(v.rmsEnergy * 100)}%) in ${v.peakFrequencyHz} Hz band with high zero-crossing rate.`,
        v
      );
    }

    if (distressAcousticScore >= config.ai.distressThreshold) {
      return this.format(
        'DISTRESS_SOUND',
        'CONFIRMED',
        'Distress Vocalization Signature',
        round3(distressAcousticScore),
        config.ai.distressThreshold,
        true,
        `Sustained vocal energy and spectral flux (${round3(v.spectralFlux)}) exceeded distress threshold.`,
        v
      );
    }

    const peakScore = Math.max(screamAcousticScore, distressAcousticScore);
    if (peakScore >= 0.48) {
      return this.format(
        'DISTRESS_SOUND',
        'SUSPECTED',
        'Elevated Audio Energy — Active Monitoring',
        round3(peakScore),
        config.ai.distressThreshold,
        false,
        `Acoustic fusion score (${round3(peakScore)}) entered monitoring band below escalation threshold.`,
        v
      );
    }

    return this.format(
      'NORMAL_ACTIVITY',
      'MONITORING',
      'Normal Ambient Acoustic Profile',
      round3(Math.max(0.08, peakScore)),
      config.ai.distressThreshold,
      false,
      'Spectral energy and zero-crossing rate remain within baseline ambient envelope.',
      v
    );
  }

  private format(
    eventType: DetectionEventType,
    detectionStatus: DetectionStatus,
    classificationLabel: string,
    fusionScore: number,
    thresholdUsed: number,
    shouldEscalate: boolean,
    rationale: string,
    telemetryVector: AcousticTelemetryVector
  ): SignalFusionOutput {
    return {
      eventType,
      detectionStatus,
      classificationLabel,
      confidence: fusionScore,
      fusionScore,
      thresholdUsed,
      algorithmVersion: this.algorithmVersion,
      shouldEscalate,
      graceCountdownSeconds: shouldEscalate ? config.ai.graceCountdownSeconds : 0,
      rationale,
      telemetryVector,
    };
  }
}

/**
 * KinematicsClassifier:
 * Multi-factor IMU trajectory analyzer evaluating acceleration magnitude spikes,
 * free-fall minima, angular velocity excursions, and post-impact stillness duration.
 */
export class KinematicsClassifier {
  readonly algorithmVersion = 'sc-kinematics-v2.1';

  classify(vector: KinematicsVector): {
    eventType: DetectionEventType;
    detectionStatus: DetectionStatus;
    classificationLabel: string;
    confidence: number;
    fusionScore: number;
    thresholdUsed: number;
    algorithmVersion: string;
    shouldEscalate: boolean;
    graceCountdownSeconds: number;
    rationale: string;
    telemetryVector: KinematicsVector;
  } {
    const impactComponent = vector.peakG >= config.ai.fallImpactG ? clamp01((vector.peakG - 1.5) / 2.2) : clamp01(vector.peakG / 4.2);
    const freeFallComponent = vector.minG < 0.5 ? 0.2 : 0;
    const immobilityComponent = vector.postImpactImmobilitySec >= 3.5 ? 0.28 : vector.postImpactImmobilitySec >= 2.0 ? 0.14 : 0;
    const angularComponent = vector.gyroPeakRadS >= 3.5 ? 0.15 : vector.gyroPeakRadS >= 2.0 ? 0.07 : 0;

    const fusionScore = round3(clamp01(Math.max(0.05, impactComponent * 0.45 + freeFallComponent + immobilityComponent + angularComponent)));
    const threshold = 0.7;

    if (fusionScore >= threshold && vector.peakG >= config.ai.fallImpactG && vector.postImpactImmobilitySec >= 2.5) {
      return {
        eventType: 'FALL',
        detectionStatus: 'CONFIRMED',
        classificationLabel: 'Impact Fall Trajectory Confirmed',
        confidence: fusionScore,
        fusionScore,
        thresholdUsed: threshold,
        algorithmVersion: this.algorithmVersion,
        shouldEscalate: true,
        graceCountdownSeconds: config.ai.graceCountdownSeconds,
        rationale: `Peak ${vector.peakG.toFixed(2)}g impact with ${vector.minG.toFixed(2)}g free-fall dip and ${vector.postImpactImmobilitySec.toFixed(1)}s post-impact stillness.`,
        telemetryVector: vector,
      };
    }

    if (vector.peakG >= config.ai.fallImpactG) {
      return {
        eventType: 'FALL',
        detectionStatus: 'SUSPECTED',
        classificationLabel: 'Transient Impact — Verifying Recovery',
        confidence: fusionScore,
        fusionScore,
        thresholdUsed: threshold,
        algorithmVersion: this.algorithmVersion,
        shouldEscalate: false,
        graceCountdownSeconds: 0,
        rationale: `High transient acceleration (${vector.peakG.toFixed(2)}g) without sustained immobility (${vector.postImpactImmobilitySec.toFixed(1)}s).`,
        telemetryVector: vector,
      };
    }

    const label = vector.peakG >= 1.8 ? 'Normal Activity: High-Cadence Motion' : 'Normal Activity: Ambulatory / Stationary';
    return {
      eventType: 'NORMAL_ACTIVITY',
      detectionStatus: 'MONITORING',
      classificationLabel: label,
      confidence: fusionScore,
      fusionScore,
      thresholdUsed: threshold,
      algorithmVersion: this.algorithmVersion,
      shouldEscalate: false,
      graceCountdownSeconds: 0,
      rationale: `Peak acceleration (${vector.peakG.toFixed(2)}g) remained below ${config.ai.fallImpactG}g impact threshold.`,
      telemetryVector: vector,
    };
  }
}

/**
 * SpatialRiskEngine:
 * Computes a deterministic multi-factor spatial risk index from zone attributes,
 * solar/illumination time curves, and local incident density.
 */
export class SpatialRiskEngine {
  readonly algorithmVersion = 'sc-spatial-risk-v2.1';

  scoreToLevel(score: number): RiskLevel {
    if (score >= 62) return 'HIGH';
    if (score >= 36) return 'MEDIUM';
    return 'LOW';
  }

  computeIndex(params: {
    zoneScore: number;
    nearestZoneName: string | null;
    nearestZoneDescription: string | null;
    hourOfDay: number;
    nearbyIncidentCount: number;
  }): { routeIndex: number; riskLevel: RiskLevel; factors: RiskFactor[]; algorithmVersion: string } {
    const isNight = params.hourOfDay >= 20 || params.hourOfDay < 6;
    const isDusk = params.hourOfDay >= 18 && params.hourOfDay < 20;

    const illuminationPenalty = isNight ? 16 : isDusk ? 7 : 0;
    const densityPenalty = Math.min(20, params.nearbyIncidentCount * 6);
    const routeIndex = Math.min(98, Math.round(params.zoneScore + illuminationPenalty + densityPenalty));

    const factors: RiskFactor[] = [
      {
        label: params.nearestZoneName ? `Corridor: ${params.nearestZoneName}` : 'Baseline Urban Sector',
        impact: Math.round(params.zoneScore),
        description: params.nearestZoneDescription ?? 'Standard urban spatial risk profile.',
      },
      {
        label: isNight ? 'Low-Illumination Window' : isDusk ? 'Dusk Visibility Transition' : 'Daylight Visibility',
        impact: illuminationPenalty,
        description: isNight
          ? 'Nocturnal window (20:00–06:00) elevates isolated corridor exposure.'
          : isDusk
            ? 'Twilight transition reduces peripheral visibility along secondary streets.'
            : 'Daylight hours provide elevated passive visibility.',
      },
      {
        label: 'Local Incident Density',
        impact: densityPenalty,
        description: `${params.nearbyIncidentCount} active or historical SOS event(s) within 1 km radius.`,
      },
    ];

    return {
      routeIndex,
      riskLevel: this.scoreToLevel(routeIndex),
      factors,
      algorithmVersion: this.algorithmVersion,
    };
  }
}

/**
 * RouteOptimizer:
 * Multi-factor route ranker minimizing composite exposure (risk index + ETA weighted cost).
 */
export class RouteOptimizer {
  readonly algorithmVersion = 'sc-route-optimizer-v2.1';

  rank<T extends { riskScore: number; etaMinutes: number; recommended: boolean }>(candidates: T[]): T[] {
    if (candidates.length === 0) return candidates;
    const score = (c: T) => c.riskScore * 0.78 + Math.min(45, c.etaMinutes) * 0.22;
    const sorted = [...candidates].sort((a, b) => score(a) - score(b));
    return sorted.map((c, idx) => ({ ...c, recommended: idx === 0 }));
  }
}

export const signalFusionEngine = new SignalFusionEngine();
export const kinematicsClassifier = new KinematicsClassifier();
export const spatialRiskEngine = new SpatialRiskEngine();
export const routeOptimizer = new RouteOptimizer();
