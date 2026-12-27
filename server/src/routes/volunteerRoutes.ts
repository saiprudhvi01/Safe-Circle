import multer from 'multer';
import { Router } from 'express';
import { v4 as uuidv4 } from 'uuid';
import { z } from 'zod';
import { config } from '../config.js';
import { getDb, runInTransaction } from '../db/index.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { logAudit } from '../services/auditService.js';
import { sendAlertNotification } from '../services/notificationService.js';
import { realtimeService } from '../services/realtimeService.js';
import { canTransitionDispatch, mapDispatchToSosStatus } from '../services/stateMachines.js';
import { ensureUploadDir, getSignedKycUrlAsync, storeKycObject } from '../services/storageService.js';
import { validateMagicBytes } from '../utils/fileValidation.js';
import { buildSosDetail } from './sosRoutes.js';
import { maskPhone } from '../utils/geo.js';
import type { VolunteerDispatchStatus } from '../types/domain.js';

export const volunteerRouter = Router();

ensureUploadDir();

// Hardened multer v2 using memoryStorage + strict magic-byte validation prior to S3/R2/local write
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

volunteerRouter.use(requireAuth);
volunteerRouter.use(requireRole('VOLUNTEER', 'ADMIN'));

async function formatVolunteerProfile(row: Record<string, unknown>) {
  return {
    userId: row.user_id,
    addressLine: row.address_line ?? '',
    city: row.city ?? '',
    state: row.state ?? '',
    postalCode: row.postal_code ?? '',
    govIdLast4: row.gov_id_last4 ?? '',
    idDocUrl: row.id_doc_path ? await getSignedKycUrlAsync(String(row.id_doc_path)) : null,
    addressProofUrl: row.address_proof_path ? await getSignedKycUrlAsync(String(row.address_proof_path)) : null,
    profilePhotoUrl: row.profile_photo_path ? await getSignedKycUrlAsync(String(row.profile_photo_path)) : null,
    serviceTypes: JSON.parse(String(row.service_types_json ?? '[]')),
    availability: row.availability,
    verificationStatus: row.verification_status,
    rejectionReason: row.rejection_reason ?? null,
    verifiedAt: row.verified_at ?? null,
    bio: row.bio ?? '',
    rating: row.rating ?? 5.0,
    completedAssists: row.completed_assists ?? 0,
  };
}

volunteerRouter.get('/profile', async (req, res) => {
  const db = getDb();
  let vp = db.prepare('SELECT * FROM volunteer_profiles WHERE user_id = ?').get(req.user!.id) as Record<string, unknown> | undefined;
  if (!vp) {
    const now = new Date().toISOString();
    db.prepare(`
      INSERT INTO volunteer_profiles (user_id, service_types_json, availability, verification_status, created_at, updated_at)
      VALUES (?, '[]', 'OFFLINE', 'UNSUBMITTED', ?, ?)
    `).run(req.user!.id, now, now);
    vp = db.prepare('SELECT * FROM volunteer_profiles WHERE user_id = ?').get(req.user!.id) as Record<string, unknown>;
  }
  res.json({ profile: await formatVolunteerProfile(vp) });
});

volunteerRouter.post(
  '/onboarding',
  upload.fields([
    { name: 'idDoc', maxCount: 1 },
    { name: 'addressProof', maxCount: 1 },
    { name: 'profilePhoto', maxCount: 1 },
  ]),
  async (req, res) => {
    const db = getDb();
    const files = req.files as Record<string, Express.Multer.File[]> | undefined;
    const body = req.body as Record<string, string | undefined>;

    const serviceTypesRaw = body.serviceTypes;
    let serviceTypes: string[] = [];
    if (serviceTypesRaw) {
      try {
        const parsed = JSON.parse(serviceTypesRaw);
        if (Array.isArray(parsed)) serviceTypes = parsed;
      } catch {
        serviceTypes = serviceTypesRaw.split(',').map((s) => s.trim()).filter(Boolean);
      }
    }
    const validServices = serviceTypes.filter((s) => ['FIRST_AID', 'TRANSPORT', 'RESCUE'].includes(s));

    const existing = db.prepare('SELECT * FROM volunteer_profiles WHERE user_id = ?').get(req.user!.id) as Record<string, unknown> | undefined;
    const now = new Date().toISOString();

    const saveValidatedFile = async (file?: Express.Multer.File): Promise<string | null> => {
      if (!file) return null;
      const check = validateMagicBytes(file.buffer, { allowSvgInDev: !config.isProduction });
      if (!check.valid || !check.detectedMime || !check.safeExt) {
        throw new Error(`Invalid upload "${file.originalname}": ${check.error}`);
      }
      return storeKycObject(`kyc-${uuidv4()}${check.safeExt}`, file.buffer, check.detectedMime);
    };

    let idDocPath: string | null = (existing?.id_doc_path as string | null) ?? null;
    let addressProofPath: string | null = (existing?.address_proof_path as string | null) ?? null;
    let profilePhotoPath: string | null = (existing?.profile_photo_path as string | null) ?? null;

    try {
      const u1 = await saveValidatedFile(files?.idDoc?.[0]);
      const u2 = await saveValidatedFile(files?.addressProof?.[0]);
      const u3 = await saveValidatedFile(files?.profilePhoto?.[0]);
      if (u1) idDocPath = u1;
      if (u2) addressProofPath = u2;
      if (u3) profilePhotoPath = u3;
    } catch (err) {
      res.status(400).json({ error: (err as Error).message });
      return;
    }

    if (!existing) {
      db.prepare(`
        INSERT INTO volunteer_profiles (
          user_id, address_line, city, state, postal_code, gov_id_last4,
          id_doc_path, address_proof_path, profile_photo_path, service_types_json,
          availability, verification_status, bio, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'OFFLINE', 'PENDING', ?, ?, ?)
      `).run(
        req.user!.id,
        body.addressLine ?? '',
        body.city ?? '',
        body.state ?? '',
        body.postalCode ?? '',
        (body.govIdLast4 ?? '').slice(-4),
        idDocPath,
        addressProofPath,
        profilePhotoPath,
        JSON.stringify(validServices),
        body.bio ?? '',
        now,
        now
      );
    } else {
      db.prepare(`
        UPDATE volunteer_profiles
        SET address_line = ?, city = ?, state = ?, postal_code = ?, gov_id_last4 = ?,
            id_doc_path = ?, address_proof_path = ?, profile_photo_path = ?, service_types_json = ?,
            bio = ?, verification_status = CASE WHEN verification_status = 'APPROVED' THEN 'APPROVED' ELSE 'PENDING' END,
            rejection_reason = CASE WHEN verification_status = 'APPROVED' THEN rejection_reason ELSE NULL END,
            updated_at = ?
        WHERE user_id = ?
      `).run(
        body.addressLine ?? String(existing.address_line ?? ''),
        body.city ?? String(existing.city ?? ''),
        body.state ?? String(existing.state ?? ''),
        body.postalCode ?? String(existing.postal_code ?? ''),
        body.govIdLast4 ? body.govIdLast4.slice(-4) : String(existing.gov_id_last4 ?? ''),
        idDocPath,
        addressProofPath,
        profilePhotoPath,
        validServices.length > 0 ? JSON.stringify(validServices) : String(existing.service_types_json ?? '[]'),
        body.bio ?? String(existing.bio ?? ''),
        now,
        req.user!.id
      );
    }

    if (body.fullName || body.phone) {
      db.prepare('UPDATE users SET full_name = COALESCE(?, full_name), phone = COALESCE(?, phone), updated_at = ? WHERE id = ?').run(
        body.fullName ?? null,
        body.phone ?? null,
        now,
        req.user!.id
      );
    }

    logAudit({
      actorUserId: req.user!.id,
      actorRole: req.user!.role,
      action: 'VOLUNTEER_KYC_SUBMITTED',
      entityType: 'volunteer',
      entityId: req.user!.id,
      details: { serviceTypes: validServices, hasIdDoc: Boolean(idDocPath), hasAddressProof: Boolean(addressProofPath) },
      ipAddress: req.ip,
    });

    realtimeService.broadcast({
      type: 'VOLUNTEER_APPLICATION_UPDATED',
      payload: { volunteerId: req.user!.id, status: 'PENDING' },
      roles: ['ADMIN'],
    });

    const updated = db.prepare('SELECT * FROM volunteer_profiles WHERE user_id = ?').get(req.user!.id) as Record<string, unknown>;
    res.json({ profile: await formatVolunteerProfile(updated) });
  }
);

volunteerRouter.patch('/availability', (req, res) => {
  const parsed = z
    .object({
      availability: z.enum(['AVAILABLE', 'BUSY', 'OFFLINE']),
      lat: z.number().min(-90).max(90).optional(),
      lng: z.number().min(-180).max(180).optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid availability status.' });
    return;
  }

  const db = getDb();
  const vp = db.prepare('SELECT verification_status FROM volunteer_profiles WHERE user_id = ?').get(req.user!.id) as
    | { verification_status: string }
    | undefined;

  if (!vp) {
    res.status(404).json({ error: 'Volunteer profile not found.' });
    return;
  }

  // Strict approval gating: unverified volunteers cannot go AVAILABLE for live dispatch
  if (parsed.data.availability === 'AVAILABLE' && vp.verification_status !== 'APPROVED') {
    res.status(403).json({
      error: `Cannot go Available while verification status is ${vp.verification_status}. Admin approval required.`,
    });
    return;
  }

  const now = new Date().toISOString();
  db.prepare('UPDATE volunteer_profiles SET availability = ?, updated_at = ? WHERE user_id = ?').run(
    parsed.data.availability,
    now,
    req.user!.id
  );

  if (parsed.data.lat !== undefined && parsed.data.lng !== undefined) {
    db.prepare('UPDATE users SET last_lat = ?, last_lng = ?, last_location_at = ? WHERE id = ?').run(
      parsed.data.lat,
      parsed.data.lng,
      now,
      req.user!.id
    );
  }

  realtimeService.broadcast({
    type: 'VOLUNTEER_STATUS_CHANGED',
    payload: { volunteerId: req.user!.id, availability: parsed.data.availability },
    roles: ['ADMIN'],
  });

  res.json({ ok: true, availability: parsed.data.availability });
});

/**
 * Streams the volunteer's live GPS location so Rapido-style nearest-volunteer dispatch
 * is accurate and the assigned user + public /track/<token> see the moving responder pin.
 */
volunteerRouter.post('/location', (req, res) => {
  const parsed = z
    .object({
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
      accuracy: z.number().min(0).max(5000).optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Valid lat and lng required.' });
    return;
  }

  const db = getDb();
  const now = new Date().toISOString();
  db.prepare('UPDATE users SET last_lat = ?, last_lng = ?, last_accuracy = ?, last_location_at = ?, updated_at = ? WHERE id = ?').run(
    parsed.data.lat,
    parsed.data.lng,
    parsed.data.accuracy ?? 12,
    now,
    now,
    req.user!.id
  );

  // Only reveal volunteer live coordinates to users whose SOS this volunteer has ACCEPTED/assigned
  const activeAssignments = db
    .prepare(`
      SELECT id, user_id, share_token FROM sos_alerts
      WHERE assigned_volunteer_id = ?
        AND status IN ('ACCEPTED','EN_ROUTE','ON_SCENE')
    `)
    .all(req.user!.id) as Array<{ id: string; user_id: string; share_token: string }>;

  for (const a of activeAssignments) {
    realtimeService.broadcast({
      type: 'VOLUNTEER_LOCATION_UPDATED',
      payload: {
        sosAlertId: a.id,
        volunteerId: req.user!.id,
        volunteerName: req.user!.fullName,
        lat: parsed.data.lat,
        lng: parsed.data.lng,
        accuracy: parsed.data.accuracy ?? 12,
        recordedAt: now,
      },
      roles: ['ADMIN'],
      userIds: [a.user_id],
      shareToken: a.share_token,
    });
  }

  res.json({ ok: true, lat: parsed.data.lat, lng: parsed.data.lng, recordedAt: now });
});

volunteerRouter.get('/requests', (req, res) => {
  const db = getDb();
  const vp = db.prepare('SELECT verification_status FROM volunteer_profiles WHERE user_id = ?').get(req.user!.id) as
    | { verification_status: string }
    | undefined;

  // Unverified volunteers see zero live PII requests (explicit PII masking & gating)
  if (req.user!.role === 'VOLUNTEER' && vp?.verification_status !== 'APPROVED') {
    res.json({
      gated: true,
      verificationStatus: vp?.verification_status ?? 'UNSUBMITTED',
      requests: [],
    });
    return;
  }

  const rows = db
    .prepare(`
      SELECT d.*, s.user_id AS victim_user_id, s.trigger_type, s.status AS sos_status, s.latitude, s.longitude,
             s.address_label, s.note, s.voice_transcript, s.triggered_at, s.assigned_volunteer_id,
             u.full_name AS user_name, u.phone AS user_phone, u.email AS user_email,
             u.medical_notes, u.safety_notes
      FROM volunteer_dispatches d
      JOIN sos_alerts s ON s.id = d.sos_alert_id
      JOIN users u ON u.id = s.user_id
      WHERE d.volunteer_user_id = ?
        AND d.status IN ('NOTIFIED','ACCEPTED','EN_ROUTE','ON_SCENE','ASSISTED')
        AND s.status IN ('TRIGGERED','NOTIFIED','DISPATCHED','ACCEPTED','EN_ROUTE','ON_SCENE')
      ORDER BY CASE d.status WHEN 'EN_ROUTE' THEN 1 WHEN 'ON_SCENE' THEN 2 WHEN 'ACCEPTED' THEN 3 ELSE 4 END, d.distance_km ASC
    `)
    .all(req.user!.id) as Record<string, unknown>[];

  const getContactsStmt = db.prepare(
    'SELECT name, relationship, phone, email, priority FROM emergency_contacts WHERE owner_user_id = ? AND is_active = 1 ORDER BY priority ASC'
  );

  res.json({
    gated: false,
    verificationStatus: vp?.verification_status ?? 'APPROVED',
    requests: rows.map((r) => {
      const isAssignedToMe = r.assigned_volunteer_id === req.user!.id;
      return {
        dispatchId: r.id,
        sosAlertId: r.sos_alert_id,
        status: r.status,
        sosStatus: r.sos_status,
        triggerType: r.trigger_type,
        distanceKm: r.distance_km,
        etaMinutes: r.eta_minutes,
        addressLabel: r.address_label,
        latitude: r.latitude,
        longitude: r.longitude,
        note: r.note,
        voiceTranscript: r.voice_transcript ?? '',
        triggeredAt: r.triggered_at,
        userName: isAssignedToMe ? r.user_name : 'Verified User (Accept to Unlock Dossier)',
        userPhone: isAssignedToMe ? r.user_phone : maskPhone(String(r.user_phone)),
        userEmail: isAssignedToMe ? r.user_email : '',
        medicalNotes: isAssignedToMe ? r.medical_notes ?? '' : '',
        safetyNotes: isAssignedToMe ? r.safety_notes ?? '' : '',
        // Unlock user's emergency contacts ONLY after volunteer accepts the dispatch
        emergencyContacts: isAssignedToMe
          ? (getContactsStmt.all(String(r.victim_user_id)) as Array<{ name: string; relationship: string; phone: string; email: string; priority: number }>)
          : [],
        claimedByOther: Boolean(r.assigned_volunteer_id && r.assigned_volunteer_id !== req.user!.id),
      };
    }),
  });
});

// ATOMIC FIRST-CLAIM ACCEPT (race-condition safe via BEGIN IMMEDIATE transaction!)
volunteerRouter.post('/requests/:sosId/accept', (req, res) => {
  const db = getDb();
  const vp = db.prepare('SELECT verification_status FROM volunteer_profiles WHERE user_id = ?').get(req.user!.id) as
    | { verification_status: string }
    | undefined;

  if (req.user!.role === 'VOLUNTEER' && vp?.verification_status !== 'APPROVED') {
    res.status(403).json({
      error: 'Admin verification approval is required before accepting live SOS dispatches.',
    });
    return;
  }

  const now = new Date().toISOString();
  let outcome: { ok: true } | { ok: false; code: number; error: string } = { ok: false, code: 500, error: 'Unknown error' };

  try {
    outcome = runInTransaction(() => {
      const sos = db.prepare('SELECT * FROM sos_alerts WHERE id = ?').get(req.params.sosId) as Record<string, unknown> | undefined;
      if (!sos) {
        return { ok: false as const, code: 404, error: 'SOS alert not found.' };
      }

      const activeStatuses = ['TRIGGERED', 'NOTIFIED', 'DISPATCHED', 'ACCEPTED', 'EN_ROUTE', 'ON_SCENE'];
      if (!activeStatuses.includes(String(sos.status))) {
        return { ok: false as const, code: 409, error: `SOS alert is no longer active (${sos.status}).` };
      }

      // Atomic lock check: only claim if unassigned (or already assigned to this volunteer)
      if (sos.assigned_volunteer_id && sos.assigned_volunteer_id !== req.user!.id) {
        return { ok: false as const, code: 409, error: 'Another volunteer has already accepted this SOS request.' };
      }

      const updateRes = db
        .prepare(`
          UPDATE sos_alerts
          SET assigned_volunteer_id = ?, status = 'ACCEPTED', acknowledged_at = COALESCE(acknowledged_at, ?), updated_at = ?
          WHERE id = ? AND (assigned_volunteer_id IS NULL OR assigned_volunteer_id = ?)
        `)
        .run(req.user!.id, now, now, req.params.sosId, req.user!.id);

      if (updateRes.changes === 0) {
        return { ok: false as const, code: 409, error: 'Race prevented: another volunteer claimed this SOS first.' };
      }

      // Upsert this volunteer's dispatch row as ACCEPTED
      const existingDispatch = db
        .prepare('SELECT id FROM volunteer_dispatches WHERE sos_alert_id = ? AND volunteer_user_id = ?')
        .get(req.params.sosId, req.user!.id) as { id: string } | undefined;

      if (existingDispatch) {
        db.prepare('UPDATE volunteer_dispatches SET status = \'ACCEPTED\', responded_at = ?, updated_at = ? WHERE id = ?').run(
          now,
          now,
          existingDispatch.id
        );
      } else {
        db.prepare(`
          INSERT INTO volunteer_dispatches (
            id, sos_alert_id, volunteer_user_id, status, distance_km, eta_minutes, notified_at, responded_at, updated_at
          ) VALUES (?, ?, ?, 'ACCEPTED', 1.0, 4, ?, ?, ?)
        `).run(uuidv4(), req.params.sosId, req.user!.id, now, now, now);
      }

      // Release other competing NOTIFIED dispatches for this SOS
      db.prepare(`
        UPDATE volunteer_dispatches
        SET status = 'RELEASED', updated_at = ?
        WHERE sos_alert_id = ? AND volunteer_user_id != ? AND status = 'NOTIFIED'
      `).run(now, req.params.sosId, req.user!.id);

      db.prepare('UPDATE volunteer_profiles SET availability = \'BUSY\', updated_at = ? WHERE user_id = ?').run(now, req.user!.id);

      const inc = db.prepare('SELECT id FROM incidents WHERE sos_alert_id = ?').get(req.params.sosId) as { id: string } | undefined;
      if (inc) {
        db.prepare('UPDATE incidents SET assigned_volunteer_id = ?, status = \'ACKNOWLEDGED\', updated_at = ? WHERE id = ?').run(
          req.user!.id,
          now,
          inc.id
        );
        db.prepare(`
          INSERT INTO incident_timeline (id, incident_id, sos_alert_id, actor_user_id, actor_role, event_type, message, metadata_json, created_at)
          VALUES (?, ?, ?, ?, 'VOLUNTEER', 'VOLUNTEER_ACCEPTED', ?, '{}', ?)
        `).run(uuidv4(), inc.id, req.params.sosId, req.user!.id, `${req.user!.fullName} accepted the emergency dispatch.`, now);
      }

      return { ok: true as const };
    }, db);
  } catch {
    outcome = { ok: false, code: 409, error: 'Dispatch lock contention — please retry.' };
  }

  if (!outcome.ok) {
    res.status(outcome.code).json({ error: outcome.error });
    return;
  }

  const detail = buildSosDetail(req.params.sosId)!;

  sendAlertNotification({
    sosAlertId: req.params.sosId,
    recipientType: 'USER',
    recipientId: String(detail.userId),
    recipientLabel: String(detail.userName),
    channel: 'PUSH',
    summary: `Volunteer ${req.user!.fullName} accepted your SOS and is preparing to respond.`,
    shareToken: String(detail.shareToken),
  });

  // Notify ALL active emergency contacts with the assigned volunteer's name, phone, and live location link
  const volContacts = db
    .prepare('SELECT id, name, phone, email, channel FROM emergency_contacts WHERE owner_user_id = ? AND is_active = 1')
    .all(String(detail.userId)) as Array<{ id: string; name: string; phone: string; email: string; channel: 'PUSH' | 'SMS' | 'EMAIL' | 'IN_APP' | 'WHATSAPP' }>;

  const volLocText =
    detail.assignedVolunteer?.lat && detail.assignedVolunteer?.lng
      ? `${req.user!.fullName} (${req.user!.phone}) · Live GPS: ${Number(detail.assignedVolunteer.lat).toFixed(5)}, ${Number(detail.assignedVolunteer.lng).toFixed(5)}`
      : `${req.user!.fullName} (${req.user!.phone}) — live GPS streaming on tracker`;

  for (const c of volContacts) {
    const contactEmail = String(c.email ?? '').trim();
    sendAlertNotification({
      sosAlertId: req.params.sosId,
      recipientType: 'CONTACT',
      recipientId: c.id,
      recipientLabel: contactEmail ? `${c.name} → ${contactEmail}` : c.name,
      recipientPhone: c.phone,
      recipientEmail: contactEmail,
      channel: contactEmail ? 'EMAIL' : c.channel,
      subject: `SafeCircle AI — Responder ${req.user!.fullName} Accepted SOS`,
      summary: `Verified volunteer ${req.user!.fullName} accepted ${detail.userName}'s SOS and is now sharing live location on the tracker.`,
      volunteerInfo: volLocText,
      voiceTranscript: String(detail.voiceTranscript ?? '') || undefined,
      triggeredAt: String(detail.triggeredAt),
      shareToken: String(detail.shareToken),
      latitude: Number(detail.latitude),
      longitude: Number(detail.longitude),
      addressLabel: String(detail.addressLabel ?? ''),
      statusLabel: 'ACCEPTED',
    });
  }

  logAudit({
    actorUserId: req.user!.id,
    actorRole: req.user!.role,
    action: 'DISPATCH_ACCEPTED',
    entityType: 'sos_alert',
    entityId: req.params.sosId,
    ipAddress: req.ip,
  });

  realtimeService.broadcast({
    type: 'SOS_UPDATED',
    payload: detail,
    roles: ['ADMIN', 'VOLUNTEER'],
    userIds: [String(detail.userId)],
    shareToken: String(detail.shareToken),
  });

  res.json({ sos: detail });
});

volunteerRouter.post('/requests/:sosId/decline', (req, res) => {
  const reason = typeof req.body?.reason === 'string' ? req.body.reason : 'Unavailable right now';
  const db = getDb();
  const now = new Date().toISOString();

  const info = db
    .prepare(`
      UPDATE volunteer_dispatches
      SET status = 'DECLINED', decline_reason = ?, responded_at = ?, updated_at = ?
      WHERE sos_alert_id = ? AND volunteer_user_id = ? AND status IN ('NOTIFIED','ACCEPTED')
    `)
    .run(reason, now, now, req.params.sosId, req.user!.id);

  if (info.changes === 0) {
    res.status(404).json({ error: 'Dispatch assignment not found or already closed.' });
    return;
  }

  // If this volunteer had accepted, reopen the SOS so others can claim it
  db.prepare(`
    UPDATE sos_alerts SET assigned_volunteer_id = NULL, status = 'NOTIFIED', updated_at = ?
    WHERE id = ? AND assigned_volunteer_id = ?
  `).run(now, req.params.sosId, req.user!.id);

  db.prepare('UPDATE volunteer_profiles SET availability = \'AVAILABLE\', updated_at = ? WHERE user_id = ? AND availability = \'BUSY\'').run(
    now,
    req.user!.id
  );

  logAudit({
    actorUserId: req.user!.id,
    actorRole: req.user!.role,
    action: 'DISPATCH_DECLINED',
    entityType: 'sos_alert',
    entityId: req.params.sosId,
    details: { reason },
    ipAddress: req.ip,
  });

  realtimeService.broadcast({
    type: 'DISPATCH_DECLINED',
    payload: { sosAlertId: req.params.sosId, volunteerId: req.user!.id, reason },
    roles: ['ADMIN'],
  });

  res.json({ ok: true });
});

volunteerRouter.patch('/requests/:sosId/status', (req, res) => {
  const parsed = z
    .object({
      status: z.enum(['EN_ROUTE', 'ON_SCENE', 'ASSISTED', 'COMPLETED']),
      notes: z.string().max(400).optional(),
    })
    .safeParse(req.body);

  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid assistance status.' });
    return;
  }

  const db = getDb();
  const dispatch = db
    .prepare('SELECT * FROM volunteer_dispatches WHERE sos_alert_id = ? AND volunteer_user_id = ?')
    .get(req.params.sosId, req.user!.id) as Record<string, unknown> | undefined;

  if (!dispatch) {
    res.status(404).json({ error: 'Dispatch assignment not found.' });
    return;
  }

  const currentStatus = dispatch.status as VolunteerDispatchStatus;
  if (!canTransitionDispatch(currentStatus, parsed.data.status)) {
    res.status(409).json({ error: `Cannot transition dispatch from ${currentStatus} to ${parsed.data.status}.` });
    return;
  }

  const now = new Date().toISOString();
  const target = parsed.data.status;

  runInTransaction(() => {
    db.prepare(`
      UPDATE volunteer_dispatches
      SET status = ?,
          notes = COALESCE(?, notes),
          en_route_at = CASE WHEN ? = 'EN_ROUTE' THEN COALESCE(en_route_at, ?) ELSE en_route_at END,
          arrived_at = CASE WHEN ? = 'ON_SCENE' THEN COALESCE(arrived_at, ?) ELSE arrived_at END,
          completed_at = CASE WHEN ? = 'COMPLETED' THEN COALESCE(completed_at, ?) ELSE completed_at END,
          updated_at = ?
      WHERE id = ?
    `).run(target, parsed.data.notes ?? null, target, now, target, now, target, now, now, String(dispatch.id));

    const nextSosStatus = mapDispatchToSosStatus(target);
    if (nextSosStatus) {
      db.prepare('UPDATE sos_alerts SET status = ?, resolved_at = CASE WHEN ? = \'RESOLVED\' THEN ? ELSE resolved_at END, updated_at = ? WHERE id = ?').run(
        nextSosStatus,
        nextSosStatus,
        now,
        now,
        req.params.sosId
      );
    }

    const inc = db.prepare('SELECT id FROM incidents WHERE sos_alert_id = ?').get(req.params.sosId) as { id: string } | undefined;
    if (inc) {
      const incStatus = target === 'COMPLETED' ? 'RESOLVED' : 'IN_PROGRESS';
      db.prepare('UPDATE incidents SET status = ?, resolved_at = CASE WHEN ? = \'RESOLVED\' THEN ? ELSE resolved_at END, updated_at = ? WHERE id = ?').run(
        incStatus,
        incStatus,
        now,
        now,
        inc.id
      );

      db.prepare(`
        INSERT INTO incident_timeline (id, incident_id, sos_alert_id, actor_user_id, actor_role, event_type, message, metadata_json, created_at)
        VALUES (?, ?, ?, ?, 'VOLUNTEER', ?, ?, '{}', ?)
      `).run(
        uuidv4(),
        inc.id,
        req.params.sosId,
        req.user!.id,
        `VOLUNTEER_${target}`,
        `Volunteer ${req.user!.fullName} updated status to ${target.replace(/_/g, ' ')}.${parsed.data.notes ? ` Note: ${parsed.data.notes}` : ''}`,
        now
      );
    }

    if (target === 'COMPLETED') {
      db.prepare('UPDATE volunteer_profiles SET availability = \'AVAILABLE\', completed_assists = completed_assists + 1, updated_at = ? WHERE user_id = ?').run(
        now,
        req.user!.id
      );
    }
  });

  const detail = buildSosDetail(req.params.sosId)!;
  realtimeService.broadcast({
    type: 'SOS_UPDATED',
    payload: detail,
    roles: ['ADMIN', 'VOLUNTEER'],
    userIds: [String(detail.userId)],
    shareToken: String(detail.shareToken),
  });

  res.json({ sos: detail });
});

volunteerRouter.get('/history', (req, res) => {
  const db = getDb();
  const rows = db
    .prepare(`
      SELECT d.*, s.trigger_type, s.status AS sos_status, s.address_label, s.triggered_at, s.resolved_at
      FROM volunteer_dispatches d
      JOIN sos_alerts s ON s.id = d.sos_alert_id
      WHERE d.volunteer_user_id = ?
      ORDER BY d.notified_at DESC LIMIT 50
    `)
    .all(req.user!.id) as Record<string, unknown>[];

  res.json({
    history: rows.map((r) => ({
      dispatchId: r.id,
      sosAlertId: r.sos_alert_id,
      status: r.status,
      sosStatus: r.sos_status,
      triggerType: r.trigger_type,
      distanceKm: r.distance_km,
      etaMinutes: r.eta_minutes,
      addressLabel: r.address_label,
      notes: r.notes ?? '',
      declineReason: r.decline_reason ?? null,
      notifiedAt: r.notified_at,
      completedAt: r.completed_at,
    })),
  });
});
