import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { authLimiter, hashToken, issueTokenPair, requireAuth } from '../middleware/auth.js';
import { logAudit } from '../services/auditService.js';
export const authRouter = Router();
const registerSchema = z.object({
    fullName: z.string().min(2).max(120),
    email: z.string().email(),
    phone: z.string().min(7).max(24),
    password: z.string().min(8).max(128),
    role: z.enum(['USER', 'VOLUNTEER', 'ADMIN']).default('USER'),
    cancelPin: z.string().regex(/^\d{4,6}$/).optional(),
});
// Tells AuthPage whether initial Admin bootstrap is still available (zero hardcoded demo accounts)
authRouter.get('/setup-status', (_req, res) => {
    const db = getDb();
    const row = db.prepare(`SELECT COUNT(*) AS count FROM users WHERE role = 'ADMIN'`).get();
    res.json({ hasAdmin: row.count > 0 });
});
const loginSchema = z.object({
    identifier: z.string().min(3), // email or phone
    password: z.string().min(1),
});
const refreshSchema = z.object({
    refreshToken: z.string().min(20),
});
function formatUserRow(row) {
    return {
        id: row.id,
        email: row.email,
        phone: row.phone,
        fullName: row.full_name,
        role: row.role,
        status: row.status,
        medicalNotes: row.medical_notes ?? '',
        safetyNotes: row.safety_notes ?? '',
        hasCancelPin: Boolean(row.cancel_pin_hash),
        permissions: JSON.parse(String(row.permissions_json ?? '{}')),
        lastLocation: row.last_lat != null && row.last_lng != null
            ? {
                lat: row.last_lat,
                lng: row.last_lng,
                accuracy: row.last_accuracy ?? 15,
                recordedAt: row.last_location_at,
            }
            : null,
        createdAt: row.created_at,
    };
}
authRouter.post('/register', authLimiter, (req, res) => {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) {
        res.status(400).json({ error: 'Invalid registration data', details: parsed.error.flatten() });
        return;
    }
    const db = getDb();
    const { fullName, email, phone, password, role, cancelPin } = parsed.data;
    const normalizedEmail = email.toLowerCase().trim();
    const exists = db.prepare('SELECT id FROM users WHERE email = ?').get(normalizedEmail);
    if (exists) {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
    }
    // Only allow registering ADMIN via UI when zero admins exist (clean first-run bootstrap)
    if (role === 'ADMIN') {
        const adminCount = db.prepare(`SELECT COUNT(*) AS count FROM users WHERE role = 'ADMIN'`).get().count;
        if (adminCount > 0) {
            res.status(403).json({ error: 'An administrator account already exists.' });
            return;
        }
    }
    const id = uuidv4();
    const now = new Date().toISOString();
    const passwordHash = bcrypt.hashSync(password, 10);
    const cancelPinHash = cancelPin ? bcrypt.hashSync(cancelPin, 10) : null;
    db.prepare(`
    INSERT INTO users (
      id, email, phone, full_name, password_hash, role, status,
      cancel_pin_hash, permissions_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?)
  `).run(id, normalizedEmail, phone.trim(), fullName.trim(), passwordHash, role, cancelPinHash, JSON.stringify({ location: false, microphone: false, motion: false, notifications: true }), now, now);
    if (role === 'VOLUNTEER') {
        db.prepare(`
      INSERT INTO volunteer_profiles (user_id, service_types_json, availability, verification_status, created_at, updated_at)
      VALUES (?, '[]', 'OFFLINE', 'UNSUBMITTED', ?, ?)
    `).run(id, now, now);
    }
    const tokens = issueTokenPair({ id, email: normalizedEmail, role });
    logAudit({
        actorUserId: id,
        actorRole: role,
        action: 'USER_REGISTERED',
        entityType: 'user',
        entityId: id,
        details: { role, email: normalizedEmail },
        ipAddress: req.ip,
    });
    const userRow = db.prepare('SELECT * FROM users WHERE id = ?').get(id);
    res.status(201).json({
        user: formatUserRow(userRow),
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
    });
});
authRouter.post('/login', authLimiter, (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
        res.status(400).json({ error: 'Email/phone and password are required.' });
        return;
    }
    const db = getDb();
    const ident = parsed.data.identifier.trim().toLowerCase();
    const row = db
        .prepare('SELECT * FROM users WHERE lower(email) = ? OR phone = ?')
        .get(ident, parsed.data.identifier.trim());
    if (!row || !bcrypt.compareSync(parsed.data.password, String(row.password_hash))) {
        res.status(401).json({ error: 'Invalid credentials.' });
        return;
    }
    if (row.status === 'SUSPENDED') {
        res.status(403).json({ error: 'Your account has been suspended by an administrator.' });
        return;
    }
    const tokens = issueTokenPair({
        id: String(row.id),
        email: String(row.email),
        role: row.role,
    });
    logAudit({
        actorUserId: String(row.id),
        actorRole: String(row.role),
        action: 'USER_LOGIN',
        entityType: 'user',
        entityId: String(row.id),
        ipAddress: req.ip,
    });
    let volunteerProfile = null;
    if (row.role === 'VOLUNTEER') {
        const vp = db.prepare('SELECT * FROM volunteer_profiles WHERE user_id = ?').get(String(row.id));
        if (vp) {
            volunteerProfile = {
                verificationStatus: vp.verification_status,
                availability: vp.availability,
                serviceTypes: JSON.parse(String(vp.service_types_json ?? '[]')),
            };
        }
    }
    res.json({
        user: formatUserRow(row),
        volunteerProfile,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
    });
});
authRouter.post('/refresh', authLimiter, (req, res) => {
    const parsed = refreshSchema.safeParse(req.body);
    if (!parsed.success) {
        res.status(400).json({ error: 'Refresh token required.' });
        return;
    }
    const db = getDb();
    const tokenHash = hashToken(parsed.data.refreshToken);
    const existing = db
        .prepare('SELECT * FROM refresh_tokens WHERE token_hash = ?')
        .get(tokenHash);
    if (!existing || existing.revoked_at || new Date(String(existing.expires_at)).getTime() < Date.now()) {
        res.status(401).json({ error: 'Refresh token expired or revoked.' });
        return;
    }
    const user = db
        .prepare('SELECT id, email, role, status FROM users WHERE id = ?')
        .get(String(existing.user_id));
    if (!user || user.status === 'SUSPENDED') {
        res.status(403).json({ error: 'Account unavailable.' });
        return;
    }
    // Rotate refresh token
    const newPair = issueTokenPair({ id: user.id, email: user.email, role: user.role });
    db.prepare('UPDATE refresh_tokens SET revoked_at = ?, replaced_by_id = ? WHERE id = ?').run(new Date().toISOString(), newPair.refreshId, String(existing.id));
    res.json({
        accessToken: newPair.accessToken,
        refreshToken: newPair.refreshToken,
    });
});
authRouter.post('/logout', (req, res) => {
    const refreshToken = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : null;
    if (refreshToken) {
        const db = getDb();
        db.prepare('UPDATE refresh_tokens SET revoked_at = ? WHERE token_hash = ?').run(new Date().toISOString(), hashToken(refreshToken));
    }
    res.json({ ok: true });
});
authRouter.get('/me', requireAuth, (req, res) => {
    const db = getDb();
    const row = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    let volunteerProfile = null;
    if (row.role === 'VOLUNTEER') {
        const vp = db.prepare('SELECT * FROM volunteer_profiles WHERE user_id = ?').get(req.user.id);
        if (vp) {
            volunteerProfile = {
                verificationStatus: vp.verification_status,
                availability: vp.availability,
                serviceTypes: JSON.parse(String(vp.service_types_json ?? '[]')),
                rejectionReason: vp.rejection_reason ?? null,
                rating: vp.rating,
                completedAssists: vp.completed_assists,
            };
        }
    }
    res.json({ user: formatUserRow(row), volunteerProfile });
});
//# sourceMappingURL=authRoutes.js.map