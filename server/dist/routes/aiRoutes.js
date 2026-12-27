import multer from 'multer';
import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { requireAuth } from '../middleware/auth.js';
import { audioDetectionService, fallDetectionService, transcribeAudioChunk } from '../services/aiDetectionService.js';
import { logAudit } from '../services/auditService.js';
import { groqService } from '../services/groqService.js';
import { realtimeService } from '../services/realtimeService.js';
import { redisService } from '../services/redisService.js';
export const aiRouter = Router();
function getGroqOverrideFromHeaders(req) {
    const apiKey = req.header('x-groq-api-key')?.trim();
    const model = req.header('x-groq-model')?.trim();
    return apiKey || model ? { apiKey, model } : undefined;
}
// Public-safe key validator (lets the APK Settings screen verify the user's own Groq API key)
aiRouter.post('/groq/verify', async (req, res) => {
    const apiKey = typeof req.body?.apiKey === 'string' ? req.body.apiKey : req.header('x-groq-api-key') ?? '';
    const result = await groqService.verifyKey(apiKey);
    res.status(result.ok ? 200 : 400).json(result);
});
const audioUpload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: 4 * 1024 * 1024 },
});
aiRouter.use(requireAuth);
const audioSchema = z.object({
    rmsEnergy: z.number().min(0).max(1).optional(),
    peakFrequencyHz: z.number().min(0).max(20000).optional(),
    zeroCrossingRate: z.number().min(0).max(1).optional(),
    spectralFlux: z.number().min(0).max(1).optional(),
    transcript: z.string().max(400).optional(),
    preset: z.enum(['SCREAM', 'DISTRESS', 'HELP_REQUEST', 'VOICE_HELP_ME', 'VOICE_EMERGENCY', 'NORMAL']).optional(),
    sosAlertId: z.string().optional(),
});
const fallSchema = z.object({
    samples: z
        .array(z.object({ x: z.number(), y: z.number(), z: z.number(), gyro: z.number().optional(), t: z.number().optional() }))
        .optional(),
    peakG: z.number().min(0).max(30).optional(),
    minG: z.number().min(0).max(5).optional(),
    postImpactImmobilitySec: z.number().min(0).max(120).optional(),
    gyroPeakRadS: z.number().min(0).max(30).optional(),
    preset: z.enum(['HARD_FALL', 'SLIP_FALL', 'WALKING', 'RUNNING', 'PHONE_DROP']).optional(),
    sosAlertId: z.string().optional(),
});
function persistDetection(userId, result, sosAlertId) {
    const db = getDb();
    const id = uuidv4();
    const now = new Date().toISOString();
    db.prepare(`
    INSERT INTO ai_detection_events (
      id, user_id, sos_alert_id, event_type, detection_status, classification_label,
      confidence, model_version, threshold_used, raw_features_json, is_false_alarm, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).run(id, userId, sosAlertId ?? null, result.eventType, result.detectionStatus, result.classificationLabel, result.confidence, result.modelVersion, result.thresholdUsed, JSON.stringify(result.features), now);
    realtimeService.broadcast({
        type: 'AI_DETECTION',
        payload: {
            id,
            userId,
            ...result,
            createdAt: now,
        },
        userIds: [userId],
        roles: result.shouldEscalate ? ['ADMIN'] : undefined,
    });
    return { id, createdAt: now, ...result };
}
aiRouter.post('/audio/analyze', async (req, res) => {
    const parsed = audioSchema.safeParse(req.body);
    if (!parsed.success) {
        res.status(400).json({ error: 'Invalid audio sample payload', details: parsed.error.flatten() });
        return;
    }
    // Server-side cooldown enforcement (`config.ai.cooldownMs`) for non-preset escalation triggers
    if (!parsed.data.preset) {
        const cd = await redisService.checkAndSetCooldown(`audio:${req.user.id}`, config.ai.cooldownMs);
        if (!cd.allowed) {
            res.status(429).json({
                error: `AI audio analysis cooldown active. Retry in ${Math.ceil(cd.retryAfterMs / 1000)}s.`,
                retryAfterMs: cd.retryAfterMs,
            });
            return;
        }
    }
    const result = await audioDetectionService.analyzeWithGroq(parsed.data, getGroqOverrideFromHeaders(req));
    const stored = persistDetection(req.user.id, result, parsed.data.sosAlertId);
    res.json({ detection: stored });
});
/**
 * Receives raw 16 kHz PCM/WAV audio window chunks from client AudioWorklet,
 * transcribes via Groq Whisper or Deepgram when configured, and runs distress inference.
 */
aiRouter.post('/audio/stream', audioUpload.single('audio'), async (req, res) => {
    if (!req.file) {
        res.status(400).json({ error: 'Audio chunk file field "audio" is required.' });
        return;
    }
    const cd = await redisService.checkAndSetCooldown(`audio-stream:${req.user.id}`, config.ai.cooldownMs);
    if (!cd.allowed) {
        res.status(429).json({
            error: `AI stream cooldown active. Retry in ${Math.ceil(cd.retryAfterMs / 1000)}s.`,
            retryAfterMs: cd.retryAfterMs,
        });
        return;
    }
    const groqOverride = getGroqOverrideFromHeaders(req);
    const language = typeof req.body?.language === 'string' ? req.body.language : 'en';
    const stt = await transcribeAudioChunk(req.file.buffer, req.file.mimetype, language, groqOverride).catch(() => null);
    const rmsEnergy = Number(req.body?.rmsEnergy ?? 0.2);
    const peakFrequencyHz = Number(req.body?.peakFrequencyHz ?? 400);
    const zeroCrossingRate = Number(req.body?.zeroCrossingRate ?? 0.08);
    const spectralFlux = Number(req.body?.spectralFlux ?? 0.2);
    const result = await audioDetectionService.analyzeWithGroq({
        transcript: stt?.transcript || undefined,
        rmsEnergy,
        peakFrequencyHz,
        zeroCrossingRate,
        spectralFlux,
    }, groqOverride);
    if (stt) {
        result.features = { ...result.features, transcriptionProvider: stt.provider, transcript: stt.transcript };
    }
    const stored = persistDetection(req.user.id, result, req.body?.sosAlertId);
    res.json({ detection: stored, provider: stt?.provider ?? result.algorithmVersion });
});
aiRouter.post('/fall/analyze', async (req, res) => {
    const parsed = fallSchema.safeParse(req.body);
    if (!parsed.success) {
        res.status(400).json({ error: 'Invalid sensor payload', details: parsed.error.flatten() });
        return;
    }
    if (!parsed.data.preset) {
        const cd = await redisService.checkAndSetCooldown(`fall:${req.user.id}`, config.ai.cooldownMs);
        if (!cd.allowed) {
            res.status(429).json({
                error: `Fall detection cooldown active. Retry in ${Math.ceil(cd.retryAfterMs / 1000)}s.`,
                retryAfterMs: cd.retryAfterMs,
            });
            return;
        }
    }
    const result = fallDetectionService.analyze(parsed.data);
    const stored = persistDetection(req.user.id, result, parsed.data.sosAlertId);
    res.json({ detection: stored });
});
aiRouter.post('/events/:id/feedback', (req, res) => {
    const parsed = z
        .object({
        isFalseAlarm: z.boolean(),
        feedback: z.string().max(400).optional(),
    })
        .safeParse(req.body);
    if (!parsed.success) {
        res.status(400).json({ error: 'Invalid feedback payload' });
        return;
    }
    const db = getDb();
    const existing = db
        .prepare('SELECT * FROM ai_detection_events WHERE id = ? AND (user_id = ? OR ? = \'ADMIN\')')
        .get(req.params.id, req.user.id, req.user.role);
    if (!existing) {
        res.status(404).json({ error: 'AI detection event not found.' });
        return;
    }
    const nextStatus = parsed.data.isFalseAlarm ? 'FALSE_ALARM' : 'CONFIRMED';
    db.prepare(`
    UPDATE ai_detection_events
    SET is_false_alarm = ?, detection_status = ?, user_feedback = ?
    WHERE id = ?
  `).run(parsed.data.isFalseAlarm ? 1 : 0, nextStatus, parsed.data.feedback ?? '', req.params.id);
    logAudit({
        actorUserId: req.user.id,
        actorRole: req.user.role,
        action: parsed.data.isFalseAlarm ? 'AI_FALSE_ALARM_FLAGGED' : 'AI_DETECTION_CONFIRMED',
        entityType: 'ai_detection_event',
        entityId: req.params.id,
        details: { feedback: parsed.data.feedback ?? '' },
        ipAddress: req.ip,
    });
    res.json({ ok: true, detectionStatus: nextStatus, isFalseAlarm: parsed.data.isFalseAlarm });
});
aiRouter.get('/events', (req, res) => {
    const db = getDb();
    const rows = db
        .prepare('SELECT * FROM ai_detection_events WHERE user_id = ? ORDER BY created_at DESC LIMIT 40')
        .all(req.user.id);
    res.json({
        events: rows.map((r) => ({
            id: r.id,
            sosAlertId: r.sos_alert_id,
            eventType: r.event_type,
            detectionStatus: r.detection_status,
            classificationLabel: r.classification_label,
            confidence: r.confidence,
            modelVersion: r.model_version,
            thresholdUsed: r.threshold_used,
            features: JSON.parse(String(r.raw_features_json ?? '{}')),
            isFalseAlarm: Boolean(r.is_false_alarm),
            userFeedback: r.user_feedback ?? '',
            createdAt: r.created_at,
        })),
    });
});
//# sourceMappingURL=aiRoutes.js.map