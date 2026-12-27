import http from 'node:http';
import bcrypt from 'bcryptjs';
import { v4 as uuidv4 } from 'uuid';
import { createApp } from './app.js';
import { assertProductionSecurityConfig, config } from './config.js';
import { getDb } from './db/index.js';
import { realtimeService } from './services/realtimeService.js';
import { redisService } from './services/redisService.js';
assertProductionSecurityConfig();
function bootstrapAdminFromEnvIfSet() {
    const email = process.env.BOOTSTRAP_ADMIN_EMAIL?.trim().toLowerCase();
    const password = process.env.BOOTSTRAP_ADMIN_PASSWORD;
    if (!email || !password)
        return;
    const db = getDb();
    const exists = db.prepare('SELECT id FROM users WHERE email = ?').get(email);
    if (exists)
        return;
    const now = new Date().toISOString();
    db.prepare(`
    INSERT INTO users (id, email, phone, full_name, password_hash, role, status, permissions_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'ADMIN', 'ACTIVE', '{"location":true,"microphone":false,"motion":false,"notifications":true}', ?, ?)
  `).run(uuidv4(), email, process.env.BOOTSTRAP_ADMIN_PHONE ?? '+910000000000', 'System Admin', bcrypt.hashSync(password, 10), now, now);
    console.log(`[SafeCircle DB] Bootstrapped admin account: ${email}`);
}
async function start() {
    getDb();
    bootstrapAdminFromEnvIfSet();
    console.log('[SafeCircle DB] Clean database ready (no demo accounts or demo records auto-seeded).');
    await redisService.init();
    const app = createApp();
    const server = http.createServer(app);
    realtimeService.attach(server);
    server.listen(config.port, '0.0.0.0', () => {
        console.log(`[SafeCircle API] Running on http://0.0.0.0:${config.port}`);
        console.log(`[SafeCircle WS]  Listening on ws://0.0.0.0:${config.port}/ws`);
        console.log(`[SafeCircle]     Email SMTP: ${config.notifications.smtp.host ? 'configured' : 'unset'} · Resend: ${config.notifications.resend.apiKey ? 'configured' : 'unset'} · Groq: ${config.ai.groqApiKey ? config.ai.groqModel : 'unset'}`);
    });
}
start().catch((err) => {
    console.error('Fatal startup error:', err);
    process.exit(1);
});
//# sourceMappingURL=index.js.map