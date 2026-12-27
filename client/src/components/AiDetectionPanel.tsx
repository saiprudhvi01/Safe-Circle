import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Mic,
  MicOff,
  Radio,
  ShieldCheck,
  Smartphone,
  Volume2,
  XCircle,
} from 'lucide-react';
import { apiFetch } from '../lib/api';
import { computeWindowFeatures, createPcmWorkletNode } from '../lib/audioWorklet';
import type { DetectionResult } from '../lib/types';
import { StatusBadge, formatRelativeTime } from './StatusBadges';

interface AiDetectionPanelProps {
  onEscalateSos: (payload: {
    triggerType: 'VOICE_COMMAND' | 'AI_SCREAM' | 'AI_DISTRESS' | 'AI_HELP_REQUEST' | 'FALL_DETECTED';
    note: string;
    voiceTranscript?: string;
    detectionEventId?: string;
  }) => Promise<void>;
}

interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: { results: ArrayLike<{ 0: { transcript: string }; isFinal: boolean }> }) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

export const AiDetectionPanel: React.FC<AiDetectionPanelProps> = ({ onEscalateSos }) => {
  const [voiceActive, setVoiceActive] = useState(false);
  const [motionActive, setMotionActive] = useState(false);
  const [audioLevel, setAudioLevel] = useState(0);
  const [finalTranscript, setFinalTranscript] = useState('');
  const [interimTranscript, setInterimTranscript] = useState('');
  const [sttLocale, setSttLocale] = useState<'en-IN' | 'en-US' | 'hi-IN' | 'te-IN'>('en-IN');
  const [chunkCount, setChunkCount] = useState(0);
  const [permissionNote, setPermissionNote] = useState<string | null>(null);
  const finalTranscriptRef = useRef<string>('');
  const [detectionStatus, setDetectionStatus] = useState<string>('IDLE');
  const [latestResult, setLatestResult] = useState<DetectionResult | null>(null);
  const [events, setEvents] = useState<DetectionResult[]>([]);
  const [busy, setBusy] = useState(false);

  // Grace period countdown before auto-escalating SOS
  const [pendingEscalation, setPendingEscalation] = useState<{
    result: DetectionResult;
    secondsLeft: number;
  } | null>(null);

  const audioCtxRef = useRef<AudioContext | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const recogRef = useRef<SpeechRecognitionInstance | null>(null);
  const workletRef = useRef<AudioWorkletNode | null>(null);
  const voiceActiveRef = useRef<boolean>(false);
  const prevRmsRef = useRef<number>(0);
  const rmsPeakRef = useRef<number>(0);
  const imuBufferRef = useRef<Array<{ x: number; y: number; z: number; gyro: number; t: number }>>([]);
  const lastTriggerRef = useRef<number>(0);

  const loadEvents = async () => {
    try {
      const data = await apiFetch<{ events: DetectionResult[] }>('/ai/events');
      setEvents(data.events);
    } catch {
      // ignore
    }
  };

  useEffect(() => {
    loadEvents();
    return () => {
      stopVoice();
    };
  }, []);

  // Grace countdown timer
  useEffect(() => {
    if (!pendingEscalation) return;
    if (pendingEscalation.secondsLeft <= 0) {
      const res = pendingEscalation.result;
      setPendingEscalation(null);
      setDetectionStatus('ESCALATED');
      const trigMap: Record<string, 'VOICE_COMMAND' | 'AI_SCREAM' | 'AI_DISTRESS' | 'AI_HELP_REQUEST' | 'FALL_DETECTED'> = {
        VOICE_COMMAND: 'VOICE_COMMAND',
        SCREAM: 'AI_SCREAM',
        DISTRESS_SOUND: 'AI_DISTRESS',
        HELP_REQUEST: 'AI_HELP_REQUEST',
        FALL: 'FALL_DETECTED',
      };
      const stitchedTranscript = `${finalTranscriptRef.current} ${interimTranscript}`.trim();
      onEscalateSos({
        triggerType: trigMap[res.eventType] ?? 'AI_DISTRESS',
        note: `Auto-escalated from AI detection: ${res.classificationLabel} (${Math.round(res.confidence * 100)}% confidence)`,
        voiceTranscript: stitchedTranscript || undefined,
        detectionEventId: res.id,
      }).catch(() => undefined);
      return;
    }

    const t = window.setTimeout(() => {
      setPendingEscalation((prev) => (prev ? { ...prev, secondsLeft: prev.secondsLeft - 1 } : null));
    }, 1000);
    return () => window.clearTimeout(t);
  }, [pendingEscalation, onEscalateSos]);

  const handleInferenceResult = (res: DetectionResult) => {
    setLatestResult(res);
    setDetectionStatus(res.detectionStatus);
    setEvents((prev) => [res, ...prev].slice(0, 20));

    if (res.shouldEscalate) {
      const now = Date.now();
      if (now - lastTriggerRef.current < 4000 && pendingEscalation) return;
      lastTriggerRef.current = now;
      stopVoice();
      setPendingEscalation({ result: res, secondsLeft: res.graceCountdownSeconds || 10 });
    }
  };

  const stopVoice = () => {
    voiceActiveRef.current = false;
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    workletRef.current?.disconnect();
    workletRef.current = null;
    try {
      recogRef.current?.stop();
    } catch {
      // ignore if already stopped
    }
    recogRef.current = null;
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    audioCtxRef.current?.close().catch(() => undefined);
    audioCtxRef.current = null;
    setAudioLevel(0);
    setVoiceActive(false);
    if (!motionActive) setDetectionStatus('IDLE');
  };

  const appendFinalTranscript = (segment: string) => {
    const clean = segment.trim();
    if (!clean) return;
    const current = finalTranscriptRef.current.trim();
    // Deduplicate overlapping Whisper / interim tail phrases
    if (current.toLowerCase().endsWith(clean.toLowerCase())) return;
    const next = current ? `${current} ${clean}` : clean;
    finalTranscriptRef.current = next.slice(-1500);
    setFinalTranscript(finalTranscriptRef.current);
  };

  const toggleVoiceListening = async () => {
    if (voiceActive) {
      stopVoice();
      return;
    }
    setPermissionNote(null);
    setChunkCount(0);
    finalTranscriptRef.current = '';
    setFinalTranscript('');
    setInterimTranscript('');

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
      });
      streamRef.current = stream;
      const ctx = new AudioContext();
      if (ctx.state === 'suspended') await ctx.resume();
      audioCtxRef.current = ctx;
      const src = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      src.connect(analyser);

      const tdData = new Uint8Array(analyser.fftSize);
      const tick = () => {
        analyser.getByteTimeDomainData(tdData);
        let sumSq = 0;
        for (let i = 0; i < tdData.length; i++) {
          const norm = (tdData[i] - 128) / 128;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / tdData.length);
        const scaled = Math.min(1, rms * 4.5);
        if (scaled > rmsPeakRef.current) rmsPeakRef.current = scaled;
        setAudioLevel(scaled);
        rafRef.current = requestAnimationFrame(tick);
      };
      tick();

      voiceActiveRef.current = true;
      setVoiceActive(true);
      setDetectionStatus('MONITORING');

      // Primary high-accuracy STT: Groq Whisper over VAD-gated 2.5s overlapping 16 kHz PCM windows
      const workletNode = await createPcmWorkletNode(ctx);
      if (workletNode) {
        workletNode.port.onmessage = async (ev: MessageEvent<Float32Array>) => {
          if (!voiceActiveRef.current) return;
          setChunkCount((c) => c + 1);
          const feats = computeWindowFeatures(ev.data, prevRmsRef.current);
          prevRmsRef.current = feats.rmsEnergy;
          if (!feats.isSpeechActive) return; // VAD gate skips silence & steady background noise

          try {
            const fd = new FormData();
            fd.append('audio', feats.wavBlob, 'window.wav');
            fd.append('language', sttLocale.split('-')[0]);
            fd.append('rmsEnergy', String(feats.rmsEnergy));
            fd.append('peakFrequencyHz', String(feats.peakFrequencyHz));
            fd.append('zeroCrossingRate', String(feats.zeroCrossingRate));
            fd.append('spectralFlux', String(feats.spectralFlux));
            const resp = await apiFetch<{ detection: DetectionResult }>('/ai/audio/stream', {
              method: 'POST',
              body: fd,
            });
            const text = String(resp.detection.features?.transcript ?? '').trim();
            if (text) {
              appendFinalTranscript(text);
              setInterimTranscript('');
            }
            if (resp.detection.shouldEscalate || text) {
              handleInferenceResult(resp.detection);
            }
          } catch {
            // Respect cooldown (429) without halting live capture
          }
        };
        src.connect(workletNode);
        workletRef.current = workletNode;
      }

      // Instant interim visual feedback via browser SpeechRecognition
      const w = window as unknown as {
        SpeechRecognition?: new () => SpeechRecognitionInstance;
        webkitSpeechRecognition?: new () => SpeechRecognitionInstance;
      };
      const SpeechRec = w.SpeechRecognition || w.webkitSpeechRecognition;
      if (SpeechRec) {
        const startRecog = () => {
          if (!voiceActiveRef.current) return;
          const recog = new SpeechRec();
          recog.continuous = true;
          recog.interimResults = true;
          recog.lang = sttLocale;
          recog.onresult = async (ev) => {
            const last = ev.results[ev.results.length - 1];
            const tail = (last?.[0]?.transcript ?? '').trim();
            if (!tail) return;
            if (last.isFinal) {
              appendFinalTranscript(tail);
              setInterimTranscript('');
            } else {
              setInterimTranscript(tail);
            }

            const combinedLower = `${finalTranscriptRef.current} ${tail}`.toLowerCase();
            const phraseMatched =
              combinedLower.includes('help me') ||
              combinedLower.includes('please help') ||
              combinedLower.includes('emergency') ||
              combinedLower.includes('save me') ||
              combinedLower.includes('someone is following') ||
              combinedLower.includes('stop') ||
              combinedLower.includes('sos');

            if (phraseMatched && voiceActiveRef.current && Date.now() - lastTriggerRef.current > 4000) {
              lastTriggerRef.current = Date.now();
              appendFinalTranscript(tail);
              try {
                const resp = await apiFetch<{ detection: DetectionResult }>('/ai/audio/analyze', {
                  method: 'POST',
                  body: JSON.stringify({
                    transcript: finalTranscriptRef.current || tail,
                    rmsEnergy: Math.max(0.65, rmsPeakRef.current),
                    peakFrequencyHz: 1180,
                    zeroCrossingRate: 0.22,
                    spectralFlux: 0.5,
                  }),
                });
                handleInferenceResult(resp.detection);
              } catch {
                setPermissionNote('Wake phrase captured — cooldown active, continuing to listen.');
              }
            }
          };
          recog.onerror = () => undefined;
          recog.onend = () => {
            if (voiceActiveRef.current) window.setTimeout(startRecog, 250);
          };
          try {
            recog.start();
            recogRef.current = recog;
          } catch {
            // ignore already-started state
          }
        };
        startRecog();
      }
    } catch {
      setPermissionNote('Microphone permission denied or unavailable. Check browser permissions or use the calibration buttons below.');
      stopVoice();
    }
  };

  // 5-second IMU ring buffer for real free-fall dip, peak G, gyro peak, and post-impact immobility
  useEffect(() => {
    if (!motionActive) {
      imuBufferRef.current = [];
      return;
    }
    const handler = async (e: DeviceMotionEvent) => {
      const acc = e.accelerationIncludingGravity;
      if (!acc || acc.x == null || acc.y == null || acc.z == null) return;
      const now = Date.now();
      const rot = e.rotationRate;
      const gyroRadS = rot
        ? Math.sqrt((rot.alpha ?? 0) ** 2 + (rot.beta ?? 0) ** 2 + (rot.gamma ?? 0) ** 2) * (Math.PI / 180)
        : 0;

      imuBufferRef.current.push({ x: acc.x, y: acc.y, z: acc.z, gyro: gyroRadS, t: now });
      // Retain sliding 5-second window
      const cutoff = now - 5000;
      imuBufferRef.current = imuBufferRef.current.filter((s) => s.t >= cutoff);

      const g = Math.sqrt(acc.x * acc.x + acc.y * acc.y + acc.z * acc.z) / 9.81;
      if (g >= 2.6 && now - lastTriggerRef.current > 15000) {
        const samples = [...imuBufferRef.current];
        const mags = samples.map((s) => Math.sqrt(s.x * s.x + s.y * s.y + s.z * s.z) / 9.81);
        const peakG = Math.max(...mags);
        const minG = Math.min(...mags);
        const gyroPeakRadS = Math.max(...samples.map((s) => s.gyro));

        // Estimate immobility duration from tail samples staying within [0.8g, 1.2g]
        let immobileMs = 0;
        for (let i = samples.length - 1; i > 0; i--) {
          if (mags[i] >= 0.78 && mags[i] <= 1.22) immobileMs += samples[i].t - samples[i - 1].t;
          else break;
        }
        const postImpactImmobilitySec = Number((immobileMs / 1000).toFixed(2));

        lastTriggerRef.current = now;
        try {
          const resp = await apiFetch<{ detection: DetectionResult }>('/ai/fall/analyze', {
            method: 'POST',
            body: JSON.stringify({ samples: samples.slice(-50), peakG, minG, gyroPeakRadS, postImpactImmobilitySec }),
          });
          handleInferenceResult(resp.detection);
        } catch {
          // Respect server-side cooldown (429) or network errors
        }
      }
    };
    window.addEventListener('devicemotion', handler);
    return () => window.removeEventListener('devicemotion', handler);
  }, [motionActive]);

  const toggleFallSensor = async () => {
    if (motionActive) {
      setMotionActive(false);
      if (!voiceActive) setDetectionStatus('IDLE');
      return;
    }
    // iOS 13+ explicit DeviceMotionEvent permission request
    const dm = DeviceMotionEvent as unknown as { requestPermission?: () => Promise<'granted' | 'denied'> };
    if (typeof dm?.requestPermission === 'function') {
      try {
        const state = await dm.requestPermission();
        if (state !== 'granted') {
          setPermissionNote('Motion sensor permission denied by device. Use QA Fall Simulation buttons below.');
          return;
        }
      } catch {
        setPermissionNote('Could not request motion sensor permission. Use QA Fall Simulation buttons below.');
        return;
      }
    }
    setMotionActive(true);
    setDetectionStatus('MONITORING');
  };

  const simulateAudio = async (preset: 'SCREAM' | 'DISTRESS' | 'HELP_REQUEST' | 'VOICE_HELP_ME' | 'VOICE_EMERGENCY' | 'NORMAL') => {
    setBusy(true);
    try {
      const resp = await apiFetch<{ detection: DetectionResult }>('/ai/audio/analyze', {
        method: 'POST',
        body: JSON.stringify({ preset }),
      });
      handleInferenceResult(resp.detection);
    } finally {
      setBusy(false);
    }
  };

  const simulateFall = async (preset: 'HARD_FALL' | 'SLIP_FALL' | 'PHONE_DROP' | 'RUNNING' | 'WALKING') => {
    setBusy(true);
    try {
      const resp = await apiFetch<{ detection: DetectionResult }>('/ai/fall/analyze', {
        method: 'POST',
        body: JSON.stringify({ preset }),
      });
      handleInferenceResult(resp.detection);
    } finally {
      setBusy(false);
    }
  };

  const markFalseAlarm = async (eventId: string) => {
    setPendingEscalation(null);
    setDetectionStatus('FALSE_ALARM');
    await apiFetch(`/ai/events/${eventId}/feedback`, {
      method: 'POST',
      body: JSON.stringify({ isFalseAlarm: true, feedback: 'User cancelled auto-escalation as false alarm.' }),
    });
    setEvents((prev) =>
      prev.map((ev) => (ev.id === eventId ? { ...ev, isFalseAlarm: true, detectionStatus: 'FALSE_ALARM' } : ev))
    );
  };

  return (
    <div className="space-y-5">
      {/* Grace-period Escalation Countdown Banner */}
      {pendingEscalation && (
        <div className="rounded-2xl border-2 border-rose-500 bg-rose-950/70 p-5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-lg shadow-rose-950/50">
          <div className="flex items-start gap-3">
            <AlertTriangle className="w-7 h-7 text-rose-400 shrink-0 mt-0.5 animate-pulse" />
            <div>
              <div className="text-base font-bold text-rose-200">
                Escalating Emergency SOS in {pendingEscalation.secondsLeft}s
              </div>
              <div className="text-sm text-rose-200/80">
                Detected: <strong>{pendingEscalation.result.classificationLabel}</strong> (
                {Math.round(pendingEscalation.result.confidence * 100)}% confidence)
              </div>
            </div>
          </div>
          <div className="flex gap-2 w-full sm:w-auto">
            <button
              onClick={() => markFalseAlarm(pendingEscalation.result.id)}
              className="sc-btn-ghost flex-1 sm:flex-none border-rose-500/50 text-rose-200"
            >
              <XCircle className="w-4 h-4" /> Cancel (False Alarm)
            </button>
            <button
              onClick={() => setPendingEscalation((prev) => (prev ? { ...prev, secondsLeft: 0 } : null))}
              className="sc-btn-danger flex-1 sm:flex-none"
            >
              Escalate Now
            </button>
          </div>
        </div>
      )}

      {/* Live Listening & Sensor Controls */}
      <div className="grid lg:grid-cols-2 gap-5">
        <div className="sc-card p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div>
              <h3 className="font-semibold text-slate-100 flex items-center gap-2">
                <Volume2 className="w-4 h-4 text-sky-400" />
                Voice SOS & AI Audio Guard
              </h3>
              <p className="text-xs text-slate-400 mt-0.5">
                Detects <span className="text-slate-200 font-medium">"Help Me"</span>,{' '}
                <span className="text-slate-200 font-medium">"Emergency"</span>, screams & distress audio.
              </p>
            </div>
          <div className="flex items-center gap-2">
            <select
              className="bg-elevated border border-slate-700 rounded-lg px-2 py-1 text-[11px] text-slate-200"
              value={sttLocale}
              onChange={(e) => setSttLocale(e.target.value as typeof sttLocale)}
              title="Voice Recognition Language"
            >
              <option value="en-IN">en-IN</option>
              <option value="en-US">en-US</option>
              <option value="hi-IN">hi-IN</option>
              <option value="te-IN">te-IN</option>
            </select>
            <StatusBadge status={detectionStatus} />
          </div>
          </div>

          <div className="flex items-center gap-3">
            <button
              onClick={toggleVoiceListening}
              className={voiceActive ? 'sc-btn-danger flex-1' : 'sc-btn-primary flex-1'}
            >
              {voiceActive ? (
                <>
                  <MicOff className="w-4 h-4" /> Stop Listening
                </>
              ) : (
                <>
                  <Mic className="w-4 h-4" /> Start Voice SOS Mode
                </>
              )}
            </button>
            <button
              onClick={toggleFallSensor}
              className={motionActive ? 'sc-btn-safe' : 'sc-btn-ghost'}
            >
              <Smartphone className="w-4 h-4" />
              {motionActive ? 'Fall Sensor ON' : 'Fall Sensor'}
            </button>
          </div>

          {/* Audio Level Visualizer */}
          <div className="bg-elevated border border-slate-800 rounded-xl p-3 space-y-2">
            <div className="flex justify-between text-[11px] text-slate-400">
              <span className="flex items-center gap-1.5">
                <Radio className={`w-3.5 h-3.5 ${voiceActive ? 'text-rose-400 animate-pulse' : 'text-slate-600'}`} />
                {voiceActive ? `Mic Active · ${chunkCount} chunk(s) processed` : 'Standby — Consent-gated mic off'}
              </span>
              <span className="font-mono">{Math.round(audioLevel * 100)}%</span>
            </div>
            <div className="h-2 bg-slate-900 rounded-full overflow-hidden">
              <div
                className="h-full bg-gradient-to-r from-emerald-400 via-amber-400 to-rose-500 transition-all duration-75"
                style={{ width: `${Math.min(100, Math.round(audioLevel * 100))}%` }}
              />
            </div>
            <div className="bg-slate-950/70 border border-slate-800 rounded-lg p-2.5 min-h-[54px] text-xs leading-relaxed">
              <div className="text-[10px] font-semibold uppercase tracking-wider text-sky-400 mb-1">
                Live Transcript (Groq Whisper + Instant Interim)
              </div>
              {finalTranscript || interimTranscript ? (
                <p>
                  <span className="text-slate-100">{finalTranscript}</span>
                  {interimTranscript && <span className="text-slate-400 italic"> {interimTranscript}</span>}
                </p>
              ) : (
                <p className="text-slate-600 italic">
                  {voiceActive ? 'Listening for speech (silence filtered by VAD)...' : 'Start Voice SOS Mode to capture live speech transcript.'}
                </p>
              )}
            </div>
          </div>

          {permissionNote && (
            <div className="text-xs text-amber-300/90 bg-amber-500/10 border border-amber-500/30 rounded-xl p-3">
              {permissionNote}
            </div>
          )}

          {/* Audio Simulation Controls */}
          <div className="pt-1">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
              Signal Fusion Acoustic Profiles
            </div>
            <div className="flex flex-wrap gap-2">
              <button disabled={busy} onClick={() => simulateAudio('VOICE_HELP_ME')} className="sc-btn-ghost text-xs py-1.5 px-3 border-rose-500/40 text-rose-300">
                "Help Me"
              </button>
              <button disabled={busy} onClick={() => simulateAudio('VOICE_EMERGENCY')} className="sc-btn-ghost text-xs py-1.5 px-3 border-rose-500/40 text-rose-300">
                "Emergency"
              </button>
              <button disabled={busy} onClick={() => simulateAudio('SCREAM')} className="sc-btn-ghost text-xs py-1.5 px-3 border-rose-500/40 text-rose-300">
                Scream
              </button>
              <button disabled={busy} onClick={() => simulateAudio('DISTRESS')} className="sc-btn-ghost text-xs py-1.5 px-3 border-amber-500/40 text-amber-300">
                Distress Sound
              </button>
              <button disabled={busy} onClick={() => simulateAudio('HELP_REQUEST')} className="sc-btn-ghost text-xs py-1.5 px-3 border-amber-500/40 text-amber-300">
                Help Request
              </button>
              <button disabled={busy} onClick={() => simulateAudio('NORMAL')} className="sc-btn-ghost text-xs py-1.5 px-3">
                Normal Ambient
              </button>
            </div>
          </div>
        </div>

        {/* Fall Sensor Simulator & Latest Inference Result */}
        <div className="sc-card p-5 space-y-4">
          <div>
            <h3 className="font-semibold text-slate-100 flex items-center gap-2">
              <Activity className="w-4 h-4 text-amber-400" />
              Kinematics Classifier & Trajectory Engine
            </h3>
            <p className="text-xs text-slate-400 mt-0.5">
              5-second IMU ring buffer evaluating peak acceleration, free-fall minima, gyro excursion, and stillness duration (`sc-kinematics-v2.1`).
            </p>
          </div>

          <div>
            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 mb-2">
              Trajectory Calibration Replay
            </div>
            <div className="flex flex-wrap gap-2">
              <button disabled={busy} onClick={() => simulateFall('HARD_FALL')} className="sc-btn-ghost text-xs py-1.5 px-3 border-rose-500/40 text-rose-300">
                Hard Fall (3.85g)
              </button>
              <button disabled={busy} onClick={() => simulateFall('SLIP_FALL')} className="sc-btn-ghost text-xs py-1.5 px-3 border-amber-500/40 text-amber-300">
                Slip Fall (3.05g)
              </button>
              <button disabled={busy} onClick={() => simulateFall('PHONE_DROP')} className="sc-btn-ghost text-xs py-1.5 px-3">
                Phone Drop
              </button>
              <button disabled={busy} onClick={() => simulateFall('RUNNING')} className="sc-btn-ghost text-xs py-1.5 px-3">
                Running
              </button>
              <button disabled={busy} onClick={() => simulateFall('WALKING')} className="sc-btn-ghost text-xs py-1.5 px-3">
                Walking
              </button>
            </div>
          </div>

          {latestResult ? (
            <div className="bg-elevated border border-slate-800 rounded-xl p-4 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-sm text-slate-100">{latestResult.classificationLabel}</span>
                <StatusBadge status={latestResult.detectionStatus} />
              </div>
              <div className="grid grid-cols-3 gap-2 text-xs text-slate-400">
                <div>
                  <div className="text-slate-500">Fusion Score</div>
                  <div className="font-mono text-slate-100 font-semibold">{Math.round((latestResult.fusionScore ?? latestResult.confidence) * 100)}%</div>
                </div>
                <div>
                  <div className="text-slate-500">Threshold</div>
                  <div className="font-mono text-slate-100">{Math.round(latestResult.thresholdUsed * 100)}%</div>
                </div>
                <div>
                  <div className="text-slate-500">Engine</div>
                  <div className="font-mono text-slate-300 truncate">{latestResult.algorithmVersion ?? latestResult.modelVersion}</div>
                </div>
              </div>
              {latestResult.rationale && (
                <div className="text-[11px] text-slate-300 bg-slate-900/70 border border-slate-800 rounded-lg px-2.5 py-1.5">
                  {latestResult.rationale}
                </div>
              )}
              {latestResult.shouldEscalate && !latestResult.isFalseAlarm && (
                <button
                  onClick={() => markFalseAlarm(latestResult.id)}
                  className="text-xs text-amber-300 hover:text-amber-200 underline pt-1"
                >
                  Report as False Alarm (logs feedback for tuning)
                </button>
              )}
            </div>
          ) : (
            <div className="bg-elevated/60 border border-dashed border-slate-700 rounded-xl p-4 text-xs text-slate-500 flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-emerald-400" />
              Run a simulation or enable live Voice/Fall sensors to inspect real-time classification scores.
            </div>
          )}
        </div>
      </div>

      {/* Recent Detection Log */}
      <div className="sc-card p-5">
        <h4 className="text-sm font-semibold text-slate-200 mb-3">Recent AI Detection Events</h4>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="text-slate-500 border-b border-slate-800">
              <tr>
                <th className="py-2 pr-4">Classification</th>
                <th className="py-2 pr-4">Type</th>
                <th className="py-2 pr-4">Confidence</th>
                <th className="py-2 pr-4">Status</th>
                <th className="py-2 pr-4">Time</th>
                <th className="py-2 text-right">Tuning</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {events.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-4 text-slate-500 text-center">
                    No detection events recorded yet.
                  </td>
                </tr>
              ) : (
                events.slice(0, 8).map((ev) => (
                  <tr key={ev.id} className="text-slate-300">
                    <td className="py-2.5 pr-4 font-medium">{ev.classificationLabel}</td>
                    <td className="py-2.5 pr-4 font-mono text-slate-400">{ev.eventType}</td>
                    <td className="py-2.5 pr-4 font-mono">{Math.round(ev.confidence * 100)}%</td>
                    <td className="py-2.5 pr-4">
                      <StatusBadge status={ev.isFalseAlarm ? 'FALSE_ALARM' : ev.detectionStatus} />
                    </td>
                    <td className="py-2.5 pr-4 text-slate-500">{formatRelativeTime(ev.createdAt)}</td>
                    <td className="py-2.5 text-right">
                      {!ev.isFalseAlarm && ev.eventType !== 'NORMAL_ACTIVITY' && (
                        <button onClick={() => markFalseAlarm(ev.id)} className="text-amber-400 hover:underline">
                          Flag False Alarm
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
