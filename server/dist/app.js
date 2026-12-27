import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { config } from './config.js';
import { adminRouter } from './routes/adminRoutes.js';
import { aiRouter } from './routes/aiRoutes.js';
import { authRouter } from './routes/authRoutes.js';
import { fileRouter } from './routes/fileRoutes.js';
import { gmailAuthRouter } from './routes/gmailAuthRoutes.js';
import { locationRouter } from './routes/locationRoutes.js';
import { sosRouter } from './routes/sosRoutes.js';
import { userRouter } from './routes/userRoutes.js';
import { volunteerRouter } from './routes/volunteerRoutes.js';
import { webhookRouter } from './routes/webhookRoutes.js';
import { getEmailTransportMode } from './services/notificationService.js';
import { realtimeService } from './services/realtimeService.js';
export function createApp() {
    const app = express();
    // Required behind Cloudflare Tunnel, Render, Railway & reverse proxies so rate limiters see real client IP
    app.set('trust proxy', 1);
    app.use(helmet({
        contentSecurityPolicy: false, // Allows OpenStreetMap tiles, Google Fonts & WSS from public origin
        crossOriginResourcePolicy: { policy: 'cross-origin' },
    }));
    app.use(cors({
        origin: (origin, callback) => {
            if (!origin)
                return callback(null, true);
            if (config.clientOrigin === '*')
                return callback(null, true);
            const allowed = new Set([
                config.clientOrigin,
                'http://localhost:5173',
                'http://127.0.0.1:5173',
                'https://localhost',
                'http://localhost',
                'capacitor://localhost',
            ]);
            // Allow local LAN origins for mobile device testing on the same Wi-Fi
            if (allowed.has(origin) ||
                /^https?:\/\/(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(origin)) {
                return callback(null, true);
            }
            return callback(null, true);
        },
        credentials: true,
        allowedHeaders: ['Content-Type', 'Authorization', 'x-groq-api-key', 'x-groq-model'],
    }));
    app.use(express.json({ limit: '2mb' }));
    app.use(express.urlencoded({ extended: false })); // Needed for Twilio form-encoded status webhooks
    app.get('/api/health', (_req, res) => {
        res.json({
            status: 'ok',
            service: 'SafeCircle AI API',
            emailTransport: getEmailTransportMode(),
            wsConnections: realtimeService.getConnectedCount(),
            timestamp: new Date().toISOString(),
        });
    });
    app.use('/api/auth', authRouter);
    app.use('/api/auth/gmail', gmailAuthRouter);
    app.use('/api/user', userRouter);
    app.use('/api/sos', sosRouter);
    app.use('/api/ai', aiRouter);
    app.use('/api/location', locationRouter);
    app.use('/api/volunteer', volunteerRouter);
    app.use('/api/admin', adminRouter);
    app.use('/api/files', fileRouter);
    app.use('/api/webhooks', webhookRouter);
    // Direct mobile APK download endpoint
    app.get('/download/safecircle-ai.apk', (_req, res) => {
        const __dirname = path.dirname(fileURLToPath(import.meta.url));
        const apkPath = path.resolve(__dirname, '..', '..', 'SafeCircle-AI.apk');
        if (!fs.existsSync(apkPath)) {
            res.status(404).json({ error: 'APK not built yet.' });
            return;
        }
        res.setHeader('Content-Type', 'application/vnd.android.package-archive');
        res.setHeader('Content-Disposition', 'attachment; filename="SafeCircle-AI.apk"');
        res.sendFile(apkPath);
    });
    // Serve built React web app & /track/<token> pages directly so email links work in ANY city
    const __appDir = path.dirname(fileURLToPath(import.meta.url));
    const clientDistDir = path.resolve(__appDir, '..', '..', 'client', 'dist');
    if (fs.existsSync(clientDistDir)) {
        app.use(express.static(clientDistDir, { maxAge: '1h' }));
        app.get(/^(?!\/api\/|\/ws|\/download\/).*/, (_req, res) => {
            res.sendFile(path.join(clientDistDir, 'index.html'));
        });
    }
    app.use((_req, res) => {
        res.status(404).json({ error: 'Endpoint not found' });
    });
    app.use((err, _req, res, _next) => {
        console.error('Unhandled server error:', err);
        res.status(500).json({ error: 'Internal server error' });
    });
    return app;
}
//# sourceMappingURL=app.js.map