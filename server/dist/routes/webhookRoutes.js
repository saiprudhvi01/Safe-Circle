import crypto from 'node:crypto';
import { Router } from 'express';
import { config } from '../config.js';
import { logAudit } from '../services/auditService.js';
import { updateDeliveryStatusByExternalId } from '../services/notificationService.js';
export const webhookRouter = Router();
/**
 * Validates Twilio X-Twilio-Signature HMAC-SHA1 header when TWILIO_AUTH_TOKEN is configured.
 */
function verifyTwilioSignature(fullUrl, params, sigHeader) {
    const authToken = config.notifications.twilio.authToken;
    if (!authToken)
        return !config.isProduction; // allow unsigned only in local/dev when unconfigured
    if (!sigHeader)
        return false;
    const sortedKeys = Object.keys(params).sort();
    let data = fullUrl;
    for (const k of sortedKeys)
        data += k + (params[k] ?? '');
    const expected = crypto.createHmac('sha1', authToken).update(data).digest('base64');
    const a = Buffer.from(sigHeader);
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}
webhookRouter.post('/twilio/status', (req, res) => {
    const params = (req.body ?? {});
    const sig = req.header('x-twilio-signature');
    const fullUrl = config.notifications.twilio.statusCallbackUrl || `${req.protocol}://${req.get('host')}${req.originalUrl}`;
    if (!verifyTwilioSignature(fullUrl, params, sig)) {
        res.status(403).json({ error: 'Invalid Twilio webhook signature.' });
        return;
    }
    const sid = params.MessageSid || params.SmsSid;
    const rawStatus = (params.MessageStatus || params.SmsStatus || '').toLowerCase();
    if (!sid) {
        res.status(400).json({ error: 'MessageSid required.' });
        return;
    }
    let mapped = 'SENT';
    if (rawStatus === 'delivered' || rawStatus === 'read')
        mapped = 'DELIVERED';
    else if (rawStatus === 'failed' || rawStatus === 'undelivered')
        mapped = 'FAILED';
    else if (rawStatus === 'queued' || rawStatus === 'accepted')
        mapped = 'QUEUED';
    const updated = updateDeliveryStatusByExternalId(sid, mapped, params.ErrorMessage || null);
    logAudit({
        actorRole: 'WEBHOOK',
        action: 'TWILIO_DELIVERY_STATUS',
        entityType: 'alert_delivery',
        entityId: sid,
        details: { rawStatus, mapped, updated },
    });
    res.status(200).json({ ok: true, updated, status: mapped });
});
/**
 * Validates Resend webhook signature (Svix HMAC-SHA256) when RESEND_WEBHOOK_SECRET is configured.
 */
function verifyResendSignature(rawPayload, sigHeader) {
    const secret = config.notifications.resend.webhookSecret;
    if (!secret)
        return !config.isProduction;
    if (!sigHeader)
        return false;
    const expected = crypto.createHmac('sha256', secret).update(rawPayload).digest('hex');
    const a = Buffer.from(sigHeader.replace(/^sha256=/, ''));
    const b = Buffer.from(expected);
    return a.length === b.length && crypto.timingSafeEqual(a, b);
}
webhookRouter.post('/resend', (req, res) => {
    const sig = req.header('x-resend-signature') || req.header('svix-signature');
    const raw = JSON.stringify(req.body ?? {});
    if (!verifyResendSignature(raw, sig)) {
        res.status(403).json({ error: 'Invalid Resend webhook signature.' });
        return;
    }
    const body = (req.body ?? {});
    const emailId = body.data?.email_id;
    if (!emailId) {
        res.status(400).json({ error: 'data.email_id required.' });
        return;
    }
    let mapped = 'SENT';
    if (body.type === 'email.delivered')
        mapped = 'DELIVERED';
    else if (body.type === 'email.bounced' || body.type === 'email.delivery_delayed')
        mapped = 'FAILED';
    const updated = updateDeliveryStatusByExternalId(emailId, mapped, body.data?.reason || null);
    logAudit({
        actorRole: 'WEBHOOK',
        action: 'RESEND_DELIVERY_STATUS',
        entityType: 'alert_delivery',
        entityId: emailId,
        details: { eventType: body.type, mapped, updated },
    });
    res.status(200).json({ ok: true, updated, status: mapped });
});
//# sourceMappingURL=webhookRoutes.js.map