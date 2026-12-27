import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import * as webpush from 'web-push';
import { v4 as uuidv4 } from 'uuid';
import { config } from '../config.js';
import { getDb } from '../db/index.js';
import { realtimeService } from './realtimeService.js';
class Msg91SmsAdapter {
    name = 'msg91';
    async sendSms(to, message) {
        const { authKey, senderId, templateId } = config.notifications.msg91;
        if (!authKey)
            return { provider: 'in-app-primary', status: 'DELIVERED', externalMessageId: `inapp-${uuidv4().slice(0, 8)}` };
        const res = await fetch('https://control.msg91.com/api/v5/flow/', {
            method: 'POST',
            headers: { authkey: authKey, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                template_id: templateId || undefined,
                sender: senderId,
                short_url: '0',
                recipients: [{ mobiles: to.replace(/\D/g, ''), message }],
            }),
        });
        const json = (await res.json().catch(() => ({})));
        if (!res.ok || json.type === 'error')
            throw new Error(json.message || `MSG91 SMS failed (${res.status})`);
        return { provider: 'msg91', status: 'SENT', externalMessageId: json.request_id ?? null };
    }
    async sendWhatsApp(to, message) {
        const { authKey, whatsappIntegratedNumber } = config.notifications.msg91;
        if (!authKey || !whatsappIntegratedNumber)
            return { provider: 'in-app-primary', status: 'DELIVERED', externalMessageId: `inapp-${uuidv4().slice(0, 8)}` };
        const res = await fetch('https://api.msg91.com/api/v5/whatsapp/whatsapp-outbound-message/', {
            method: 'POST',
            headers: { authkey: authKey, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                integrated_number: whatsappIntegratedNumber,
                content_type: 'text',
                payload: { to: to.replace(/\D/g, ''), type: 'text', text: { body: message } },
            }),
        });
        const json = (await res.json().catch(() => ({})));
        if (!res.ok)
            throw new Error(json.message || `MSG91 WhatsApp failed (${res.status})`);
        return { provider: 'msg91-whatsapp', status: 'SENT', externalMessageId: json.request_id ?? null };
    }
}
class TwilioSmsAdapter {
    name = 'twilio';
    async postMessage(to, from, body, channelLabel) {
        const { accountSid, authToken, statusCallbackUrl } = config.notifications.twilio;
        if (!accountSid || !authToken || !from)
            return { provider: 'in-app-primary', status: 'DELIVERED', externalMessageId: `inapp-${uuidv4().slice(0, 8)}` };
        const form = new URLSearchParams({ To: to, From: from, Body: body });
        if (statusCallbackUrl)
            form.set('StatusCallback', statusCallbackUrl);
        const auth = Buffer.from(`${accountSid}:${authToken}`).toString('base64');
        const res = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${accountSid}/Messages.json`, {
            method: 'POST',
            headers: { Authorization: `Basic ${auth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
            body: form.toString(),
        });
        const json = (await res.json().catch(() => ({})));
        if (!res.ok)
            throw new Error(json.message || `Twilio ${channelLabel} failed (${res.status})`);
        return { provider: `twilio-${channelLabel}`, status: 'SENT', externalMessageId: json.sid ?? null };
    }
    async sendSms(to, message) {
        return this.postMessage(to, config.notifications.twilio.fromNumber, message, 'sms');
    }
    async sendWhatsApp(to, message) {
        const waTo = to.startsWith('whatsapp:') ? to : `whatsapp:${to}`;
        const waFrom = config.notifications.twilio.whatsappFrom.startsWith('whatsapp:')
            ? config.notifications.twilio.whatsappFrom
            : `whatsapp:${config.notifications.twilio.whatsappFrom}`;
        return this.postMessage(waTo, waFrom, message, 'whatsapp');
    }
}
function getSmsAdapter() {
    if (config.smsProvider === 'twilio' && config.notifications.twilio.accountSid)
        return new TwilioSmsAdapter();
    return new Msg91SmsAdapter();
}
export function isEmailConfigured() {
    const { smtp, resend } = config.notifications;
    return Boolean((smtp.host && smtp.user && smtp.pass) || resend.apiKey);
}
function buildSosEmailContent(target) {
    const subject = target.subject || `SafeCircle AI Emergency Update — ${target.statusLabel ?? 'ALERT'}`;
    const trackUrl = target.shareToken ? `${config.clientOrigin.replace(/\/$/, '')}/track/${target.shareToken}` : null;
    const mapsUrl = target.latitude !== undefined && target.longitude !== undefined
        ? `https://www.openstreetmap.org/?mlat=${target.latitude}&mlon=${target.longitude}#map=16/${target.latitude}/${target.longitude}`
        : null;
    const gmapsUrl = target.latitude !== undefined && target.longitude !== undefined
        ? `https://www.google.com/maps?q=${target.latitude},${target.longitude}`
        : null;
    const textLines = [
        subject,
        '',
        target.summary,
        target.triggeredAt ? `Timestamp: ${new Date(target.triggeredAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST (${target.triggeredAt})` : '',
        target.voiceTranscript ? `Live Voice Transcript: "${target.voiceTranscript}"` : '',
        target.fallTelemetry ? `Fall Sensor Telemetry: ${target.fallTelemetry}` : '',
        target.volunteerInfo ? `Assigned Volunteer: ${target.volunteerInfo}` : '',
        target.addressLabel ? `Location: ${target.addressLabel}` : '',
        target.latitude !== undefined && target.longitude !== undefined ? `GPS: ${target.latitude.toFixed(6)}, ${target.longitude.toFixed(6)}` : '',
        trackUrl ? `Live Tracking Link: ${trackUrl}` : '',
        gmapsUrl ? `Google Maps: ${gmapsUrl}` : '',
        mapsUrl ? `OpenStreetMap: ${mapsUrl}` : '',
        '',
        'This alert was dispatched automatically by SafeCircle AI.',
    ].filter(Boolean);
    const html = `
    <div style="font-family:system-ui,-apple-system,sans-serif;background:#0f172a;color:#f8fafc;padding:24px;border-radius:12px;max-width:560px">
      <h2 style="color:#fb7185;margin:0 0 12px">${subject}</h2>
      <p style="font-size:15px;line-height:1.5;color:#e2e8f0">${target.summary}</p>
      ${target.voiceTranscript ? `<div style="background:#1e293b;border-left:3px solid #f43f5e;padding:10px 14px;border-radius:6px;margin:12px 0;font-size:14px;color:#fecdd3"><strong>Voice Transcript:</strong> "${target.voiceTranscript}"</div>` : ''}
      ${target.fallTelemetry ? `<div style="background:#1e293b;border-left:3px solid #f59e0b;padding:10px 14px;border-radius:6px;margin:12px 0;font-size:13px;color:#fde68a"><strong>Fall Sensor Output:</strong> ${target.fallTelemetry}</div>` : ''}
      ${target.volunteerInfo ? `<div style="background:#052e16;border-left:3px solid #10b981;padding:10px 14px;border-radius:6px;margin:12px 0;font-size:13px;color:#a7f3d0"><strong>Assigned Volunteer &amp; Live Location:</strong> ${target.volunteerInfo}</div>` : ''}
      ${target.triggeredAt ? `<p style="font-size:12px;color:#94a3b8"><strong>Time:</strong> ${new Date(target.triggeredAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} IST</p>` : ''}
      ${target.addressLabel ? `<p style="font-size:13px;color:#cbd5e1"><strong>Location:</strong> ${target.addressLabel}</p>` : ''}
      ${target.latitude !== undefined && target.longitude !== undefined ? `<p style="font-size:13px;color:#cbd5e1"><strong>GPS:</strong> ${target.latitude.toFixed(6)}, ${target.longitude.toFixed(6)}</p>` : ''}
      <div style="margin:20px 0">
        ${trackUrl ? `<a href="${trackUrl}" style="display:inline-block;background:#f43f5e;color:#fff;text-decoration:none;padding:12px 18px;border-radius:8px;font-weight:700;margin-right:10px">Open Live Tracker</a>` : ''}
        ${gmapsUrl ? `<a href="${gmapsUrl}" style="display:inline-block;background:#38bdf8;color:#0f172a;text-decoration:none;padding:12px 18px;border-radius:8px;font-weight:700">View on Maps</a>` : ''}
      </div>
      <p style="font-size:11px;color:#64748b;margin-top:16px">Dispatched by SafeCircle AI Emergency Safety Platform.</p>
    </div>
  `;
    return { subject, text: textLines.join('\n'), html };
}
let smtpTransporter = null;
function getSmtpTransporter() {
    const { host, port, secure, user, pass } = config.notifications.smtp;
    if (!host || !user || !pass)
        return null;
    if (!smtpTransporter) {
        smtpTransporter = nodemailer.createTransport({
            host,
            port,
            secure,
            auth: { user, pass },
        });
    }
    return smtpTransporter;
}
/**
 * Sends outbound email from the configured mail account (SMTP/Nodemailer primary, Resend API alternative).
 */
export async function sendAlertEmail(target) {
    const to = target.recipientEmail?.trim() ?? '';
    if (!to) {
        return { provider: 'email-skipped', status: 'SENT', externalMessageId: null, errorMessage: 'No recipient email configured' };
    }
    const content = buildSosEmailContent(target);
    const transporter = getSmtpTransporter();
    if (transporter) {
        try {
            const info = await transporter.sendMail({
                from: config.notifications.smtp.from,
                to,
                subject: content.subject,
                text: content.text,
                html: content.html,
            });
            return { provider: 'smtp', status: 'SENT', externalMessageId: info.messageId ?? null };
        }
        catch (err) {
            const msg = err.message;
            console.error(`[SafeCircle SMTP] Failed to send email to ${to}:`, msg);
            throw new Error(`SMTP error: ${msg}`);
        }
    }
    const { apiKey, from } = config.notifications.resend;
    if (apiKey) {
        const res = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ from, to: [to], subject: content.subject, text: content.text, html: content.html }),
        });
        const json = (await res.json().catch(() => ({})));
        if (!res.ok)
            throw new Error(json.message || `Resend email failed (${res.status})`);
        return { provider: 'resend', status: 'SENT', externalMessageId: json.id ?? null };
    }
    const missingMsg = 'SMTP credentials (SMTP_PASS) not configured in server/.env';
    console.warn(`[SafeCircle SMTP] Skipping email to ${to}: ${missingMsg}`);
    return { provider: 'smtp-unconfigured', status: 'FAILED', externalMessageId: null, errorMessage: missingMsg };
}
let vapidConfigured = false;
function ensureVapid() {
    if (vapidConfigured)
        return true;
    const { publicKey, privateKey, subject } = config.notifications.vapid;
    if (publicKey && privateKey) {
        webpush.setVapidDetails(subject, publicKey, privateKey);
        vapidConfigured = true;
        return true;
    }
    return false;
}
let cachedFcmToken = null;
async function getFcmAccessToken() {
    const { projectId, clientEmail, privateKey } = config.notifications.fcm;
    if (!projectId || !clientEmail || !privateKey)
        return null;
    const now = Math.floor(Date.now() / 1000);
    if (cachedFcmToken && cachedFcmToken.exp > now + 60)
        return cachedFcmToken.token;
    const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
    const claim = Buffer.from(JSON.stringify({ iss: clientEmail, scope: 'https://www.googleapis.com/auth/firebase.messaging', aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600 })).toString('base64url');
    const signer = crypto.createSign('RSA-SHA256');
    signer.update(`${header}.${claim}`);
    const assertion = `${header}.${claim}.${signer.sign(privateKey, 'base64url')}`;
    const res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }).toString(),
    });
    const json = (await res.json());
    if (!res.ok || !json.access_token)
        throw new Error('FCM OAuth2 token exchange failed');
    cachedFcmToken = { token: json.access_token, exp: now + (json.expires_in ?? 3500) };
    return json.access_token;
}
async function sendPushToUser(userId, title, body, data) {
    const db = getDb();
    const tokens = db
        .prepare('SELECT id, platform, token, subscription_json FROM push_tokens WHERE user_id = ? AND is_active = 1')
        .all(userId);
    if (tokens.length === 0)
        return { provider: 'websocket', status: 'DELIVERED', externalMessageId: `ws-${uuidv4().slice(0, 8)}` };
    let sentCount = 0;
    let lastId = null;
    const fcmToken = await getFcmAccessToken().catch(() => null);
    const hasVapid = ensureVapid();
    for (const t of tokens) {
        if (t.platform === 'WEB_PUSH' && hasVapid && t.subscription_json) {
            const sub = JSON.parse(t.subscription_json);
            await webpush.sendNotification(sub, JSON.stringify({ title, body, data }));
            sentCount++;
            lastId = `webpush-${t.id.slice(0, 8)}`;
        }
        else if (t.platform.startsWith('FCM_') && fcmToken) {
            const res = await fetch(`https://fcm.googleapis.com/v1/projects/${config.notifications.fcm.projectId}/messages:send`, {
                method: 'POST',
                headers: { Authorization: `Bearer ${fcmToken}`, 'Content-Type': 'application/json' },
                body: JSON.stringify({ message: { token: t.token, notification: { title, body }, data } }),
            });
            if (res.ok) {
                const json = (await res.json());
                lastId = json.name ?? null;
                sentCount++;
            }
        }
    }
    if (sentCount === 0)
        return { provider: 'websocket', status: 'DELIVERED', externalMessageId: `ws-${uuidv4().slice(0, 8)}` };
    return { provider: fcmToken ? 'fcm-v1' : 'web-push', status: 'SENT', externalMessageId: lastId };
}
async function dispatchWithRetry(fn) {
    const maxAttempts = Math.max(1, config.notifications.maxRetries + 1);
    let lastErr = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
        try {
            const result = await fn();
            return { result, attempts: attempt };
        }
        catch (err) {
            lastErr = err;
            if (attempt < maxAttempts)
                await new Promise((r) => setTimeout(r, config.notifications.retryDelayMs * attempt));
        }
    }
    return { attempts: maxAttempts, result: { provider: 'error', status: 'FAILED', errorMessage: lastErr?.message ?? 'Notification delivery failed' } };
}
/**
 * Primary delivery hub:
 *  - Persists every alert durably in `alert_deliveries`
 *  - Immediately pushes real-time WebSocket in-app notification (primary zero-cost channel)
 *  - Dispatches outbound Email via your configured SMTP/Resend mail account whenever recipientEmail is present
 *  - Optionally dispatches SMS/WhatsApp/FCM/Web Push when keys are configured
 */
export function sendAlertNotification(target) {
    const db = getDb();
    const id = uuidv4();
    const now = new Date().toISOString();
    const shouldEmail = target.channel === 'EMAIL' ||
        (target.recipientType === 'CONTACT' && Boolean(target.recipientEmail));
    const isInAppInstant = (target.channel === 'IN_APP' || target.channel === 'PUSH') && !shouldEmail;
    const initialStatus = isInAppInstant || config.notificationProvider === 'local' ? 'DELIVERED' : 'QUEUED';
    db.prepare(`
    INSERT INTO alert_deliveries (
      id, sos_alert_id, recipient_type, recipient_id, recipient_label,
      channel, status, provider, attempts, payload_summary, sent_at, delivered_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(id, target.sosAlertId, target.recipientType, target.recipientId, target.recipientLabel, target.channel, initialStatus, initialStatus === 'DELIVERED' ? 'websocket' : 'pending', initialStatus === 'DELIVERED' ? 1 : 0, target.summary, initialStatus === 'DELIVERED' ? now : null, initialStatus === 'DELIVERED' ? now : null, now);
    // Real-time WebSocket in-app alert (triggers unread badge, drawer, sound & vibration cues)
    realtimeService.broadcast({
        type: 'NOTIFICATION',
        payload: {
            id,
            sosAlertId: target.sosAlertId,
            recipientType: target.recipientType,
            recipientId: target.recipientId,
            recipientLabel: target.recipientLabel,
            channel: target.channel,
            summary: target.summary,
            shareToken: target.shareToken,
            statusLabel: target.statusLabel,
            createdAt: now,
        },
        userIds: target.recipientType === 'USER' || target.recipientType === 'VOLUNTEER' || target.recipientType === 'ADMIN'
            ? [target.recipientId]
            : undefined,
        roles: target.recipientType === 'ADMIN' ? ['ADMIN'] : undefined,
        shareToken: target.recipientType === 'CONTACT' ? target.shareToken : undefined,
    });
    if (config.notificationProvider !== 'local' && (target.channel !== 'IN_APP' || shouldEmail)) {
        void (async () => {
            const { result, attempts } = await dispatchWithRetry(async () => {
                if (target.channel === 'EMAIL' || (target.recipientType === 'CONTACT' && Boolean(target.recipientEmail))) {
                    return sendAlertEmail(target);
                }
                if (target.channel === 'SMS') {
                    return getSmsAdapter().sendSms(target.recipientPhone ?? '', target.summary);
                }
                if (target.channel === 'WHATSAPP') {
                    const sms = getSmsAdapter();
                    return sms.sendWhatsApp ? sms.sendWhatsApp(target.recipientPhone ?? '', target.summary) : sms.sendSms(target.recipientPhone ?? '', target.summary);
                }
                return sendPushToUser(target.recipientId, 'SafeCircle AI Emergency', target.summary, {
                    sosAlertId: target.sosAlertId,
                    shareToken: target.shareToken ?? '',
                });
            });
            const ts = new Date().toISOString();
            try {
                getDb()
                    .prepare(`
            UPDATE alert_deliveries
            SET status = ?, provider = ?, external_message_id = ?, attempts = ?, error_message = ?,
                sent_at = COALESCE(sent_at, ?),
                delivered_at = CASE WHEN ? = 'DELIVERED' THEN COALESCE(delivered_at, ?) ELSE delivered_at END
            WHERE id = ?
          `)
                    .run(result.status, result.provider, result.externalMessageId ?? null, attempts, result.errorMessage ?? null, ts, result.status, ts, id);
            }
            catch {
                // Ignore if DB closed during shutdown
            }
        })();
    }
    return { id, status: initialStatus };
}
export function updateDeliveryStatusByExternalId(externalMessageId, status, errorMessage) {
    const db = getDb();
    const now = new Date().toISOString();
    const res = db
        .prepare(`
      UPDATE alert_deliveries
      SET status = ?,
          error_message = COALESCE(?, error_message),
          delivered_at = CASE WHEN ? = 'DELIVERED' THEN COALESCE(delivered_at, ?) ELSE delivered_at END
      WHERE external_message_id = ?
    `)
        .run(status, errorMessage ?? null, status, now, externalMessageId);
    return Number(res.changes);
}
//# sourceMappingURL=notificationService.js.map