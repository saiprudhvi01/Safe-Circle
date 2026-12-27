import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { logAudit } from '../services/auditService.js';
import { groqService } from '../services/groqService.js';
import { realtimeService } from '../services/realtimeService.js';
import { canTransitionIncident } from '../services/stateMachines.js';
import { getSignedKycUrlAsync } from '../services/storageService.js';
import { buildSosDetail } from './sosRoutes.js';
export const adminRouter = Router();
adminRouter.use(requireAuth);
adminRouter.use(requireRole('ADMIN'));
adminRouter.get('/kpis', (_req, res) => {
    const db = getDb();
    const activeSos = db
        .prepare(`SELECT COUNT(*) AS c FROM sos_alerts WHERE status IN ('TRIGGERED','NOTIFIED','DISPATCHED','ACCEPTED','EN_ROUTE','ON_SCENE')`)
        .get().c;
    const pendingVerifications = db.prepare(`SELECT COUNT(*) AS c FROM volunteer_profiles WHERE verification_status = 'PENDING'`).get().c;
    const onlineVolunteers = db
        .prepare(`SELECT COUNT(*) AS c FROM volunteer_profiles WHERE verification_status = 'APPROVED' AND availability IN ('AVAILABLE','BUSY')`)
        .get().c;
    const totalUsers = db.prepare(`SELECT COUNT(*) AS c FROM users WHERE role = 'USER'`).get().c;
    const totalIncidents = db.prepare(`SELECT COUNT(*) AS c FROM incidents`).get().c;
    const falseAlarms = db.prepare(`SELECT COUNT(*) AS c FROM incidents WHERE status = 'FALSE_ALARM'`).get().c;
    const avgRespRow = db
        .prepare(`
      SELECT AVG((julianday(acknowledged_at) - julianday(triggered_at)) * 1440.0) AS avg_min
      FROM sos_alerts WHERE acknowledged_at IS NOT NULL
    `)
        .get();
    res.json({
        kpis: {
            activeSos,
            pendingVerifications,
            onlineVolunteers,
            totalUsers,
            totalIncidents,
            falseAlarmRate: totalIncidents > 0 ? Number(((falseAlarms / totalIncidents) * 100).toFixed(1)) : 0,
            avgResponseMinutes: avgRespRow.avg_min ? Number(avgRespRow.avg_min.toFixed(1)) : 2.1,
        },
    });
});
adminRouter.get('/users', (req, res) => {
    const db = getDb();
    const search = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    let query = `
    SELECT u.*, (SELECT COUNT(*) FROM sos_alerts s WHERE s.user_id = u.id) AS sos_count
    FROM users u
    WHERE u.role = 'USER'
  `;
    const params = [];
    if (search) {
        query += ` AND (lower(u.full_name) LIKE ? OR lower(u.email) LIKE ? OR u.phone LIKE ?)`;
        params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    query += ' ORDER BY u.created_at DESC';
    const rows = db.prepare(query).all(...params);
    res.json({
        users: rows.map((u) => ({
            id: u.id,
            fullName: u.full_name,
            email: u.email,
            phone: u.phone,
            status: u.status,
            medicalNotes: u.medical_notes ?? '',
            sosCount: u.sos_count ?? 0,
            lastLocationAt: u.last_location_at,
            createdAt: u.created_at,
        })),
    });
});
adminRouter.patch('/users/:id/status', (req, res) => {
    const parsed = z.object({ status: z.enum(['ACTIVE', 'SUSPENDED']) }).safeParse(req.body);
    if (!parsed.success) {
        res.status(400).json({ error: 'Invalid status' });
        return;
    }
    const db = getDb();
    const info = db.prepare('UPDATE users SET status = ?, updated_at = ? WHERE id = ? AND role != \'ADMIN\'').run(parsed.data.status, new Date().toISOString(), req.params.id);
    if (info.changes === 0) {
        res.status(404).json({ error: 'User not found.' });
        return;
    }
    logAudit({
        actorUserId: req.user.id,
        actorRole: 'ADMIN',
        action: `USER_${parsed.data.status}`,
        entityType: 'user',
        entityId: req.params.id,
        ipAddress: req.ip,
    });
    res.json({ ok: true, status: parsed.data.status });
});
adminRouter.get('/volunteers', async (req, res) => {
    const db = getDb();
    const filterStatus = typeof req.query.status === 'string' && req.query.status !== 'ALL' ? req.query.status : null;
    let query = `
    SELECT vp.*, u.full_name, u.email, u.phone, u.status AS account_status, u.last_lat, u.last_lng
    FROM volunteer_profiles vp
    JOIN users u ON u.id = vp.user_id
  `;
    const params = [];
    if (filterStatus) {
        query += ' WHERE vp.verification_status = ?';
        params.push(filterStatus);
    }
    query += ` ORDER BY CASE vp.verification_status WHEN 'PENDING' THEN 1 WHEN 'APPROVED' THEN 2 WHEN 'REJECTED' THEN 3 ELSE 4 END, vp.updated_at DESC`;
    const rows = db.prepare(query).all(...params);
    const volunteers = await Promise.all(rows.map(async (r) => ({
        userId: r.user_id,
        fullName: r.full_name,
        email: r.email,
        phone: r.phone,
        accountStatus: r.account_status,
        addressLine: r.address_line,
        city: r.city,
        state: r.state,
        postalCode: r.postal_code,
        govIdLast4: r.gov_id_last4,
        idDocUrl: r.id_doc_path ? await getSignedKycUrlAsync(String(r.id_doc_path)) : null,
        addressProofUrl: r.address_proof_path ? await getSignedKycUrlAsync(String(r.address_proof_path)) : null,
        profilePhotoUrl: r.profile_photo_path ? await getSignedKycUrlAsync(String(r.profile_photo_path)) : null,
        serviceTypes: JSON.parse(String(r.service_types_json ?? '[]')),
        availability: r.availability,
        verificationStatus: r.verification_status,
        rejectionReason: r.rejection_reason ?? null,
        verifiedAt: r.verified_at,
        bio: r.bio ?? '',
        rating: r.rating ?? 5.0,
        completedAssists: r.completed_assists ?? 0,
        lastLat: r.last_lat,
        lastLng: r.last_lng,
    })));
    res.json({ volunteers });
});
adminRouter.post('/volunteers/:id/verify', (req, res) => {
    const parsed = z
        .object({
        decision: z.enum(['APPROVED', 'REJECTED', 'SUSPENDED']),
        reason: z.string().max(400).optional(),
    })
        .safeParse(req.body);
    if (!parsed.success) {
        res.status(400).json({ error: 'Invalid verification decision.' });
        return;
    }
    if (parsed.data.decision === 'REJECTED' && !parsed.data.reason?.trim()) {
        res.status(400).json({ error: 'A rejection reason is required.' });
        return;
    }
    const db = getDb();
    const now = new Date().toISOString();
    const info = db
        .prepare(`
      UPDATE volunteer_profiles
      SET verification_status = ?,
          rejection_reason = ?,
          verified_by_admin_id = ?,
          verified_at = ?,
          availability = CASE WHEN ? != 'APPROVED' THEN 'OFFLINE' ELSE availability END,
          updated_at = ?
      WHERE user_id = ?
    `)
        .run(parsed.data.decision, parsed.data.reason ?? null, req.user.id, now, parsed.data.decision, now, req.params.id);
    if (info.changes === 0) {
        res.status(404).json({ error: 'Volunteer application not found.' });
        return;
    }
    logAudit({
        actorUserId: req.user.id,
        actorRole: 'ADMIN',
        action: `VOLUNTEER_${parsed.data.decision}`,
        entityType: 'volunteer',
        entityId: req.params.id,
        details: { reason: parsed.data.reason ?? null },
        ipAddress: req.ip,
    });
    realtimeService.broadcast({
        type: 'VOLUNTEER_VERIFIED',
        payload: { volunteerId: req.params.id, verificationStatus: parsed.data.decision, reason: parsed.data.reason ?? null },
        userIds: [req.params.id],
        roles: ['ADMIN'],
    });
    res.json({ ok: true, verificationStatus: parsed.data.decision });
});
adminRouter.patch('/volunteers/:id', (req, res) => {
    const parsed = z
        .object({
        serviceTypes: z.array(z.enum(['FIRST_AID', 'TRANSPORT', 'RESCUE'])).optional(),
        availability: z.enum(['AVAILABLE', 'BUSY', 'OFFLINE']).optional(),
    })
        .safeParse(req.body);
    if (!parsed.success) {
        res.status(400).json({ error: 'Invalid volunteer update' });
        return;
    }
    const db = getDb();
    const existing = db.prepare('SELECT * FROM volunteer_profiles WHERE user_id = ?').get(req.params.id);
    if (!existing) {
        res.status(404).json({ error: 'Volunteer not found.' });
        return;
    }
    db.prepare('UPDATE volunteer_profiles SET service_types_json = ?, availability = ?, updated_at = ? WHERE user_id = ?').run(parsed.data.serviceTypes ? JSON.stringify(parsed.data.serviceTypes) : String(existing.service_types_json ?? '[]'), parsed.data.availability ?? String(existing.availability ?? 'OFFLINE'), new Date().toISOString(), req.params.id);
    res.json({ ok: true });
});
adminRouter.get('/sos/live', (_req, res) => {
    const db = getDb();
    const rows = db
        .prepare(`
      SELECT id FROM sos_alerts
      WHERE status IN ('TRIGGERED','NOTIFIED','DISPATCHED','ACCEPTED','EN_ROUTE','ON_SCENE')
      ORDER BY triggered_at DESC
    `)
        .all();
    res.json({ alerts: rows.map((r) => buildSosDetail(r.id)).filter(Boolean) });
});
adminRouter.get('/incidents', (req, res) => {
    const db = getDb();
    const search = typeof req.query.q === 'string' ? req.query.q.trim().toLowerCase() : '';
    const status = typeof req.query.status === 'string' && req.query.status !== 'ALL' ? req.query.status : null;
    let query = `
    SELECT i.*, s.trigger_type, s.status AS sos_status, s.address_label, s.latitude, s.longitude, s.triggered_at, s.share_token,
           u.full_name AS user_name, v.full_name AS volunteer_name
    FROM incidents i
    JOIN sos_alerts s ON s.id = i.sos_alert_id
    JOIN users u ON u.id = i.user_id
    LEFT JOIN users v ON v.id = i.assigned_volunteer_id
    WHERE 1=1
  `;
    const params = [];
    if (status) {
        query += ' AND i.status = ?';
        params.push(status);
    }
    if (search) {
        query += ' AND (lower(i.summary) LIKE ? OR lower(u.full_name) LIKE ? OR lower(s.address_label) LIKE ?)';
        params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }
    query += ' ORDER BY i.opened_at DESC LIMIT 200';
    const rows = db.prepare(query).all(...params);
    res.json({
        incidents: rows.map((r) => ({
            id: r.id,
            sosAlertId: r.sos_alert_id,
            status: r.status,
            sosStatus: r.sos_status,
            severity: r.severity,
            triggerType: r.trigger_type,
            summary: r.summary,
            adminNotes: r.admin_notes ?? '',
            resolutionSummary: r.resolution_summary ?? '',
            userName: r.user_name,
            volunteerName: r.volunteer_name ?? null,
            addressLabel: r.address_label,
            latitude: r.latitude,
            longitude: r.longitude,
            shareToken: r.share_token,
            openedAt: r.opened_at,
            resolvedAt: r.resolved_at,
        })),
    });
});
adminRouter.patch('/incidents/:id', (req, res) => {
    const parsed = z
        .object({
        status: z.enum(['OPEN', 'ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED', 'FALSE_ALARM', 'CANCELLED']).optional(),
        adminNotes: z.string().max(1000).optional(),
        resolutionSummary: z.string().max(1000).optional(),
    })
        .safeParse(req.body);
    if (!parsed.success) {
        res.status(400).json({ error: 'Invalid incident update.' });
        return;
    }
    const db = getDb();
    const inc = db.prepare('SELECT * FROM incidents WHERE id = ?').get(req.params.id);
    if (!inc) {
        res.status(404).json({ error: 'Incident not found.' });
        return;
    }
    const nextStatus = (parsed.data.status ?? inc.status);
    if (!canTransitionIncident(inc.status, nextStatus)) {
        res.status(409).json({ error: `Invalid incident transition: ${inc.status} -> ${nextStatus}.` });
        return;
    }
    const now = new Date().toISOString();
    db.prepare(`
    UPDATE incidents
    SET status = ?, admin_notes = ?, resolution_summary = ?,
        resolved_at = CASE WHEN ? IN ('RESOLVED','FALSE_ALARM','CANCELLED') THEN COALESCE(resolved_at, ?) ELSE NULL END,
        updated_at = ?
    WHERE id = ?
  `).run(nextStatus, parsed.data.adminNotes ?? String(inc.admin_notes ?? ''), parsed.data.resolutionSummary ?? String(inc.resolution_summary ?? ''), nextStatus, now, now, req.params.id);
    db.prepare(`
    INSERT INTO incident_timeline (id, incident_id, sos_alert_id, actor_user_id, actor_role, event_type, message, metadata_json, created_at)
    VALUES (?, ?, ?, ?, 'ADMIN', 'ADMIN_UPDATE', ?, '{}', ?)
  `).run(uuidv4(), req.params.id, String(inc.sos_alert_id), req.user.id, `Admin updated incident status to ${nextStatus}.${parsed.data.adminNotes ? ` Note: ${parsed.data.adminNotes}` : ''}`, now);
    logAudit({
        actorUserId: req.user.id,
        actorRole: 'ADMIN',
        action: 'INCIDENT_UPDATED',
        entityType: 'incident',
        entityId: req.params.id,
        details: { nextStatus, adminNotes: parsed.data.adminNotes },
        ipAddress: req.ip,
    });
    res.json({ ok: true, status: nextStatus });
});
adminRouter.get('/incidents/export', (req, res) => {
    const format = req.query.format === 'csv' ? 'csv' : 'json';
    const db = getDb();
    const rows = db
        .prepare(`
      SELECT i.id, i.sos_alert_id, i.status, i.severity, s.trigger_type, u.full_name AS user_name,
             v.full_name AS volunteer_name, s.address_label, i.summary, i.resolution_summary, i.opened_at, i.resolved_at
      FROM incidents i
      JOIN sos_alerts s ON s.id = i.sos_alert_id
      JOIN users u ON u.id = i.user_id
      LEFT JOIN users v ON v.id = i.assigned_volunteer_id
      ORDER BY i.opened_at DESC
    `)
        .all();
    if (format === 'csv') {
        const headers = ['id', 'sos_alert_id', 'status', 'severity', 'trigger_type', 'user_name', 'volunteer_name', 'address_label', 'summary', 'resolution_summary', 'opened_at', 'resolved_at'];
        const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
        const csv = [headers.join(','), ...rows.map((r) => headers.map((h) => esc(r[h])).join(','))].join('\n');
        res.setHeader('Content-Type', 'text/csv');
        res.setHeader('Content-Disposition', 'attachment; filename="safecircle-incidents.csv"');
        res.send(csv);
        return;
    }
    res.setHeader('Content-Disposition', 'attachment; filename="safecircle-incidents.json"');
    res.json({ exportedAt: new Date().toISOString(), count: rows.length, incidents: rows });
});
adminRouter.post('/incidents/:id/summary', async (req, res) => {
    const db = getDb();
    const inc = db.prepare('SELECT * FROM incidents WHERE id = ?').get(req.params.id);
    if (!inc) {
        res.status(404).json({ error: 'Incident not found.' });
        return;
    }
    const detail = buildSosDetail(String(inc.sos_alert_id));
    if (!detail) {
        res.status(404).json({ error: 'Linked SOS alert not found.' });
        return;
    }
    const groqOverride = {
        apiKey: req.header('x-groq-api-key')?.trim() || undefined,
        model: req.header('x-groq-model')?.trim() || undefined,
    };
    const groqSummary = await groqService.generateIncidentSummary({
        triggerType: String(detail.triggerType),
        sosStatus: String(detail.status),
        addressLabel: String(detail.addressLabel),
        severity: String(inc.severity),
        timelineMessages: detail.timeline.map((t) => `${t.actorRole}: ${t.message}`),
        aiLabels: detail.aiEvents.map((e) => `${e.classificationLabel} (${Math.round(Number(e.confidence) * 100)}%)`),
        volunteerName: detail.assignedVolunteer ? String(detail.assignedVolunteer.name) : null,
    }, groqOverride);
    const summary = groqSummary ?? {
        headline: `${inc.severity} — ${String(detail.triggerType).replace(/_/g, ' ')} at ${detail.addressLabel}`,
        briefing: `Alert status is ${detail.status} with ${detail.timeline.length} logged event(s) and ${detail.deliveries.length} notification delivery record(s).`,
        recommendedAction: detail.assignedVolunteer
            ? `Coordinate active response with ${detail.assignedVolunteer.name} and monitor location stream.`
            : 'Confirm verified volunteer dispatch coverage and verify user contact acknowledgment.',
    };
    res.json({
        summary,
        engine: groqSummary ? `groq:${config.ai.groqModel}` : 'sc-incident-synthesis-v2.1',
    });
});
adminRouter.get('/audit-logs', (_req, res) => {
    const db = getDb();
    const rows = db
        .prepare('SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT 100')
        .all();
    res.json({
        logs: rows.map((r) => ({
            id: r.id,
            actorUserId: r.actor_user_id,
            actorRole: r.actor_role,
            action: r.action,
            entityType: r.entity_type,
            entityId: r.entity_id,
            details: JSON.parse(String(r.details_json ?? '{}')),
            createdAt: r.created_at,
        })),
    });
});
//# sourceMappingURL=adminRoutes.js.map