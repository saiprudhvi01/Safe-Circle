import assert from 'node:assert/strict';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.js';
import { assertProductionSecurityConfig } from '../src/config.js';
import { resetDbForTesting } from '../src/db/index.js';
import { SCHEMA_SQL } from '../src/db/schema.js';
import { seedDatabase } from '../src/db/seed.js';
import { audioDetectionService, fallDetectionService } from '../src/services/aiDetectionService.js';
import { realtimeService } from '../src/services/realtimeService.js';
import { redisService } from '../src/services/redisService.js';
import { canTransitionDispatch, canTransitionIncident, canTransitionSos } from '../src/services/stateMachines.js';
import { createSignedDocUrl, verifySignedDocToken } from '../src/services/storageService.js';
import { validateMagicBytes } from '../src/utils/fileValidation.js';

let server: http.Server;
let baseUrl: string;
let wsBaseUrl: string;

async function jsonReq(path: string, opts: RequestInit = {}) {
  const res = await fetch(`${baseUrl}${path}`, {
    ...opts,
    headers: { 'Content-Type': 'application/json', ...(opts.headers ?? {}) },
  });
  const data = await res.json();
  return { status: res.status, data };
}

async function loginAs(email: string, password: string): Promise<string> {
  const res = await jsonReq('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ identifier: email, password }),
  });
  assert.equal(res.status, 200, `Login failed for ${email}`);
  return res.data.accessToken as string;
}

before(async () => {
  redisService.resetMemoryCooldowns();
  const memDb = new DatabaseSync(':memory:');
  memDb.exec(SCHEMA_SQL);
  resetDbForTesting(memDb);
  seedDatabase({ force: false });

  const app = createApp();
  server = http.createServer(app);
  realtimeService.attach(server);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;
  wsBaseUrl = `ws://127.0.0.1:${addr.port}/ws`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

describe('Security Hardening Guards', () => {
  it('refuses production startup with default dev secrets and allows strong secrets', () => {
    assert.throws(() => assertProductionSecurityConfig({ nodeEnv: 'production' }), /Refusing to start in production/);
    assert.doesNotThrow(() =>
      assertProductionSecurityConfig({
        nodeEnv: 'production',
        jwtAccessSecret: 'a'.repeat(40),
        jwtRefreshSecret: 'b'.repeat(40),
        signedUrlSecret: 'c'.repeat(32),
      })
    );
  });

  it('validates real file magic bytes and blocks spoofed uploads', () => {
    const pngBuf = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const pdfBuf = Buffer.from('%PDF-1.7 test content');
    const spoofedBuf = Buffer.from('not really a png file');
    const svgBuf = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>');

    assert.equal(validateMagicBytes(pngBuf).valid, true);
    assert.equal(validateMagicBytes(pdfBuf).detectedMime, 'application/pdf');
    assert.equal(validateMagicBytes(spoofedBuf).valid, false);
    assert.equal(validateMagicBytes(svgBuf, { allowSvgInDev: false }).valid, false);
    assert.equal(validateMagicBytes(svgBuf, { allowSvgInDev: true }).detectedMime, 'image/svg+xml');
  });

  it('rejects unauthenticated WebSocket connections with close code 4001', async () => {
    const closeCode = await new Promise<number>((resolve, reject) => {
      const ws = new WebSocket(wsBaseUrl);
      ws.on('close', (code) => resolve(code));
      ws.on('error', reject);
    });
    assert.equal(closeCode, 4001);

    // Valid shareToken connects cleanly
    const connected = await new Promise<boolean>((resolve) => {
      const ws = new WebSocket(`${wsBaseUrl}?shareToken=track-arjun-live-demo`);
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'CONNECTED') {
          ws.close();
          resolve(true);
        }
      });
      ws.on('close', () => resolve(false));
    });
    assert.equal(connected, true);
  });
});

describe('State Machines', () => {
  it('validates SOS, dispatch, and incident lifecycle transitions', () => {
    assert.equal(canTransitionSos('TRIGGERED', 'NOTIFIED'), true);
    assert.equal(canTransitionSos('ACCEPTED', 'EN_ROUTE'), true);
    assert.equal(canTransitionSos('ON_SCENE', 'SAFE_CONFIRMED'), true);
    assert.equal(canTransitionSos('CANCELLED', 'EN_ROUTE'), false);
    assert.equal(canTransitionDispatch('NOTIFIED', 'ACCEPTED'), true);
    assert.equal(canTransitionDispatch('COMPLETED', 'ACCEPTED'), false);
    assert.equal(canTransitionIncident('OPEN', 'IN_PROGRESS'), true);
    assert.equal(canTransitionIncident('OPEN', 'FALSE_ALARM'), true);
  });
});

describe('AI Detection Pipelines & Server Cooldown', () => {
  it('detects wake phrases, screams, and falls vs normal activity', () => {
    assert.equal(audioDetectionService.analyze({ transcript: 'Help me please!' }).shouldEscalate, true);
    assert.equal(audioDetectionService.analyze({ transcript: 'This is an emergency' }).shouldEscalate, true);
    assert.equal(audioDetectionService.analyze({ rmsEnergy: 0.9, peakFrequencyHz: 2400, zeroCrossingRate: 0.35 }).eventType, 'SCREAM');
    assert.equal(audioDetectionService.analyze({ rmsEnergy: 0.15, peakFrequencyHz: 350, zeroCrossingRate: 0.05 }).shouldEscalate, false);
    assert.equal(fallDetectionService.analyze({ peakG: 3.8, minG: 0.3, postImpactImmobilitySec: 5.0, gyroPeakRadS: 5.1 }).shouldEscalate, true);
    assert.equal(fallDetectionService.analyze({ preset: 'WALKING' }).shouldEscalate, false);
    assert.equal(fallDetectionService.analyze({ preset: 'PHONE_DROP' }).shouldEscalate, false);
  });

  it('enforces server-side AI cooldown (429) on rapid non-preset requests', async () => {
    redisService.resetMemoryCooldowns();
    const mayaToken = await loginAs('maya@safecircle.ai', 'User@1234');
    const first = await jsonReq('/api/ai/audio/analyze', {
      method: 'POST',
      headers: { Authorization: `Bearer ${mayaToken}` },
      body: JSON.stringify({ rmsEnergy: 0.9, peakFrequencyHz: 2400, zeroCrossingRate: 0.35 }),
    });
    const second = await jsonReq('/api/ai/audio/analyze', {
      method: 'POST',
      headers: { Authorization: `Bearer ${mayaToken}` },
      body: JSON.stringify({ rmsEnergy: 0.9, peakFrequencyHz: 2400, zeroCrossingRate: 0.35 }),
    });
    assert.equal(first.status, 200);
    assert.equal(second.status, 429);
  });
});

describe('Signed KYC Document URLs', () => {
  it('accepts valid signed token and rejects tampered or expired tokens', () => {
    const url = createSignedDocUrl('test-id.svg', 300);
    const parsed = new URL(url, 'http://localhost');
    const exp = Number(parsed.searchParams.get('exp'));
    const sig = parsed.searchParams.get('sig')!;

    assert.equal(verifySignedDocToken('test-id.svg', exp, sig), true);
    assert.equal(verifySignedDocToken('other-id.svg', exp, sig), false);
    assert.equal(verifySignedDocToken('test-id.svg', exp - 1000, sig), false);
  });
});

describe('India Region, Push Subscribe, Webhooks & Core SOS Workflows', () => {
  it('serves India-localized risk zones and reverse geocoding endpoint', async () => {
    const zonesRes = await jsonReq('/api/location/risk-zones');
    assert.equal(zonesRes.status, 200);
    assert.equal(zonesRes.data.region.country, 'IN');
    assert.ok(zonesRes.data.zones.some((z: { name: string }) => z.name.includes('Old City') || z.name.includes('Vijayawada')));

    const revRes = await jsonReq('/api/location/reverse?lat=17.4126&lng=78.4483');
    assert.equal(revRes.status, 200);
    assert.ok(typeof revRes.data.addressLabel === 'string' && revRes.data.addressLabel.length > 3);
  });

  it('persists push subscriptions and handles Twilio/Resend webhook callbacks', async () => {
    const mayaToken = await loginAs('maya@safecircle.ai', 'User@1234');
    const subRes = await jsonReq('/api/user/push-subscribe', {
      method: 'POST',
      headers: { Authorization: `Bearer ${mayaToken}` },
      body: JSON.stringify({
        platform: 'FCM_ANDROID',
        token: 'fcm-demo-token-1234567890',
        deviceLabel: 'Pixel 8 Test',
      }),
    });
    assert.equal(subRes.status, 201);

    const twilioRes = await jsonReq('/api/webhooks/twilio/status', {
      method: 'POST',
      body: JSON.stringify({ MessageSid: 'SM-nonexistent-test', MessageStatus: 'delivered' }),
    });
    assert.equal(twilioRes.status, 200);
    assert.equal(twilioRes.data.status, 'DELIVERED');

    const resendRes = await jsonReq('/api/webhooks/resend', {
      method: 'POST',
      body: JSON.stringify({ type: 'email.delivered', data: { email_id: 're-nonexistent-test' } }),
    });
    assert.equal(resendRes.status, 200);
    assert.equal(resendRes.data.status, 'DELIVERED');
  });

  it('supports idempotent SOS creation and race-safe volunteer claim', async () => {
    const mayaToken = await loginAs('maya@safecircle.ai', 'User@1234');
    const elenaToken = await loginAs('elena@safecircle.ai', 'Volunteer@1234');
    const marcusToken = await loginAs('marcus@safecircle.ai', 'Volunteer@1234');

    const key = 'test-idemp-key-india-001';
    const r1 = await jsonReq('/api/sos/trigger', {
      method: 'POST',
      headers: { Authorization: `Bearer ${mayaToken}` },
      body: JSON.stringify({ clientIdempotencyKey: key, triggerType: 'ONE_TAP', latitude: 17.4126, longitude: 78.4483 }),
    });
    const r2 = await jsonReq('/api/sos/trigger', {
      method: 'POST',
      headers: { Authorization: `Bearer ${mayaToken}` },
      body: JSON.stringify({ clientIdempotencyKey: key, triggerType: 'ONE_TAP', latitude: 17.4126, longitude: 78.4483 }),
    });
    assert.equal(r1.status, 201);
    assert.equal(r2.status, 200);
    assert.equal(r1.data.sos.id, r2.data.sos.id);

    const sosId = r1.data.sos.id;
    const [a1, a2] = await Promise.all([
      jsonReq(`/api/volunteer/requests/${sosId}/accept`, { method: 'POST', headers: { Authorization: `Bearer ${elenaToken}` } }),
      jsonReq(`/api/volunteer/requests/${sosId}/accept`, { method: 'POST', headers: { Authorization: `Bearer ${marcusToken}` } }),
    ]);
    assert.deepEqual([a1.status, a2.status].sort(), [200, 409]);

    const safeRes = await jsonReq(`/api/sos/${sosId}/safe`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${mayaToken}` },
      body: JSON.stringify({ note: 'Safe in Hyderabad' }),
    });
    assert.equal(safeRes.status, 200);
    assert.equal(safeRes.data.sos.status, 'SAFE_CONFIRMED');
  });

  it('blocks unverified volunteers from dispatch until admin approves', async () => {
    const priyaToken = await loginAs('priya@safecircle.ai', 'Volunteer@1234');
    const adminToken = await loginAs('admin@safecircle.ai', 'Admin@1234');

    const availFail = await jsonReq('/api/volunteer/availability', {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${priyaToken}` },
      body: JSON.stringify({ availability: 'AVAILABLE' }),
    });
    assert.equal(availFail.status, 403);

    const approveRes = await jsonReq('/api/admin/volunteers/vol-priya-1/verify', {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ decision: 'APPROVED' }),
    });
    assert.equal(approveRes.status, 200);

    const availOk = await jsonReq('/api/volunteer/availability', {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${priyaToken}` },
      body: JSON.stringify({ availability: 'AVAILABLE' }),
    });
    assert.equal(availOk.status, 200);
  });

  it('validates cancel PIN, Groq incident briefing endpoint, and enforces RBAC', async () => {
    const mayaToken = await loginAs('maya@safecircle.ai', 'User@1234');
    const adminToken = await loginAs('admin@safecircle.ai', 'Admin@1234');
    const trig = await jsonReq('/api/sos/trigger', {
      method: 'POST',
      headers: { Authorization: `Bearer ${mayaToken}` },
      body: JSON.stringify({ triggerType: 'FALL_DETECTED', latitude: 17.4126, longitude: 78.4483, isAutoTriggered: true }),
    });
    const sosId = trig.data.sos.id;
    const incId = trig.data.sos.incident.id;

    const wrong = await jsonReq(`/api/sos/${sosId}/cancel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${mayaToken}` },
      body: JSON.stringify({ pin: '9999', reason: 'test' }),
    });
    assert.equal(wrong.status, 403);

    const ok = await jsonReq(`/api/sos/${sosId}/cancel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${mayaToken}` },
      body: JSON.stringify({ pin: '1234', reason: 'Accidental drop', isFalseAlarm: true }),
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.data.sos.incident.status, 'FALSE_ALARM');

    // In-app notification inbox & read tracking
    const notifRes = await jsonReq('/api/user/notifications', { headers: { Authorization: `Bearer ${adminToken}` } });
    assert.equal(notifRes.status, 200);
    assert.ok(Array.isArray(notifRes.data.notifications));
    const readRes = await jsonReq('/api/user/notifications/read', { method: 'POST', headers: { Authorization: `Bearer ${adminToken}` }, body: '{}' });
    assert.equal(readRes.status, 200);

    // Nearest volunteers + volunteer location streaming + dossier unlock after accept
    const elenaToken = await loginAs('elena@safecircle.ai', 'Volunteer@1234');
    const locRes = await jsonReq('/api/volunteer/location', {
      method: 'POST',
      headers: { Authorization: `Bearer ${elenaToken}` },
      body: JSON.stringify({ lat: 17.4202, lng: 78.4561, accuracy: 8 }),
    });
    assert.equal(locRes.status, 200);

    const nearVols = await jsonReq('/api/location/nearby-volunteers?lat=17.4126&lng=78.4483&radiusKm=30', {
      headers: { Authorization: `Bearer ${mayaToken}` },
    });
    assert.equal(nearVols.status, 200);
    assert.ok(nearVols.data.volunteers.length >= 1);

    // First-run setup-status returns hasAdmin: true after seed
    const setupRes = await jsonReq('/api/auth/setup-status');
    assert.equal(setupRes.status, 200);
    assert.equal(setupRes.data.hasAdmin, true);

    // Check Top 3 Nearby Hospitals & Police endpoint parameter validation
    const badPlaces = await jsonReq('/api/location/nearby-emergency-places?lat=abc&lng=def');
    assert.equal(badPlaces.status, 400);

    const briefingRes = await jsonReq(`/api/admin/incidents/${incId}/summary`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(briefingRes.status, 200);
    assert.ok(typeof briefingRes.data.summary.headline === 'string');
    assert.ok(typeof briefingRes.data.engine === 'string');

    const forbidden = await jsonReq('/api/admin/kpis', { headers: { Authorization: `Bearer ${mayaToken}` } });
    assert.equal(forbidden.status, 403);
  });
});
