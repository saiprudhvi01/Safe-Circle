import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { getDb, runInTransaction } from '../db/index.js';
import { requireAuth, sosLimiter } from '../middleware/auth.js';
import { logAudit } from '../services/auditService.js';
import { sendAlertNotification } from '../services/notificationService.js';
import { realtimeService } from '../services/realtimeService.js';
import { canTransitionSos, isSosActive, mapSosToIncidentStatus } from '../services/stateMachines.js';
import { estimateEtaMinutes, haversineKm } from '../utils/geo.js';
export const sosRouter = Router();
const triggerSosSchema = z.object({
    clientIdempotencyKey: z.string().min(4).max(120).optional(),
    triggerType: z
        .enum(['ONE_TAP', 'VOICE_COMMAND', 'AI_SCREAM', 'AI_DISTRESS', 'AI_HELP_REQUEST', 'FALL_DETECTED', 'AUTO_ESCALATED'])
        .default('ONE_TAP'),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    accuracy: z.number().min(0).max(5000).optional(),
    addressLabel: z.string().max(240).optional(),
    note: z.string().max(600).optional(),
    voiceTranscript: z.string().max(2000).optional(),
    isAutoTriggered: z.boolean().optional(),
    detectionEventId: z.string().optional(),
});
const pingSchema = z.object({
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    accuracy: z.number().min(0).max(5000).optional(),
    heading: z.number().nullable().optional(),
    speed: z.number().nullable().optional(),
    source: z.enum(['GPS', 'MANUAL', 'SIMULATED', 'OFFLINE_SYNC']).default('GPS'),
    recordedAt: z.string().optional(),
});
export function buildSosDetail(sosId) {
    const db = getDb();
    const sos = db
        .prepare(`
      SELECT s.*, u.full_name AS user_name, u.phone AS user_phone, u.email AS user_email,
             u.medical_notes, u.safety_notes,
             v.full_name AS volunteer_name, v.phone AS volunteer_phone,
             v.last_lat AS volunteer_lat, v.last_lng AS volunteer_lng, v.last_location_at AS volunteer_location_at,
             vp.service_types_json AS volunteer_services, vp.rating AS volunteer_rating
      FROM sos_alerts s
      JOIN users u ON u.id = s.user_id
      LEFT JOIN users v ON v.id = s.assigned_volunteer_id
      LEFT JOIN volunteer_profiles vp ON vp.user_id = s.assigned_volunteer_id
      WHERE s.id = ?
    `)
        .get(sosId);
    if (!sos)
        return null;
    const incident = db.prepare('SELECT * FROM incidents WHERE sos_alert_id = ?').get(sosId);
    const pings = db
        .prepare('SELECT id, latitude, longitude, accuracy, heading, speed, source, recorded_at FROM location_pings WHERE sos_alert_id = ? ORDER BY recorded_at ASC LIMIT 200')
        .all(sosId);
    const dispatches = db
        .prepare(`
      SELECT d.*, u.full_name AS volunteer_name, u.phone AS volunteer_phone,
             u.last_lat AS volunteer_lat, u.last_lng AS volunteer_lng,
             vp.service_types_json, vp.rating, vp.completed_assists
      FROM volunteer_dispatches d
      JOIN users u ON u.id = d.volunteer_user_id
      LEFT JOIN volunteer_profiles vp ON vp.user_id = d.volunteer_user_id
      WHERE d.sos_alert_id = ?
      ORDER BY d.distance_km ASC
    `)
        .all(sosId);
    const deliveries = db
        .prepare('SELECT * FROM alert_deliveries WHERE sos_alert_id = ? ORDER BY created_at DESC')
        .all(sosId);
    const aiEvents = db
        .prepare('SELECT * FROM ai_detection_events WHERE sos_alert_id = ? ORDER BY created_at DESC')
        .all(sosId);
    const timeline = db
        .prepare('SELECT * FROM incident_timeline WHERE sos_alert_id = ? ORDER BY created_at ASC')
        .all(sosId);
    return {
        id: sos.id,
        userId: sos.user_id,
        userName: sos.user_name,
        userPhone: sos.user_phone,
        userEmail: sos.user_email,
        medicalNotes: sos.medical_notes ?? '',
        safetyNotes: sos.safety_notes ?? '',
        triggerType: sos.trigger_type,
        status: sos.status,
        shareToken: sos.share_token,
        latitude: sos.latitude,
        longitude: sos.longitude,
        accuracy: sos.accuracy,
        addressLabel: sos.address_label ?? '',
        note: sos.note ?? '',
        voiceTranscript: sos.voice_transcript ?? '',
        isAutoTriggered: Boolean(sos.is_auto_triggered),
        assignedVolunteer: sos.assigned_volunteer_id
            ? {
                id: sos.assigned_volunteer_id,
                name: sos.volunteer_name,
                phone: sos.volunteer_phone,
                lat: sos.volunteer_lat ?? null,
                lng: sos.volunteer_lng ?? null,
                lastLocationAt: sos.volunteer_location_at ?? null,
                serviceTypes: JSON.parse(String(sos.volunteer_services ?? '[]')),
                rating: sos.volunteer_rating ?? 5,
            }
            : null,
        triggeredAt: sos.triggered_at,
        acknowledgedAt: sos.acknowledged_at,
        resolvedAt: sos.resolved_at,
        cancelledAt: sos.cancelled_at,
        resolutionReason: sos.resolution_reason,
        incident: incident
            ? {
                id: incident.id,
                status: incident.status,
                severity: incident.severity,
                summary: incident.summary,
                adminNotes: incident.admin_notes ?? '',
                resolutionSummary: incident.resolution_summary ?? '',
                openedAt: incident.opened_at,
                resolvedAt: incident.resolved_at,
            }
            : null,
        locationPings: pings.map((p) => ({
            id: p.id,
            lat: p.latitude,
            lng: p.longitude,
            accuracy: p.accuracy,
            heading: p.heading,
            speed: p.speed,
            source: p.source,
            recordedAt: p.recorded_at,
        })),
        dispatches: dispatches.map((d) => ({
            id: d.id,
            volunteerId: d.volunteer_user_id,
            volunteerName: d.volunteer_name,
            volunteerPhone: d.volunteer_phone,
            volunteerLat: d.volunteer_lat,
            volunteerLng: d.volunteer_lng,
            serviceTypes: JSON.parse(String(d.service_types_json ?? '[]')),
            status: d.status,
            distanceKm: d.distance_km,
            etaMinutes: d.eta_minutes,
            declineReason: d.decline_reason,
            notes: d.notes ?? '',
            notifiedAt: d.notified_at,
            respondedAt: d.responded_at,
            enRouteAt: d.en_route_at,
            arrivedAt: d.arrived_at,
            completedAt: d.completed_at,
        })),
        deliveries: deliveries.map((del) => ({
            id: del.id,
            recipientType: del.recipient_type,
            recipientLabel: del.recipient_label,
            channel: del.channel,
            status: del.status,
            summary: del.payload_summary,
            sentAt: del.sent_at,
            deliveredAt: del.delivered_at,
        })),
        aiEvents: aiEvents.map((ev) => ({
            id: ev.id,
            eventType: ev.event_type,
            detectionStatus: ev.detection_status,
            classificationLabel: ev.classification_label,
            confidence: ev.confidence,
            modelVersion: ev.model_version,
            features: JSON.parse(String(ev.raw_features_json ?? '{}')),
            isFalseAlarm: Boolean(ev.is_false_alarm),
            createdAt: ev.created_at,
        })),
        timeline: timeline.map((t) => ({
            id: t.id,
            actorRole: t.actor_role,
            eventType: t.event_type,
            message: t.message,
            metadata: JSON.parse(String(t.metadata_json ?? '{}')),
            createdAt: t.created_at,
        })),
    };
}
// Public token-scoped Emergency Contact Live-Track endpoint (NO login required for contact link!)
sosRouter.get('/track/:shareToken', (req, res) => {
    const db = getDb();
    const sosRow = db
        .prepare('SELECT id, user_id FROM sos_alerts WHERE share_token = ?')
        .get(req.params.shareToken);
    let targetSosId = sosRow?.id;
    // Also allow lookup by emergency contact's permanent accessToken -> shows latest active or recent SOS for that owner
    if (!targetSosId) {
        const contact = db
            .prepare('SELECT owner_user_id FROM emergency_contacts WHERE access_token = ?')
            .get(req.params.shareToken);
        if (contact) {
            const latest = db
                .prepare('SELECT id FROM sos_alerts WHERE user_id = ? ORDER BY triggered_at DESC LIMIT 1')
                .get(contact.owner_user_id);
            targetSosId = latest?.id;
        }
    }
    if (!targetSosId) {
        res.status(404).json({ error: 'Live tracking link not found or no emergency records available.' });
        return;
    }
    const detail = buildSosDetail(targetSosId);
    if (!detail) {
        res.status(404).json({ error: 'SOS alert not found.' });
        return;
    }
    // Mask sensitive internal IDs/emails slightly on public share link while giving contacts full safety telemetry
    res.json({
        tracking: {
            id: detail.id,
            userName: detail.userName,
            userPhone: detail.userPhone,
            medicalNotes: detail.medicalNotes,
            triggerType: detail.triggerType,
            status: detail.status,
            latitude: detail.latitude,
            longitude: detail.longitude,
            accuracy: detail.accuracy,
            addressLabel: detail.addressLabel,
            note: detail.note,
            voiceTranscript: detail.voiceTranscript,
            shareToken: detail.shareToken,
            triggeredAt: detail.triggeredAt,
            resolvedAt: detail.resolvedAt,
            cancelledAt: detail.cancelledAt,
            resolutionReason: detail.resolutionReason,
            assignedVolunteer: detail.assignedVolunteer
                ? {
                    name: detail.assignedVolunteer.name,
                    phone: detail.assignedVolunteer.phone,
                    lat: detail.assignedVolunteer.lat,
                    lng: detail.assignedVolunteer.lng,
                    lastLocationAt: detail.assignedVolunteer.lastLocationAt,
                    serviceTypes: detail.assignedVolunteer.serviceTypes,
                    rating: detail.assignedVolunteer.rating,
                }
                : null,
            locationPings: detail.locationPings,
            timeline: detail.timeline,
            deliveries: detail.deliveries,
            aiEvents: detail.aiEvents,
        },
    });
});
// Authenticated SOS endpoints
sosRouter.use(requireAuth);
sosRouter.post('/trigger', sosLimiter, (req, res) => {
    const parsed = triggerSosSchema.safeParse(req.body);
    if (!parsed.success) {
        res.status(400).json({ error: 'Invalid SOS trigger payload', details: parsed.error.flatten() });
        return;
    }
    const db = getDb();
    const data = parsed.data;
    // Idempotency check so network retries never create duplicate SOS alerts
    if (data.clientIdempotencyKey) {
        const existing = db
            .prepare('SELECT id FROM sos_alerts WHERE client_idempotency_key = ?')
            .get(data.clientIdempotencyKey);
        if (existing) {
            res.status(200).json({ sos: buildSosDetail(existing.id), deduplicated: true });
            return;
        }
    }
    const now = new Date().toISOString();
    const sosId = uuidv4();
    const incidentId = uuidv4();
    const shareToken = `sc-${uuidv4().replace(/-/g, '').slice(0, 14)}`;
    const severity = data.triggerType === 'AI_SCREAM' || data.triggerType === 'FALL_DETECTED' || data.triggerType === 'ONE_TAP'
        ? 'CRITICAL'
        : 'HIGH';
    runInTransaction(() => {
        db.prepare(`
      INSERT INTO sos_alerts (
        id, client_idempotency_key, user_id, trigger_type, status, share_token,
        latitude, longitude, accuracy, address_label, note, voice_transcript, is_auto_triggered,
        triggered_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, 'NOTIFIED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(sosId, data.clientIdempotencyKey ?? null, req.user.id, data.triggerType, shareToken, data.latitude, data.longitude, data.accuracy ?? 12, data.addressLabel ?? 'Current GPS Location', data.note ?? '', data.voiceTranscript ?? '', data.isAutoTriggered ? 1 : 0, now, now, now);
        db.prepare(`
      UPDATE users SET last_lat = ?, last_lng = ?, last_accuracy = ?, last_location_at = ?, updated_at = ?
      WHERE id = ?
    `).run(data.latitude, data.longitude, data.accuracy ?? 12, now, now, req.user.id);
        db.prepare(`
      INSERT INTO location_pings (id, sos_alert_id, user_id, latitude, longitude, accuracy, source, recorded_at, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'GPS', ?, ?)
    `).run(uuidv4(), sosId, req.user.id, data.latitude, data.longitude, data.accuracy ?? 12, now, now);
        db.prepare(`
      INSERT INTO incidents (id, sos_alert_id, user_id, status, severity, summary, opened_at, updated_at)
      VALUES (?, ?, ?, 'OPEN', ?, ?, ?, ?)
    `).run(incidentId, sosId, req.user.id, severity, `${data.triggerType.replace(/_/g, ' ')} alert — ${data.addressLabel ?? 'Live GPS Coordinates'}`, now, now);
        if (data.detectionEventId) {
            db.prepare('UPDATE ai_detection_events SET sos_alert_id = ?, detection_status = \'ESCALATED\' WHERE id = ? AND user_id = ?').run(sosId, data.detectionEventId, req.user.id);
        }
        db.prepare(`
      INSERT INTO incident_timeline (id, incident_id, sos_alert_id, actor_user_id, actor_role, event_type, message, metadata_json, created_at)
      VALUES (?, ?, ?, ?, ?, 'SOS_TRIGGERED', ?, ?, ?)
    `).run(uuidv4(), incidentId, sosId, req.user.id, req.user.role, `SOS triggered via ${data.triggerType.replace(/_/g, ' ')} (${data.isAutoTriggered ? 'auto-escalated' : 'manual'}).`, JSON.stringify({ lat: data.latitude, lng: data.longitude }), now);
    });
    // Notify active emergency contacts
    const contacts = db
        .prepare('SELECT * FROM emergency_contacts WHERE owner_user_id = ? AND is_active = 1 ORDER BY priority ASC')
        .all(req.user.id);
    const transcriptSnippet = data.voiceTranscript?.trim() ?? '';
    // Build Fall Sensor / Kinematics telemetry summary when SOS is linked to a fall event
    let fallTelemetry = '';
    if (data.detectionEventId) {
        const det = db
            .prepare('SELECT event_type, classification_label, confidence, raw_features_json FROM ai_detection_events WHERE id = ?')
            .get(data.detectionEventId);
        if (det && det.event_type === 'FALL') {
            const f = JSON.parse(det.raw_features_json || '{}');
            fallTelemetry = `${det.classification_label} (${Math.round(det.confidence * 100)}%) — peakG: ${f.peakG ?? '—'}g, minG: ${f.minG ?? '—'}g, stillness: ${f.postImpactImmobilitySec ?? '—'}s`;
        }
    }
    for (const contact of contacts) {
        const contactEmail = String(contact.email ?? '').trim();
        const deliveryChannel = contactEmail ? 'EMAIL' : contact.channel;
        sendAlertNotification({
            sosAlertId: sosId,
            recipientType: 'CONTACT',
            recipientId: String(contact.id),
            recipientLabel: contactEmail ? `${String(contact.name)} → ${contactEmail}` : String(contact.name),
            recipientPhone: String(contact.phone ?? ''),
            recipientEmail: contactEmail,
            channel: deliveryChannel,
            subject: `EMERGENCY SOS — ${req.user.fullName} needs help`,
            summary: `EMERGENCY: ${req.user.fullName} triggered SOS (${data.triggerType.replace(/_/g, ' ')}). Open the live tracking link immediately.`,
            voiceTranscript: transcriptSnippet || undefined,
            fallTelemetry: fallTelemetry || undefined,
            triggeredAt: now,
            shareToken,
            latitude: data.latitude,
            longitude: data.longitude,
            addressLabel: data.addressLabel ?? 'Live GPS Coordinates',
            statusLabel: 'NOTIFIED',
        });
    }
    // Rapido-style nearest-volunteer dispatch: sort verified AVAILABLE volunteers by shortest distance first
    const volunteers = db
        .prepare(`
      SELECT u.id, u.full_name, u.last_lat, u.last_lng
      FROM users u
      JOIN volunteer_profiles vp ON vp.user_id = u.id
      WHERE u.role = 'VOLUNTEER' AND u.status = 'ACTIVE'
        AND vp.verification_status = 'APPROVED' AND vp.availability = 'AVAILABLE'
        AND u.last_lat IS NOT NULL AND u.last_lng IS NOT NULL
    `)
        .all();
    const rankedVolunteers = volunteers
        .map((vol) => ({
        ...vol,
        dist: haversineKm(data.latitude, data.longitude, vol.last_lat, vol.last_lng),
    }))
        .filter((v) => v.dist <= 25)
        .sort((a, b) => a.dist - b.dist);
    let dispatchedCount = 0;
    for (const vol of rankedVolunteers) {
        const eta = estimateEtaMinutes(vol.dist, 'vehicle');
        db.prepare(`
      INSERT OR IGNORE INTO volunteer_dispatches (
        id, sos_alert_id, volunteer_user_id, status, distance_km, eta_minutes, notified_at, updated_at
      ) VALUES (?, ?, ?, 'NOTIFIED', ?, ?, ?, ?)
    `).run(uuidv4(), sosId, vol.id, Number(vol.dist.toFixed(2)), eta, now, now);
        sendAlertNotification({
            sosAlertId: sosId,
            recipientType: 'VOLUNTEER',
            recipientId: vol.id,
            recipientLabel: vol.full_name,
            channel: 'IN_APP',
            summary: `Nearest SOS (${vol.dist.toFixed(1)} km away, ~${eta} min ETA)${transcriptSnippet ? ` · Heard: "${transcriptSnippet.slice(0, 140)}"` : ''}. Tap Accept to respond.`,
            voiceTranscript: transcriptSnippet || undefined,
            triggeredAt: now,
            latitude: data.latitude,
            longitude: data.longitude,
            addressLabel: data.addressLabel ?? 'Live GPS Coordinates',
            statusLabel: 'NOTIFIED',
        });
        dispatchedCount++;
    }
    // Notify admins
    const admins = db.prepare('SELECT id, full_name FROM users WHERE role = \'ADMIN\' AND status = \'ACTIVE\'').all();
    for (const admin of admins) {
        sendAlertNotification({
            sosAlertId: sosId,
            recipientType: 'ADMIN',
            recipientId: admin.id,
            recipientLabel: admin.full_name,
            channel: 'IN_APP',
            summary: `Active SOS opened by ${req.user.fullName} — ${contacts.length} contact(s), ${dispatchedCount} volunteer(s) notified.`,
        });
    }
    db.prepare(`
    INSERT INTO incident_timeline (id, incident_id, sos_alert_id, actor_user_id, actor_role, event_type, message, metadata_json, created_at)
    VALUES (?, ?, ?, null, 'SYSTEM', 'ALERT_NOTIFIED', ?, ?, ?)
  `).run(uuidv4(), incidentId, sosId, `Notified ${contacts.length} trusted contact(s) and ${dispatchedCount} nearby verified volunteer(s).`, JSON.stringify({ contactsNotified: contacts.length, volunteersNotified: dispatchedCount }), new Date().toISOString());
    logAudit({
        actorUserId: req.user.id,
        actorRole: req.user.role,
        action: 'SOS_TRIGGERED',
        entityType: 'sos_alert',
        entityId: sosId,
        details: { triggerType: data.triggerType, contactsNotified: contacts.length, volunteersNotified: dispatchedCount },
        ipAddress: req.ip,
    });
    const detail = buildSosDetail(sosId);
    realtimeService.broadcast({
        type: 'SOS_CREATED',
        payload: detail,
        roles: ['ADMIN', 'VOLUNTEER'],
        userIds: [req.user.id],
        shareToken,
    });
    res.status(201).json({ sos: detail });
});
sosRouter.get('/active', (req, res) => {
    const db = getDb();
    const row = db
        .prepare(`
      SELECT id FROM sos_alerts
      WHERE user_id = ? AND status IN ('TRIGGERED','NOTIFIED','DISPATCHED','ACCEPTED','EN_ROUTE','ON_SCENE')
      ORDER BY triggered_at DESC LIMIT 1
    `)
        .get(req.user.id);
    res.json({ sos: row ? buildSosDetail(row.id) : null });
});
sosRouter.get('/:id', (req, res) => {
    const detail = buildSosDetail(req.params.id);
    if (!detail) {
        res.status(404).json({ error: 'SOS alert not found.' });
        return;
    }
    const isOwner = detail.userId === req.user.id;
    const isAdmin = req.user.role === 'ADMIN';
    const isDispatchedVolunteer = req.user.role === 'VOLUNTEER' && detail.dispatches.some((d) => d.volunteerId === req.user.id);
    if (!isOwner && !isAdmin && !isDispatchedVolunteer) {
        res.status(403).json({ error: 'Access denied to this SOS record.' });
        return;
    }
    res.json({ sos: detail });
});
sosRouter.post('/:id/ping', (req, res) => {
    const parsed = z.union([pingSchema, z.object({ pings: z.array(pingSchema).min(1).max(50) })]).safeParse(req.body);
    if (!parsed.success) {
        res.status(400).json({ error: 'Invalid location ping payload', details: parsed.error.flatten() });
        return;
    }
    const db = getDb();
    const sos = db.prepare('SELECT * FROM sos_alerts WHERE id = ?').get(req.params.id);
    if (!sos) {
        res.status(404).json({ error: 'SOS alert not found.' });
        return;
    }
    if (sos.user_id !== req.user.id && req.user.role !== 'ADMIN') {
        res.status(403).json({ error: 'Cannot update location for another user SOS.' });
        return;
    }
    const pings = 'pings' in parsed.data ? parsed.data.pings : [parsed.data];
    const now = new Date().toISOString();
    const insertStmt = db.prepare(`
    INSERT INTO location_pings (id, sos_alert_id, user_id, latitude, longitude, accuracy, heading, speed, source, recorded_at, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
    for (const p of pings) {
        insertStmt.run(uuidv4(), req.params.id, String(sos.user_id), p.latitude, p.longitude, p.accuracy ?? 12, p.heading ?? null, p.speed ?? null, p.source, p.recordedAt ?? now, now);
    }
    const latest = pings[pings.length - 1];
    db.prepare('UPDATE sos_alerts SET latitude = ?, longitude = ?, accuracy = ?, updated_at = ? WHERE id = ?').run(latest.latitude, latest.longitude, latest.accuracy ?? 12, now, req.params.id);
    db.prepare('UPDATE users SET last_lat = ?, last_lng = ?, last_accuracy = ?, last_location_at = ? WHERE id = ?').run(latest.latitude, latest.longitude, latest.accuracy ?? 12, now, String(sos.user_id));
    realtimeService.broadcast({
        type: 'SOS_LOCATION_UPDATED',
        payload: {
            sosAlertId: req.params.id,
            lat: latest.latitude,
            lng: latest.longitude,
            accuracy: latest.accuracy ?? 12,
            source: latest.source,
            recordedAt: latest.recordedAt ?? now,
        },
        roles: ['ADMIN', 'VOLUNTEER'],
        userIds: [String(sos.user_id)],
        shareToken: String(sos.share_token),
    });
    res.json({ ok: true, count: pings.length, latest });
});
function closeSos(sosId, actorId, actorRole, targetStatus, reason, isFalseAlarm) {
    const db = getDb();
    const sos = db.prepare('SELECT * FROM sos_alerts WHERE id = ?').get(sosId);
    if (!sos)
        return { error: 'SOS alert not found', status: 404 };
    const currentStatus = sos.status;
    if (!canTransitionSos(currentStatus, targetStatus)) {
        return { error: `Cannot transition SOS from ${currentStatus} to ${targetStatus}.`, status: 409 };
    }
    const now = new Date().toISOString();
    const incidentStatus = isFalseAlarm ? 'FALSE_ALARM' : mapSosToIncidentStatus(targetStatus);
    runInTransaction(() => {
        db.prepare(`
      UPDATE sos_alerts
      SET status = ?, resolved_at = ?, cancelled_at = ?, resolution_reason = ?, updated_at = ?
      WHERE id = ?
    `).run(targetStatus, targetStatus !== 'CANCELLED' ? now : null, targetStatus === 'CANCELLED' ? now : null, reason, now, sosId);
        const inc = db.prepare('SELECT id FROM incidents WHERE sos_alert_id = ?').get(sosId);
        if (inc) {
            db.prepare(`
        UPDATE incidents SET status = ?, resolution_summary = ?, resolved_at = ?, updated_at = ? WHERE id = ?
      `).run(incidentStatus, reason, now, now, inc.id);
            db.prepare(`
        INSERT INTO incident_timeline (id, incident_id, sos_alert_id, actor_user_id, actor_role, event_type, message, metadata_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(uuidv4(), inc.id, sosId, actorId, actorRole, targetStatus === 'SAFE_CONFIRMED' ? 'MARKED_SAFE' : targetStatus === 'CANCELLED' ? 'SOS_CANCELLED' : 'SOS_RESOLVED', `${targetStatus === 'SAFE_CONFIRMED' ? 'User marked themselves safe.' : targetStatus === 'CANCELLED' ? 'SOS cancelled.' : 'SOS resolved.'} ${reason}`.trim(), JSON.stringify({ isFalseAlarm }), now);
        }
        if (isFalseAlarm) {
            db.prepare('UPDATE ai_detection_events SET is_false_alarm = 1, detection_status = \'FALSE_ALARM\', user_feedback = ? WHERE sos_alert_id = ?').run(reason || 'Cancelled as false alarm', sosId);
        }
        // Release active volunteer dispatches so volunteers return to Available cleanly
        const assignedVols = db
            .prepare(`SELECT volunteer_user_id FROM volunteer_dispatches WHERE sos_alert_id = ? AND status IN ('NOTIFIED','ACCEPTED','EN_ROUTE','ON_SCENE')`)
            .all(sosId);
        db.prepare(`
      UPDATE volunteer_dispatches
      SET status = CASE WHEN status = 'ON_SCENE' OR status = 'ASSISTED' THEN 'COMPLETED' ELSE 'RELEASED' END,
          completed_at = COALESCE(completed_at, ?), updated_at = ?
      WHERE sos_alert_id = ? AND status IN ('NOTIFIED','ACCEPTED','EN_ROUTE','ON_SCENE','ASSISTED')
    `).run(now, now, sosId);
        for (const v of assignedVols) {
            db.prepare('UPDATE volunteer_profiles SET availability = \'AVAILABLE\', updated_at = ? WHERE user_id = ? AND availability = \'BUSY\'').run(now, v.volunteer_user_id);
        }
    });
    // Notify contacts about resolution/cancellation/safe confirmation (including email if configured)
    const contacts = db
        .prepare('SELECT id, name, phone, email, channel FROM emergency_contacts WHERE owner_user_id = ? AND is_active = 1')
        .all(String(sos.user_id));
    for (const c of contacts) {
        const contactEmail = String(c.email ?? '').trim();
        sendAlertNotification({
            sosAlertId: sosId,
            recipientType: 'CONTACT',
            recipientId: c.id,
            recipientLabel: contactEmail ? `${c.name} → ${contactEmail}` : c.name,
            recipientPhone: c.phone,
            recipientEmail: contactEmail,
            channel: contactEmail ? 'EMAIL' : c.channel,
            subject: targetStatus === 'SAFE_CONFIRMED'
                ? 'SafeCircle AI — Marked SAFE'
                : targetStatus === 'CANCELLED'
                    ? 'SafeCircle AI — SOS Cancelled'
                    : 'SafeCircle AI — Emergency Resolved',
            summary: targetStatus === 'SAFE_CONFIRMED'
                ? 'SAFE UPDATE: Your trusted contact marked themselves SAFE.'
                : targetStatus === 'CANCELLED'
                    ? `CANCELLED: SOS was cancelled. ${reason}`
                    : `RESOLVED: Emergency alert has been resolved. ${reason}`,
            shareToken: String(sos.share_token),
            latitude: Number(sos.latitude),
            longitude: Number(sos.longitude),
            addressLabel: String(sos.address_label ?? ''),
            statusLabel: targetStatus,
        });
    }
    logAudit({
        actorUserId: actorId,
        actorRole,
        action: `SOS_${targetStatus}`,
        entityType: 'sos_alert',
        entityId: sosId,
        details: { reason, isFalseAlarm },
    });
    const detail = buildSosDetail(sosId);
    realtimeService.broadcast({
        type: 'SOS_UPDATED',
        payload: detail,
        roles: ['ADMIN', 'VOLUNTEER'],
        userIds: [String(sos.user_id)],
        shareToken: String(sos.share_token),
    });
    return { detail, status: 200 };
}
sosRouter.post('/:id/cancel', (req, res) => {
    const parsed = z
        .object({
        pin: z.string().optional(),
        reason: z.string().max(400).default('Cancelled by user'),
        isFalseAlarm: z.boolean().default(false),
    })
        .safeParse(req.body ?? {});
    if (!parsed.success) {
        res.status(400).json({ error: 'Invalid cancellation request.' });
        return;
    }
    const db = getDb();
    const sos = db.prepare('SELECT user_id, status FROM sos_alerts WHERE id = ?').get(req.params.id);
    if (!sos) {
        res.status(404).json({ error: 'SOS alert not found.' });
        return;
    }
    if (sos.user_id !== req.user.id && req.user.role !== 'ADMIN') {
        res.status(403).json({ error: 'Only the alert owner or an admin can cancel this SOS.' });
        return;
    }
    if (!isSosActive(sos.status)) {
        res.status(409).json({ error: `SOS is already ${sos.status}.` });
        return;
    }
    // Optional PIN check when user has a cancel PIN configured AND supplied one
    if (req.user.role !== 'ADMIN' && parsed.data.pin) {
        const u = db.prepare('SELECT cancel_pin_hash FROM users WHERE id = ?').get(req.user.id);
        if (u?.cancel_pin_hash && !bcrypt.compareSync(parsed.data.pin, u.cancel_pin_hash)) {
            res.status(403).json({ error: 'Incorrect safety cancel PIN.' });
            return;
        }
    }
    const result = closeSos(req.params.id, req.user.id, req.user.role, 'CANCELLED', parsed.data.reason, parsed.data.isFalseAlarm);
    if ('error' in result) {
        res.status(result.status).json({ error: result.error });
        return;
    }
    res.json({ sos: result.detail });
});
sosRouter.post('/:id/safe', (req, res) => {
    const parsed = z
        .object({
        note: z.string().max(400).default('I am safe now.'),
    })
        .safeParse(req.body ?? {});
    const db = getDb();
    const sos = db.prepare('SELECT user_id FROM sos_alerts WHERE id = ?').get(req.params.id);
    if (!sos) {
        res.status(404).json({ error: 'SOS alert not found.' });
        return;
    }
    if (sos.user_id !== req.user.id && req.user.role !== 'ADMIN') {
        res.status(403).json({ error: 'Only the alert owner or an admin can mark this SOS safe.' });
        return;
    }
    const result = closeSos(req.params.id, req.user.id, req.user.role, 'SAFE_CONFIRMED', parsed.success ? parsed.data.note : 'Marked safe by user.', false);
    if ('error' in result) {
        res.status(result.status).json({ error: result.error });
        return;
    }
    res.json({ sos: result.detail });
});
//# sourceMappingURL=sosRoutes.js.map