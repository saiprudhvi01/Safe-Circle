import crypto from 'node:crypto';
import { z } from 'zod';
import { config } from '../config.js';

export type GroqTranscriptLabel = 'NORMAL' | 'HELP_REQUEST' | 'DISTRESS' | 'SCREAM' | 'EMERGENCY';

const transcriptClassificationSchema = z.object({
  label: z.enum(['NORMAL', 'HELP_REQUEST', 'DISTRESS', 'SCREAM', 'EMERGENCY']),
  confidence: z.number().min(0).max(1),
  rationale: z.string().min(4).max(320),
});

const routeAdvisorySchema = z.object({
  advisories: z.array(z.string().min(4).max(200)).min(1).max(4),
});

const incidentSummarySchema = z.object({
  headline: z.string().min(4).max(260),
  briefing: z.string().min(10).max(1200),
  recommendedAction: z.string().min(4).max(500),
});

export type GroqTranscriptResult = z.infer<typeof transcriptClassificationSchema>;
export type GroqRouteAdvisoryResult = z.infer<typeof routeAdvisorySchema>;
export type GroqIncidentSummaryResult = z.infer<typeof incidentSummarySchema>;

interface DedupeEntry<T> {
  expiresAt: number;
  value: T;
}

/**
 * Groq-powered intelligence layer supporting structured JSON transcript classification,
 * audio transcription (Whisper), route advisory synthesis, and incident commander briefings.
 * Includes request deduplication, timeouts, and exponential retry backoff.
 */
export interface GroqKeyOverride {
  apiKey?: string;
  model?: string;
}

class GroqIntelligenceService {
  private readonly cache = new Map<string, DedupeEntry<unknown>>();
  private readonly inFlight = new Map<string, Promise<unknown>>();
  private readonly cacheTtlMs = 20_000;

  isConfigured(override?: GroqKeyOverride): boolean {
    return Boolean(override?.apiKey?.trim() || config.ai.groqApiKey);
  }

  private resolveKey(override?: GroqKeyOverride): { apiKey: string; model: string } {
    return {
      apiKey: override?.apiKey?.trim() || config.ai.groqApiKey,
      model: override?.model?.trim() || config.ai.groqModel,
    };
  }

  async verifyKey(apiKey: string): Promise<{ ok: boolean; models: string[]; error?: string }> {
    const clean = apiKey.trim();
    if (!clean) return { ok: false, models: [], error: 'API key is required.' };
    try {
      const res = await fetch(`${config.ai.groqBaseUrl}/models`, {
        headers: { Authorization: `Bearer ${clean}` },
        signal: AbortSignal.timeout(8000),
      });
      if (!res.ok) return { ok: false, models: [], error: `Groq rejected key (HTTP ${res.status})` };
      const json = (await res.json()) as { data?: Array<{ id: string }> };
      const models = (json.data ?? []).map((m) => m.id).sort();
      return { ok: true, models };
    } catch (err) {
      return { ok: false, models: [], error: (err as Error).message };
    }
  }

  private hashKey(namespace: string, payload: unknown): string {
    return `${namespace}:${crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex').slice(0, 20)}`;
  }

  private async runWithDedupe<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const now = Date.now();
    const cached = this.cache.get(key) as DedupeEntry<T> | undefined;
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }

    const active = this.inFlight.get(key) as Promise<T> | undefined;
    if (active) return active;

    const task = fn()
      .then((value) => {
        this.cache.set(key, { expiresAt: Date.now() + this.cacheTtlMs, value });
        return value;
      })
      .finally(() => {
        this.inFlight.delete(key);
      });

    this.inFlight.set(key, task);
    return task;
  }

  private async executeChatJson<T>(
    systemPrompt: string,
    userPayload: Record<string, unknown>,
    schema: z.ZodType<T>,
    override?: GroqKeyOverride
  ): Promise<T | null> {
    const { apiKey, model } = this.resolveKey(override);
    if (!apiKey) return null;

    const maxAttempts = Math.max(1, config.ai.groqMaxRetries + 1);
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const res = await fetch(`${config.ai.groqBaseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            model,
            temperature: 0.1,
            response_format: { type: 'json_object' },
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: JSON.stringify(userPayload) },
            ],
          }),
          signal: AbortSignal.timeout(config.ai.groqTimeoutMs),
        });

        if (!res.ok) {
          throw new Error(`Groq API status ${res.status}`);
        }

        const data = (await res.json()) as { choices?: Array<{ message?: { content?: string } }> };
        const rawContent = data.choices?.[0]?.message?.content;
        if (!rawContent) throw new Error('Groq returned empty completion');

        const parsed = schema.safeParse(JSON.parse(rawContent));
        if (!parsed.success) throw new Error('Groq JSON failed schema validation');
        return parsed.data;
      } catch (err) {
        if (attempt >= maxAttempts) {
          console.warn(`[SafeCircle Groq] Request failed after ${attempt} attempts:`, (err as Error).message);
          return null;
        }
        const backoffMs = 350 * 2 ** (attempt - 1);
        await new Promise((r) => setTimeout(r, backoffMs));
      }
    }
    return null;
  }

  async classifyTranscript(
    transcript: string,
    telemetryVector: { rmsEnergy: number; peakFrequencyHz: number; zeroCrossingRate: number; spectralFlux: number },
    override?: GroqKeyOverride
  ): Promise<GroqTranscriptResult | null> {
    const clean = transcript.trim();
    if (!clean || !this.isConfigured(override)) return null;

    const key = this.hashKey('transcript', { clean, rms: Math.round(telemetryVector.rmsEnergy * 10), m: this.resolveKey(override).model });
    return this.runWithDedupe(key, () =>
      this.executeChatJson(
        [
          'You are SafeCircle AI, a personal safety audio intelligence classifier.',
          'Evaluate the transcript and acoustic telemetryVector.',
          'Return strict JSON with keys: label ("NORMAL"|"HELP_REQUEST"|"DISTRESS"|"SCREAM"|"EMERGENCY"), confidence (0..1), rationale (concise single sentence).',
        ].join(' '),
        { transcript: clean, telemetryVector },
        transcriptClassificationSchema,
        override
      )
    );
  }

  async transcribeAudioBuffer(
    buffer: Buffer,
    mimeType = 'audio/wav',
    options?: { language?: string; prompt?: string; override?: GroqKeyOverride }
  ): Promise<{ transcript: string; model: string } | null> {
    const { apiKey } = this.resolveKey(options?.override);
    if (!apiKey) return null;

    const biasPrompt =
      options?.prompt ??
      'Emergency distress phrases: help me, emergency, save me, stop, someone is following me, call police, danger, SOS, leave me alone, I am hurt, please help.';

    const maxAttempts = Math.max(1, config.ai.groqMaxRetries + 1);
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      try {
        const form = new FormData();
        form.append('file', new Blob([new Uint8Array(buffer)], { type: mimeType }), 'audio-window.wav');
        form.append('model', config.ai.groqAudioModel);
        form.append('response_format', 'json');
        form.append('temperature', '0');
        form.append('prompt', biasPrompt);
        if (options?.language) {
          form.append('language', options.language.split('-')[0]);
        }

        const res = await fetch(`${config.ai.groqBaseUrl}/audio/transcriptions`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}` },
          body: form,
          signal: AbortSignal.timeout(config.ai.groqTimeoutMs + 3000),
        });
        if (!res.ok) throw new Error(`Groq transcription status ${res.status}`);

        const data = (await res.json()) as { text?: string };
        return { transcript: data.text?.trim() ?? '', model: config.ai.groqAudioModel };
      } catch {
        if (attempt >= maxAttempts) return null;
        await new Promise((r) => setTimeout(r, 350 * 2 ** (attempt - 1)));
      }
    }
    return null;
  }

  async synthesizeRouteAdvisory(
    context: {
      routeName: string;
      riskLevel: string;
      routeIndex: number;
      distanceKm: number;
      etaMinutes: number;
      hourOfDay: number;
      nearestZone?: string | null;
    },
    override?: GroqKeyOverride
  ): Promise<string[] | null> {
    if (!this.isConfigured(override)) return null;
    const key = this.hashKey('route-adv', context);
    const res = await this.runWithDedupe(key, () =>
      this.executeChatJson(
        'You are SafeCircle AI route safety advisor. Return strict JSON: {"advisories": [2 to 3 crisp, actionable pedestrian safety recommendations]}.',
        context,
        routeAdvisorySchema,
        override
      )
    );
    return res?.advisories ?? null;
  }

  async generateIncidentSummary(
    context: {
      triggerType: string;
      sosStatus: string;
      addressLabel: string;
      severity: string;
      timelineMessages: string[];
      aiLabels: string[];
      volunteerName?: string | null;
    },
    override?: GroqKeyOverride
  ): Promise<GroqIncidentSummaryResult | null> {
    if (!this.isConfigured(override)) return null;
    const key = this.hashKey('inc-sum', context);
    return this.runWithDedupe(key, () =>
      this.executeChatJson(
        'You are SafeCircle AI incident commander analyst. Return ONLY a strict JSON object with these exact camelCase keys: "headline" (concise title under 120 chars), "briefing" (2 concise sentences under 400 chars), and "recommendedAction" (1 concise action under 180 chars).',
        context,
        incidentSummarySchema,
        override
      )
    );
  }
}

export const groqService = new GroqIntelligenceService();
