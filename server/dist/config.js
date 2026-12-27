import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
dotenv.config();
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(__dirname, '..');
const DEV_DEFAULTS = {
    jwtAccessSecret: 'safecircle-dev-access-secret-change-me-in-prod-32bytes',
    jwtRefreshSecret: 'safecircle-dev-refresh-secret-change-me-in-prod-32bytes',
    signedUrlSecret: 'safecircle-dev-signed-url-secret-change-me-in-prod',
};
const nodeEnv = process.env.NODE_ENV ?? 'development';
export const config = {
    port: Number(process.env.PORT ?? 4000),
    nodeEnv,
    isProduction: nodeEnv === 'production',
    // Automatically uses Render's built-in RENDER_EXTERNAL_URL so email /track/<token> links work without extra env config
    clientOrigin: process.env.CLIENT_ORIGIN || process.env.RENDER_EXTERNAL_URL || 'http://localhost:5173',
    // Region Defaults (live GPS always takes priority; neutral India fallback center before GPS resolves)
    defaultRegion: {
        country: process.env.DEFAULT_COUNTRY ?? 'IN',
        centerLat: Number(process.env.DEFAULT_LAT ?? 20.5937),
        centerLng: Number(process.env.DEFAULT_LNG ?? 78.9629),
        cityLabel: process.env.DEFAULT_CITY_LABEL ?? 'India',
    },
    // Database (SQLite default; PostgreSQL + PostGIS via DATABASE_URL)
    databaseProvider: (process.env.DATABASE_PROVIDER ?? (process.env.DATABASE_URL ? 'postgres' : 'sqlite')),
    databasePath: path.resolve(serverRoot, process.env.DATABASE_PATH ?? './data/safecircle.db'),
    databaseUrl: process.env.DATABASE_URL ?? '',
    // Redis (Pub/Sub + Rate Limiting; falls back to in-memory when unset)
    redisUrl: process.env.REDIS_URL ?? '',
    redisChannel: process.env.REDIS_CHANNEL ?? 'safecircle:events',
    // Security & Auth
    jwtAccessSecret: process.env.JWT_ACCESS_SECRET ?? DEV_DEFAULTS.jwtAccessSecret,
    jwtRefreshSecret: process.env.JWT_REFRESH_SECRET ?? DEV_DEFAULTS.jwtRefreshSecret,
    signedUrlSecret: process.env.SIGNED_URL_SECRET ?? DEV_DEFAULTS.signedUrlSecret,
    jwtAccessExpiresIn: process.env.JWT_ACCESS_EXPIRES_IN ?? '15m',
    jwtRefreshDays: Number(process.env.JWT_REFRESH_DAYS ?? 7),
    signedUrlTtlSeconds: Number(process.env.SIGNED_URL_TTL_SECONDS ?? 300),
    // Object Storage (local | s3 | r2)
    storageProvider: (process.env.STORAGE_PROVIDER ?? 'local'),
    uploadDir: path.resolve(serverRoot, process.env.UPLOAD_DIR ?? './data/uploads'),
    s3: {
        bucket: process.env.S3_BUCKET ?? '',
        region: process.env.S3_REGION ?? 'auto',
        endpoint: process.env.S3_ENDPOINT ?? '',
        accessKeyId: process.env.S3_ACCESS_KEY_ID ?? '',
        secretAccessKey: process.env.S3_SECRET_ACCESS_KEY ?? '',
        forcePathStyle: process.env.S3_FORCE_PATH_STYLE === 'true',
    },
    // Notifications (In-App WebSocket Primary + SMTP/Resend Email + optional SMS/Push)
    notificationProvider: (process.env.NOTIFICATION_PROVIDER ?? 'auto'),
    smsProvider: (process.env.SMS_PROVIDER ?? (process.env.MSG91_AUTH_KEY ? 'msg91' : process.env.TWILIO_ACCOUNT_SID ? 'twilio' : 'local')),
    notifications: {
        maxRetries: Number(process.env.NOTIFY_MAX_RETRIES ?? 2),
        retryDelayMs: Number(process.env.NOTIFY_RETRY_DELAY_MS ?? 800),
        smtp: {
            host: process.env.SMTP_HOST ?? '',
            port: Number(process.env.SMTP_PORT ?? 587),
            secure: process.env.SMTP_SECURE === 'true',
            user: process.env.SMTP_USER ?? '',
            pass: process.env.SMTP_PASS ?? '',
            from: process.env.EMAIL_FROM ?? process.env.SMTP_USER ?? 'SafeCircle AI <alerts@safecircle.ai>',
        },
        gmail: {
            clientId: process.env.GMAIL_CLIENT_ID ?? '',
            clientSecret: process.env.GMAIL_CLIENT_SECRET ?? '',
            refreshToken: process.env.GMAIL_REFRESH_TOKEN ?? '',
            senderEmail: process.env.GMAIL_SENDER_EMAIL ?? process.env.EMAIL_FROM ?? 'SafeCircle AI <saiprudhvibodempudi11@gmail.com>',
            redirectUri: process.env.GMAIL_REDIRECT_URI ??
                `${(process.env.RENDER_EXTERNAL_URL || 'http://localhost:4000').replace(/\/$/, '')}/api/auth/gmail/callback`,
        },
        brevo: {
            apiKey: process.env.BREVO_API_KEY ?? '',
            from: process.env.EMAIL_FROM ?? process.env.SMTP_USER ?? 'SafeCircle AI <alerts@safecircle.ai>',
        },
        resend: {
            apiKey: process.env.RESEND_API_KEY ?? '',
            from: process.env.EMAIL_FROM ?? 'SafeCircle AI <alerts@safecircle.ai>',
            webhookSecret: process.env.RESEND_WEBHOOK_SECRET ?? '',
        },
        twilio: {
            accountSid: process.env.TWILIO_ACCOUNT_SID ?? '',
            authToken: process.env.TWILIO_AUTH_TOKEN ?? '',
            fromNumber: process.env.TWILIO_PHONE_NUMBER ?? '',
            whatsappFrom: process.env.TWILIO_WHATSAPP_FROM ?? '',
            statusCallbackUrl: process.env.TWILIO_STATUS_CALLBACK_URL ?? '',
        },
        msg91: {
            authKey: process.env.MSG91_AUTH_KEY ?? '',
            senderId: process.env.MSG91_SENDER_ID ?? 'SFCRCL',
            templateId: process.env.MSG91_TEMPLATE_ID ?? '',
            whatsappIntegratedNumber: process.env.MSG91_WHATSAPP_NUMBER ?? '',
        },
        fcm: {
            projectId: process.env.FIREBASE_PROJECT_ID ?? '',
            clientEmail: process.env.FIREBASE_CLIENT_EMAIL ?? '',
            privateKey: (process.env.FIREBASE_PRIVATE_KEY ?? '').replace(/\\n/g, '\n'),
        },
        vapid: {
            publicKey: process.env.VAPID_PUBLIC_KEY ?? '',
            privateKey: process.env.VAPID_PRIVATE_KEY ?? '',
            subject: process.env.VAPID_SUBJECT ?? 'mailto:ops@safecircle.ai',
        },
    },
    // Routing & Geocoding (OpenRouteService + LocationIQ/Nominatim)
    routing: {
        provider: (process.env.ROUTING_PROVIDER ?? (process.env.ORS_API_KEY ? 'ors' : 'spatial')),
        orsApiKey: process.env.ORS_API_KEY ?? '',
        orsBaseUrl: process.env.ORS_BASE_URL ?? 'https://api.openrouteservice.org',
    },
    geocoding: {
        provider: (process.env.GEOCODING_PROVIDER ?? (process.env.LOCATIONIQ_API_KEY ? 'locationiq' : 'nominatim')),
        locationIqApiKey: process.env.LOCATIONIQ_API_KEY ?? '',
        nominatimBaseUrl: process.env.NOMINATIM_BASE_URL ?? 'https://nominatim.openstreetmap.org',
        nominatimUserAgent: process.env.NOMINATIM_USER_AGENT ?? 'SafeCircleAI/1.0 (ops@safecircle.ai)',
    },
    // Intelligence Layer (Groq primary engine + algorithmic fusion & kinematics engines)
    ai: {
        audioProvider: (process.env.AUDIO_MODEL_PROVIDER ?? (process.env.GROQ_API_KEY ? 'groq' : process.env.DEEPGRAM_API_KEY ? 'deepgram' : 'local-fusion')),
        groqApiKey: process.env.GROQ_API_KEY ?? '',
        groqModel: process.env.GROQ_MODEL ?? 'openai/gpt-oss-20b',
        groqAudioModel: process.env.GROQ_AUDIO_MODEL ?? 'whisper-large-v3-turbo',
        groqBaseUrl: process.env.GROQ_BASE_URL ?? 'https://api.groq.com/openai/v1',
        groqTimeoutMs: Number(process.env.GROQ_TIMEOUT_MS ?? 8000),
        groqMaxRetries: Number(process.env.GROQ_MAX_RETRIES ?? 2),
        deepgramApiKey: process.env.DEEPGRAM_API_KEY ?? '',
        fallModelPath: process.env.FALL_MODEL_PATH ?? '',
        screamThreshold: Number(process.env.AI_SCREAM_THRESHOLD ?? 0.72),
        distressThreshold: Number(process.env.AI_DISTRESS_THRESHOLD ?? 0.68),
        fallImpactG: Number(process.env.AI_FALL_IMPACT_G ?? 2.6),
        cooldownMs: Number(process.env.AI_COOLDOWN_MS ?? 15000),
        graceCountdownSeconds: Number(process.env.AI_GRACE_COUNTDOWN_SECONDS ?? 10),
    },
};
/**
 * Security guard: refuses startup in NODE_ENV=production if any JWT or signed-URL
 * secret still uses a development default or is dangerously short.
 */
export function assertProductionSecurityConfig(envOverride) {
    const effectiveEnv = envOverride?.nodeEnv ?? config.nodeEnv;
    if (effectiveEnv !== 'production')
        return;
    const access = envOverride?.jwtAccessSecret ?? config.jwtAccessSecret;
    const refresh = envOverride?.jwtRefreshSecret ?? config.jwtRefreshSecret;
    const signed = envOverride?.signedUrlSecret ?? config.signedUrlSecret;
    const errors = [];
    if (access === DEV_DEFAULTS.jwtAccessSecret || access.length < 32) {
        errors.push('JWT_ACCESS_SECRET must be set to a strong secret (>=32 chars) and not match the dev default.');
    }
    if (refresh === DEV_DEFAULTS.jwtRefreshSecret || refresh.length < 32) {
        errors.push('JWT_REFRESH_SECRET must be set to a strong secret (>=32 chars) and not match the dev default.');
    }
    if (signed === DEV_DEFAULTS.signedUrlSecret || signed.length < 24) {
        errors.push('SIGNED_URL_SECRET must be set to a strong secret (>=24 chars) and not match the dev default.');
    }
    if (errors.length > 0) {
        throw new Error(`[SafeCircle Security Guard] Refusing to start in production:\n- ${errors.join('\n- ')}`);
    }
}
//# sourceMappingURL=config.js.map