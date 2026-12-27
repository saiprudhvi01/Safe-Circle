import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { requireAuth } from '../middleware/auth.js';
import { logAudit } from '../services/auditService.js';
export const userRouter = Router();
userRouter.use(requireAuth);
userRouter.get('/push-vapid-key', (_req, res) => {
    res.json({ publicKey: config.notifications.vapid.publicKey || null });
});
const pushSubSchema = z.object({
    platform: z.enum(['FCM_ANDROID', 'FCM_IOS', 'FCM_WEB', 'WEB_PUSH']),
    token: z.string().min(8).max(4096),
    subscription: z.record(z.unknown()).optional(),
    deviceLabel: z.string().max(120).optional(),
});
userRouter.post('/push-subscribe', (req, res) => {
    const parsed = pushSubSchema.safeParse(req.body);
    if (!parsed.success) {
        res.status(400).json({ error: 'Invalid push subscription payload.', details: parsed.error.flatten() });
        return;
    }
    const db = getDb();
    const id = uuidv4();
    const now = new Date().toISOString();
    db.prepare(`
    INSERT INTO push_tokens (id, user_id, platform, token, subscription_json, device_label, is_active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
    ON CONFLICT(user_id, token) DO UPDATE SET
      platform = excluded.platform,
      subscription_json = excluded.subscription_json,
      device_label = excluded.device_label,
      is_active = 1,
      updated_at = excluded.updated_at
  `).run(id, req.user.id, parsed.data.platform, parsed.data.token, parsed.data.subscription ? JSON.stringify(parsed.data.subscription) : null, parsed.data.deviceLabel ?? '', now, now);
    res.status(201).json({ ok: true, platform: parsed.data.platform });
});
// Persistent In-App Notification Inbox & Unread Badge API
userRouter.get('/notifications', (req, res) => {
    const db = getDb();
    const isAdmin = req.user.role === 'ADMIN';
    const rows = isAdmin
        ? db
            .prepare(`
          SELECT * FROM alert_deliveries
          WHERE recipient_type = 'ADMIN' OR recipient_id = ?
          ORDER BY created_at DESC LIMIT 40
        `)
            .all(req.user.id)
        : db
            .prepare(`
          SELECT * FROM alert_deliveries
          WHERE recipient_id = ?
          ORDER BY created_at DESC LIMIT 40
        `)
            .all(req.user.id);
    const notifications = rows.map((r) => ({
        id: r.id,
        sosAlertId: r.sos_alert_id,
        recipientType: r.recipient_type,
        channel: r.channel,
        status: r.status,
        provider: r.provider,
        summary: r.payload_summary,
        readAt: r.read_at ?? null,
        createdAt: r.created_at,
    }));
    res.json({
        notifications,
        unreadCount: notifications.filter((n) => !n.readAt).length,
    });
});
userRouter.post('/notifications/read', (req, res) => {
    const db = getDb();
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : null;
    const now = new Date().toISOString();
    if (ids && ids.length > 0) {
        const stmt = db.prepare(`UPDATE alert_deliveries SET read_at = ? WHERE id = ? AND (recipient_id = ? OR ? = 'ADMIN')`);
        for (const id of ids)
            stmt.run(now, id, req.user.id, req.user.role);
    }
    else {
        db.prepare(`
      UPDATE alert_deliveries
      SET read_at = ?
      WHERE read_at IS NULL AND (recipient_id = ? OR (? = 'ADMIN' AND recipient_type = 'ADMIN'))
    `).run(now, req.user.id, req.user.role);
    }
    res.json({ ok: true });
});
const updateProfileSchema = z.object({
    fullName: z.string().min(2).max(120).optional(),
    phone: z.string().min(7).max(24).optional(),
    medicalNotes: z.string().max(1000).optional(),
    safetyNotes: z.string().max(1000).optional(),
    cancelPin: z.string().regex(/^\d{4,6}$/).optional(),
    permissions: z
        .object({
        location: z.boolean().optional(),
        microphone: z.boolean().optional(),
        motion: z.boolean().optional(),
        notifications: z.boolean().optional(),
    })
        .optional(),
});
userRouter.put('/profile', (req, res) => {
    const parsed = updateProfileSchema.safeParse(req.body);
    if (!parsed.success) {
        res.status(400).json({ error: 'Invalid profile update', details: parsed.error.flatten() });
        return;
    }
    const db = getDb();
    const current = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    const currentPerms = JSON.parse(String(current.permissions_json ?? '{}'));
    const nextPerms = parsed.data.permissions ? { ...currentPerms, ...parsed.data.permissions } : currentPerms;
    const nextPinHash = parsed.data.cancelPin ? bcrypt.hashSync(parsed.data.cancelPin, 10) : current.cancel_pin_hash;
    db.prepare(`
    UPDATE users
    SET full_name = ?, phone = ?, medical_notes = ?, safety_notes = ?,
        cancel_pin_hash = ?, permissions_json = ?, updated_at = ?
    WHERE id = ?
  `).run(parsed.data.fullName?.trim() ?? String(current.full_name), parsed.data.phone?.trim() ?? String(current.phone), parsed.data.medicalNotes ?? String(current.medical_notes ?? ''), parsed.data.safetyNotes ?? String(current.safety_notes ?? ''), nextPinHash ? String(nextPinHash) : null, JSON.stringify(nextPerms), new Date().toISOString(), req.user.id);
    logAudit({
        actorUserId: req.user.id,
        actorRole: req.user.role,
        action: 'PROFILE_UPDATED',
        entityType: 'user',
        entityId: req.user.id,
        ipAddress: req.ip,
    });
    const updated = db.prepare('SELECT * FROM users WHERE id = ?').get(req.user.id);
    res.json({
        user: {
            id: updated.id,
            email: updated.email,
            phone: updated.phone,
            fullName: updated.full_name,
            role: updated.role,
            status: updated.status,
            medicalNotes: updated.medical_notes ?? '',
            safetyNotes: updated.safety_notes ?? '',
            hasCancelPin: Boolean(updated.cancel_pin_hash),
            permissions: JSON.parse(String(updated.permissions_json ?? '{}')),
        },
    });
});
// Trusted Emergency Contacts CRUD
const contactSchema = z.object({
    name: z.string().min(2).max(120),
    relationship: z.string().min(2).max(60),
    phone: z.string().min(7).max(24),
    email: z.string().email().or(z.literal('')).optional(),
    priority: z.number().int().min(1).max(20).optional(),
    channel: z.enum(['PUSH', 'SMS', 'EMAIL', 'IN_APP', 'WHATSAPP']).default('SMS'),
    isActive: z.boolean().default(true),
});
function mapContact(c) {
    return {
        id: c.id,
        name: c.name,
        relationship: c.relationship,
        phone: c.phone,
        email: c.email ?? '',
        priority: c.priority,
        channel: c.channel,
        isActive: Boolean(c.is_active),
        accessToken: c.access_token,
        createdAt: c.created_at,
    };
}
userRouter.get('/contacts', (req, res) => {
    const db = getDb();
    const rows = db
        .prepare('SELECT * FROM emergency_contacts WHERE owner_user_id = ? ORDER BY priority ASC, created_at ASC')
        .all(req.user.id);
    res.json({ contacts: rows.map(mapContact) });
});
userRouter.post('/contacts', (req, res) => {
    const parsed = contactSchema.safeParse(req.body);
    if (!parsed.success) {
        res.status(400).json({ error: 'Invalid contact details', details: parsed.error.flatten() });
        return;
    }
    const db = getDb();
    const countRow = db
        .prepare('SELECT COALESCE(MAX(priority), 0) AS max_p FROM emergency_contacts WHERE owner_user_id = ?')
        .get(req.user.id);
    const id = uuidv4();
    const now = new Date().toISOString();
    const accessToken = `cnt-${uuidv4().replace(/-/g, '').slice(0, 16)}`;
    db.prepare(`
    INSERT INTO emergency_contacts (
      id, owner_user_id, name, relationship, phone, email, priority, channel, is_active, access_token, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, req.user.id, parsed.data.name.trim(), parsed.data.relationship.trim(), parsed.data.phone.trim(), parsed.data.email ?? '', parsed.data.priority ?? countRow.max_p + 1, parsed.data.channel, parsed.data.isActive ? 1 : 0, accessToken, now, now);
    const row = db.prepare('SELECT * FROM emergency_contacts WHERE id = ?').get(id);
    res.status(201).json({ contact: mapContact(row) });
});
userRouter.put('/contacts/:id', (req, res) => {
    const parsed = contactSchema.partial().safeParse(req.body);
    if (!parsed.success) {
        res.status(400).json({ error: 'Invalid contact update', details: parsed.error.flatten() });
        return;
    }
    const db = getDb();
    const existing = db
        .prepare('SELECT * FROM emergency_contacts WHERE id = ? AND owner_user_id = ?')
        .get(req.params.id, req.user.id);
    if (!existing) {
        res.status(404).json({ error: 'Contact not found.' });
        return;
    }
    db.prepare(`
    UPDATE emergency_contacts
    SET name = ?, relationship = ?, phone = ?, email = ?, priority = ?, channel = ?, is_active = ?, updated_at = ?
    WHERE id = ? AND owner_user_id = ?
  `).run(parsed.data.name?.trim() ?? String(existing.name), parsed.data.relationship?.trim() ?? String(existing.relationship), parsed.data.phone?.trim() ?? String(existing.phone), parsed.data.email ?? String(existing.email ?? ''), parsed.data.priority ?? Number(existing.priority), parsed.data.channel ?? String(existing.channel), parsed.data.isActive !== undefined ? (parsed.data.isActive ? 1 : 0) : Number(existing.is_active), new Date().toISOString(), req.params.id, req.user.id);
    const updated = db.prepare('SELECT * FROM emergency_contacts WHERE id = ?').get(req.params.id);
    res.json({ contact: mapContact(updated) });
});
userRouter.post('/contacts/reorder', (req, res) => {
    const parsed = z.object({ orderedIds: z.array(z.string().min(1)).min(1) }).safeParse(req.body);
    if (!parsed.success) {
        res.status(400).json({ error: 'orderedIds array required' });
        return;
    }
    const db = getDb();
    const stmt = db.prepare('UPDATE emergency_contacts SET priority = ?, updated_at = ? WHERE id = ? AND owner_user_id = ?');
    const now = new Date().toISOString();
    parsed.data.orderedIds.forEach((contactId, idx) => {
        stmt.run(idx + 1, now, contactId, req.user.id);
    });
    const rows = db
        .prepare('SELECT * FROM emergency_contacts WHERE owner_user_id = ? ORDER BY priority ASC')
        .all(req.user.id);
    res.json({ contacts: rows.map(mapContact) });
});
userRouter.delete('/contacts/:id', (req, res) => {
    const db = getDb();
    const info = db
        .prepare('DELETE FROM emergency_contacts WHERE id = ? AND owner_user_id = ?')
        .run(req.params.id, req.user.id);
    if (info.changes === 0) {
        res.status(404).json({ error: 'Contact not found.' });
        return;
    }
    res.json({ ok: true });
});
userRouter.get('/history', (req, res) => {
    const db = getDb();
    const statusFilter = typeof req.query.status === 'string' && req.query.status !== 'ALL' ? req.query.status : null;
    let query = `
    SELECT s.*, i.id AS incident_id, i.status AS incident_status, i.severity, i.summary, i.resolution_summary,
           v.full_name AS volunteer_name
    FROM sos_alerts s
    LEFT JOIN incidents i ON i.sos_alert_id = s.id
    LEFT JOIN users v ON v.id = s.assigned_volunteer_id
    WHERE s.user_id = ?
  `;
    const params = [req.user.id];
    if (statusFilter) {
        query += ' AND s.status = ?';
        params.push(statusFilter);
    }
    query += ' ORDER BY s.triggered_at DESC LIMIT 100';
    const rows = db.prepare(query).all(...params);
    res.json({
        history: rows.map((r) => ({
            id: r.id,
            incidentId: r.incident_id,
            triggerType: r.trigger_type,
            status: r.status,
            incidentStatus: r.incident_status,
            severity: r.severity,
            summary: r.summary,
            addressLabel: r.address_label,
            latitude: r.latitude,
            longitude: r.longitude,
            shareToken: r.share_token,
            volunteerName: r.volunteer_name ?? null,
            resolutionReason: r.resolution_reason ?? r.resolution_summary ?? null,
            isAutoTriggered: Boolean(r.is_auto_triggered),
            triggeredAt: r.triggered_at,
            resolvedAt: r.resolved_at,
            cancelledAt: r.cancelled_at,
        })),
    });
});
//# sourceMappingURL=userRoutes.js.map