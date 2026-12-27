import { Router } from 'express';
import { z } from 'zod';
import { getDb } from '../db/index.js';
import { requireAuth } from '../middleware/auth.js';
import { assessPointRisk, computeSafeRoutes, findNearbyEmergencyPlaces, listRiskZones, reverseGeocode, searchDestinations, } from '../services/routingService.js';
import { estimateEtaMinutes, haversineKm } from '../utils/geo.js';
import { config } from '../config.js';
export const locationRouter = Router();
locationRouter.get('/risk-zones', (_req, res) => {
    res.json({ zones: listRiskZones(), region: config.defaultRegion });
});
/**
 * Top 3 Nearest Police Stations & Top 3 Nearest Hospitals computed live from
 * OpenStreetMap Overpass API around the caller's actual GPS coordinates.
 */
locationRouter.get('/nearby-emergency-places', async (req, res) => {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        res.status(400).json({ error: 'Valid live lat and lng query parameters are required.' });
        return;
    }
    const result = await findNearbyEmergencyPlaces(lat, lng);
    res.json(result);
});
/**
 * Rapido-style nearest verified AVAILABLE volunteers ranked by shortest Haversine distance.
 * Personal contact details are strictly excluded before dispatch acceptance.
 */
locationRouter.get('/nearby-volunteers', requireAuth, (req, res) => {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    const radiusKm = Math.min(100, Math.max(1, Number(req.query.radiusKm ?? 25)));
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        res.status(400).json({ error: 'Valid lat and lng required.' });
        return;
    }
    const db = getDb();
    const rows = db
        .prepare(`
      SELECT u.id, u.full_name, u.last_lat, u.last_lng, u.last_location_at,
             vp.service_types_json, vp.rating, vp.completed_assists
      FROM users u
      JOIN volunteer_profiles vp ON vp.user_id = u.id
      WHERE u.role = 'VOLUNTEER' AND u.status = 'ACTIVE'
        AND vp.verification_status = 'APPROVED' AND vp.availability = 'AVAILABLE'
        AND u.last_lat IS NOT NULL AND u.last_lng IS NOT NULL
    `)
        .all();
    const nearby = rows
        .map((v) => {
        const distanceKm = Number(haversineKm(lat, lng, v.last_lat, v.last_lng).toFixed(2));
        const firstName = v.full_name.split(' ')[0];
        return {
            id: v.id,
            displayName: firstName,
            lat: v.last_lat,
            lng: v.last_lng,
            lastLocationAt: v.last_location_at,
            distanceKm,
            etaMinutes: estimateEtaMinutes(distanceKm, 'vehicle'),
            serviceTypes: JSON.parse(v.service_types_json || '[]'),
            rating: v.rating ?? 5.0,
            completedAssists: v.completed_assists ?? 0,
        };
    })
        .filter((v) => v.distanceKm <= radiusKm)
        .sort((a, b) => a.distanceKm - b.distanceKm)
        .slice(0, 12);
    res.json({ volunteers: nearby });
});
locationRouter.get('/destinations', async (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const destinations = await searchDestinations(q);
    res.json({ destinations });
});
locationRouter.get('/reverse', async (req, res) => {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
        res.status(400).json({ error: 'Valid lat and lng required.' });
        return;
    }
    const result = await reverseGeocode(lat, lng);
    res.json(result);
});
locationRouter.get('/risk-assessment', (req, res) => {
    const lat = Number(req.query.lat ?? config.defaultRegion.centerLat);
    const lng = Number(req.query.lng ?? config.defaultRegion.centerLng);
    const hour = req.query.hour !== undefined ? Number(req.query.hour) : undefined;
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
        res.status(400).json({ error: 'Valid lat and lng required.' });
        return;
    }
    res.json(assessPointRisk(lat, lng, hour));
});
const safeRouteSchema = z.object({
    origin: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }),
    destination: z.object({ lat: z.number().min(-90).max(90), lng: z.number().min(-180).max(180) }),
    mode: z.enum(['walking', 'vehicle']).default('walking'),
    hour: z.number().int().min(0).max(23).optional(),
});
locationRouter.post('/safe-routes', requireAuth, async (req, res) => {
    const parsed = safeRouteSchema.safeParse(req.body);
    if (!parsed.success) {
        res.status(400).json({ error: 'Invalid route request', details: parsed.error.flatten() });
        return;
    }
    const groqOverride = {
        apiKey: req.header('x-groq-api-key')?.trim() || undefined,
        model: req.header('x-groq-model')?.trim() || undefined,
    };
    const result = await computeSafeRoutes(parsed.data.origin, parsed.data.destination, {
        mode: parsed.data.mode,
        hour: parsed.data.hour,
        groqOverride,
    });
    res.json(result);
});
//# sourceMappingURL=locationRoutes.js.map