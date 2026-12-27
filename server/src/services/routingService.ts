import { config } from '../config.js';
import { getDb } from '../db/index.js';
import type { RiskFactor, RiskLevel, RouteCandidate } from '../types/domain.js';
import { estimateEtaMinutes, haversineKm } from '../utils/geo.js';
import { routeOptimizer, spatialRiskEngine } from './engines.js';
import { groqService, type GroqKeyOverride } from './groqService.js';

export interface RiskZoneRow {
  id: string;
  name: string;
  center_lat: number;
  center_lng: number;
  radius_meters: number;
  risk_level: RiskLevel;
  base_score: number;
  lighting_score: number;
  incident_density: number;
  description: string;
}

export interface DestinationPlace {
  id: string;
  name: string;
  address: string;
  category: string;
  lat: number;
  lng: number;
}

// Curated India safe hubs & transit landmarks (Hyderabad & Vijayawada)
export const REGIONAL_DESTINATIONS: DestinationPlace[] = [
  { id: 'dst-1', name: 'Panjagutta Metro Station', address: 'Panjagutta, Hyderabad, Telangana', category: 'Transit', lat: 17.4256, lng: 78.4508 },
  { id: 'dst-2', name: 'Jubilee Hills Check Post', address: 'Road No. 36, Jubilee Hills, Hyderabad', category: 'Safe Hub', lat: 17.4319, lng: 78.4092 },
  { id: 'dst-3', name: 'Apollo Hospitals Jubilee Hills', address: 'Film Nagar, Hyderabad, Telangana', category: 'Hospital', lat: 17.4156, lng: 78.4126 },
  { id: 'dst-4', name: 'Yashoda Hospital Somajiguda', address: 'Raj Bhavan Rd, Hyderabad, Telangana', category: 'Hospital', lat: 17.4243, lng: 78.4567 },
  { id: 'dst-5', name: 'Banjara Hills Police Station', address: 'Road No. 12, Banjara Hills, Hyderabad', category: 'Police', lat: 17.4094, lng: 78.4396 },
  { id: 'dst-6', name: 'Necklace Road Tank Bund', address: 'Hussain Sagar, Hyderabad, Telangana', category: 'Waterfront', lat: 17.4239, lng: 78.4738 },
  { id: 'dst-7', name: 'Vijayawada Junction Railway Station', address: 'Gandhi Nagar, Vijayawada, AP', category: 'Transit', lat: 16.5186, lng: 80.6199 },
  { id: 'dst-8', name: 'Benz Circle Safe Hub', address: 'MG Road, Vijayawada, Andhra Pradesh', category: 'Safe Hub', lat: 16.4971, lng: 80.6532 },
];

export function listRiskZones(): RiskZoneRow[] {
  const db = getDb();
  return db.prepare('SELECT * FROM risk_zones ORDER BY base_score DESC').all() as unknown as RiskZoneRow[];
}

export interface EmergencyPlace {
  id: string;
  name: string;
  category: 'POLICE' | 'HOSPITAL';
  address: string;
  phone: string | null;
  lat: number;
  lng: number;
  distanceKm: number;
  etaMinutes: number;
}

/**
 * Fetches Top 3 Nearest Police Stations and Top 3 Nearest Hospitals around the caller's
 * live GPS coordinates using OpenStreetMap Overpass API (works worldwide — never returns
 * hardcoded Hyderabad entries when located in another city).
 */
export async function findNearbyEmergencyPlaces(
  lat: number,
  lng: number
): Promise<{ police: EmergencyPlace[]; hospitals: EmergencyPlace[]; source: string }> {
  const queryPlaces = async (amenity: 'police' | 'hospital', radiusMeters: number) => {
    const overpassQuery = `[out:json][timeout:12];(node["amenity"="${amenity}"](around:${radiusMeters},${lat},${lng});way["amenity"="${amenity}"](around:${radiusMeters},${lat},${lng}););out center 20;`;
    const res = await fetch('https://overpass-api.de/api/interpreter', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'User-Agent': config.geocoding.nominatimUserAgent,
      },
      body: `data=${encodeURIComponent(overpassQuery)}`,
      signal: AbortSignal.timeout(10000),
    });
    if (!res.ok) return [] as EmergencyPlace[];
    const json = (await res.json()) as {
      elements?: Array<{
        id: number;
        lat?: number;
        lon?: number;
        center?: { lat: number; lon: number };
        tags?: Record<string, string>;
      }>;
    };

    const mapped: EmergencyPlace[] = [];
    const seenNames = new Set<string>();
    for (const el of json.elements ?? []) {
      const pLat = el.lat ?? el.center?.lat;
      const pLng = el.lon ?? el.center?.lon;
      if (pLat === undefined || pLng === undefined) continue;
      const tags = el.tags ?? {};
      const name = tags.name || tags['name:en'] || (amenity === 'police' ? 'Police Station' : 'Hospital');
      const normKey = `${name.toLowerCase()}-${pLat.toFixed(3)}-${pLng.toFixed(3)}`;
      if (seenNames.has(normKey)) continue;
      seenNames.add(normKey);

      const addrParts = [tags['addr:street'], tags['addr:suburb'], tags['addr:city']].filter(Boolean);
      const distanceKm = Number(haversineKm(lat, lng, pLat, pLng).toFixed(2));
      mapped.push({
        id: `${amenity}-${el.id}`,
        name,
        category: amenity === 'police' ? 'POLICE' : 'HOSPITAL',
        address: addrParts.length > 0 ? addrParts.join(', ') : `${pLat.toFixed(4)}, ${pLng.toFixed(4)}`,
        phone: tags.phone || tags['contact:phone'] || tags.emergency_phone || null,
        lat: pLat,
        lng: pLng,
        distanceKm,
        etaMinutes: estimateEtaMinutes(distanceKm, 'vehicle'),
      });
    }

    return mapped.sort((a, b) => a.distanceKm - b.distanceKm).slice(0, 3);
  };

  try {
    const [police10, hosp10] = await Promise.all([
      queryPlaces('police', 10000),
      queryPlaces('hospital', 10000),
    ]);
    const police = police10.length > 0 ? police10 : await queryPlaces('police', 25000);
    const hospitals = hosp10.length > 0 ? hosp10 : await queryPlaces('hospital', 25000);
    return { police, hospitals, source: 'openstreetmap-overpass' };
  } catch {
    return { police: [], hospitals: [], source: 'overpass-unavailable' };
  }
}

export async function searchDestinations(query: string): Promise<DestinationPlace[]> {
  const q = query.trim();
  if (!q) return [];

  const regionalMatches = REGIONAL_DESTINATIONS.filter(
    (d) =>
      d.name.toLowerCase().includes(q.toLowerCase()) ||
      d.address.toLowerCase().includes(q.toLowerCase()) ||
      d.category.toLowerCase().includes(q.toLowerCase())
  );

  try {
    if (config.geocoding.locationIqApiKey) {
      const url = new URL('https://us1.locationiq.com/v1/autocomplete');
      url.searchParams.set('key', config.geocoding.locationIqApiKey);
      url.searchParams.set('q', q);
      url.searchParams.set('limit', '6');
      url.searchParams.set('countrycodes', config.defaultRegion.country.toLowerCase());
      const res = await fetch(url, { signal: AbortSignal.timeout(4000) });
      if (res.ok) {
        const items = (await res.json()) as Array<{ place_id: string; display_place?: string; display_name: string; lat: string; lon: string; type?: string }>;
        if (items.length > 0) {
          return items.map((i) => ({
            id: `liq-${i.place_id}`,
            name: i.display_place || i.display_name.split(',')[0],
            address: i.display_name,
            category: i.type || 'Place',
            lat: Number(i.lat),
            lng: Number(i.lon),
          }));
        }
      }
    } else if (config.geocoding.provider === 'nominatim') {
      const url = new URL(`${config.geocoding.nominatimBaseUrl}/search`);
      url.searchParams.set('q', q);
      url.searchParams.set('format', 'jsonv2');
      url.searchParams.set('limit', '6');
      url.searchParams.set('countrycodes', config.defaultRegion.country.toLowerCase());
      const res = await fetch(url, {
        headers: { 'User-Agent': config.geocoding.nominatimUserAgent },
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        const items = (await res.json()) as Array<{ place_id: number; name?: string; display_name: string; lat: string; lon: string; type?: string }>;
        if (items.length > 0) {
          return items.map((i) => ({
            id: `nom-${i.place_id}`,
            name: i.name || i.display_name.split(',')[0],
            address: i.display_name,
            category: i.type || 'Place',
            lat: Number(i.lat),
            lng: Number(i.lon),
          }));
        }
      }
    }
  } catch {
    // Serve curated regional gazetteer when external geocoding is unreachable
  }

  return regionalMatches;
}

export async function reverseGeocode(lat: number, lng: number): Promise<{ addressLabel: string; provider: string }> {
  try {
    if (config.geocoding.locationIqApiKey) {
      const url = new URL('https://us1.locationiq.com/v1/reverse');
      url.searchParams.set('key', config.geocoding.locationIqApiKey);
      url.searchParams.set('lat', String(lat));
      url.searchParams.set('lon', String(lng));
      url.searchParams.set('format', 'json');
      const res = await fetch(url, { signal: AbortSignal.timeout(3500) });
      if (res.ok) {
        const data = (await res.json()) as { display_name?: string };
        if (data.display_name) return { addressLabel: data.display_name, provider: 'locationiq' };
      }
    } else if (config.geocoding.provider === 'nominatim') {
      const url = new URL(`${config.geocoding.nominatimBaseUrl}/reverse`);
      url.searchParams.set('lat', String(lat));
      url.searchParams.set('lon', String(lng));
      url.searchParams.set('format', 'jsonv2');
      const res = await fetch(url, {
        headers: { 'User-Agent': config.geocoding.nominatimUserAgent },
        signal: AbortSignal.timeout(3500),
      });
      if (res.ok) {
        const data = (await res.json()) as { display_name?: string };
        if (data.display_name) return { addressLabel: data.display_name, provider: 'nominatim' };
      }
    }
  } catch {
    // Continue to coordinate label formatting below
  }

  return {
    addressLabel: `${config.defaultRegion.cityLabel} (${lat.toFixed(4)}, ${lng.toFixed(4)})`,
    provider: 'coordinate-formatter',
  };
}

export function assessPointRisk(lat: number, lng: number, hourOfDay?: number): {
  riskScore: number;
  routeIndex: number;
  riskLevel: RiskLevel;
  algorithmVersion: string;
  nearestZone: RiskZoneRow | null;
  factors: RiskFactor[];
} {
  const zones = listRiskZones();
  const hour = hourOfDay ?? new Date().getHours();

  let zoneScore = 18;
  let nearestZone: RiskZoneRow | null = null;
  let minDist = Infinity;

  for (const zone of zones) {
    const dKm = haversineKm(lat, lng, zone.center_lat, zone.center_lng);
    const radiusKm = zone.radius_meters / 1000;
    if (dKm < minDist) {
      minDist = dKm;
      nearestZone = zone;
    }
    if (dKm <= radiusKm * 1.4) {
      const influence = Math.max(0.25, 1 - dKm / (radiusKm * 1.6));
      zoneScore = Math.max(zoneScore, zone.base_score * influence);
    }
  }

  const db = getDb();
  const recentAlerts = db.prepare(`SELECT latitude, longitude FROM sos_alerts WHERE status != 'CANCELLED'`).all() as Array<{
    latitude: number;
    longitude: number;
  }>;
  const nearbyIncidentCount = recentAlerts.filter((a) => haversineKm(lat, lng, a.latitude, a.longitude) <= 1.0).length;

  const indexResult = spatialRiskEngine.computeIndex({
    zoneScore,
    nearestZoneName: nearestZone?.name ?? null,
    nearestZoneDescription: nearestZone?.description ?? null,
    hourOfDay: hour,
    nearbyIncidentCount,
  });

  return {
    riskScore: indexResult.routeIndex,
    routeIndex: indexResult.routeIndex,
    riskLevel: indexResult.riskLevel,
    algorithmVersion: indexResult.algorithmVersion,
    nearestZone,
    factors: indexResult.factors,
  };
}

function buildHighRiskAvoidPolygons(): { type: 'MultiPolygon'; coordinates: number[][][][] } | null {
  const highZones = listRiskZones().filter((z) => z.risk_level === 'HIGH');
  if (highZones.length === 0) return null;

  const polygons: number[][][][] = highZones.map((z) => {
    const ring: number[][] = [];
    const sides = 8;
    const latDelta = z.radius_meters / 111_320;
    const lngDelta = z.radius_meters / (111_320 * Math.cos((z.center_lat * Math.PI) / 180));
    for (let i = 0; i <= sides; i++) {
      const angle = ((i % sides) / sides) * Math.PI * 2;
      ring.push([
        Number((z.center_lng + Math.cos(angle) * lngDelta).toFixed(6)),
        Number((z.center_lat + Math.sin(angle) * latDelta).toFixed(6)),
      ]);
    }
    return [ring];
  });

  return { type: 'MultiPolygon', coordinates: polygons };
}

function polylineDistanceKm(pts: Array<{ lat: number; lng: number }>): number {
  let total = 0;
  for (let i = 1; i < pts.length; i++) {
    total += haversineKm(pts[i - 1].lat, pts[i - 1].lng, pts[i].lat, pts[i].lng);
  }
  return Math.max(0.2, Number(total.toFixed(2)));
}

function evaluateRouteRisk(pts: Array<{ lat: number; lng: number }>, hour?: number): {
  routeIndex: number;
  riskLevel: RiskLevel;
  nearestZoneName: string | null;
  factors: RiskFactor[];
} {
  let maxScore = 0;
  let sumScore = 0;
  let worstFactors: RiskFactor[] = [];
  let nearestZoneName: string | null = null;

  for (const pt of pts) {
    const res = assessPointRisk(pt.lat, pt.lng, hour);
    sumScore += res.routeIndex;
    if (res.routeIndex > maxScore) {
      maxScore = res.routeIndex;
      worstFactors = res.factors;
      nearestZoneName = res.nearestZone?.name ?? null;
    }
  }

  const avg = sumScore / pts.length;
  const routeIndex = Math.round(avg * 0.55 + maxScore * 0.45);
  return { routeIndex, riskLevel: spatialRiskEngine.scoreToLevel(routeIndex), nearestZoneName, factors: worstFactors };
}

function buildBaselineAdvisories(level: RiskLevel, hour: number): string[] {
  const isNight = hour >= 20 || hour < 6;
  const recs: string[] = [];
  if (level === 'HIGH') {
    recs.push('Prioritize the lowest-exposure bypass corridor around elevated-risk zones.');
    recs.push('Keep Voice SOS monitoring armed before departing.');
    recs.push('Share live trip telemetry with your primary emergency contact.');
  } else if (level === 'MEDIUM') {
    recs.push('Stay on primary arterial corridors with active storefronts and CCTV.');
    recs.push('Keep live location sharing enabled during transit.');
  } else {
    recs.push('Corridor avoids flagged high-risk zones and tracks lower-incident streets.');
    recs.push('SafeCircle telemetry monitoring remains armed in standby.');
  }
  if (isNight) {
    recs.push('Nocturnal advisory: maintain full situational awareness at major junctions.');
  }
  return recs;
}

async function fetchOrsRoute(
  origin: { lat: number; lng: number },
  dest: { lat: number; lng: number },
  mode: 'walking' | 'vehicle',
  avoidPolygons: { type: 'MultiPolygon'; coordinates: number[][][][] } | null
): Promise<{ waypoints: Array<{ lat: number; lng: number }>; distanceKm: number; etaMinutes: number } | null> {
  if (!config.routing.orsApiKey) return null;
  const profile = mode === 'walking' ? 'foot-walking' : 'driving-car';
  const body: Record<string, unknown> = {
    coordinates: [
      [origin.lng, origin.lat],
      [dest.lng, dest.lat],
    ],
  };
  if (avoidPolygons) body.options = { avoid_polygons: avoidPolygons };

  const res = await fetch(`${config.routing.orsBaseUrl}/v2/directions/${profile}/geojson`, {
    method: 'POST',
    headers: { Authorization: config.routing.orsApiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(6000),
  });
  if (!res.ok) return null;
  const data = (await res.json()) as {
    features?: Array<{ geometry: { coordinates: number[][] }; properties: { summary: { distance: number; duration: number } } }>;
  };
  const feat = data.features?.[0];
  if (!feat) return null;
  return {
    waypoints: feat.geometry.coordinates.map(([lng, lat]) => ({ lat, lng })),
    distanceKm: Number((feat.properties.summary.distance / 1000).toFixed(2)),
    etaMinutes: Math.max(1, Math.round(feat.properties.summary.duration / 60)),
  };
}

function buildOrthogonalPath(origin: { lat: number; lng: number }, dest: { lat: number; lng: number }, steps = 8) {
  const pts: Array<{ lat: number; lng: number }> = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    pts.push({
      lat: Number((origin.lat + (dest.lat - origin.lat) * t).toFixed(6)),
      lng: Number((origin.lng + (dest.lng - origin.lng) * t).toFixed(6)),
    });
  }
  return pts;
}

export async function computeSafeRoutes(
  origin: { lat: number; lng: number },
  dest: { lat: number; lng: number },
  options: { mode?: 'walking' | 'vehicle'; hour?: number; groqOverride?: GroqKeyOverride } = {}
): Promise<{ provider: string; algorithmVersion: string; routes: RouteCandidate[] }> {
  const mode = options.mode ?? 'walking';
  const hour = options.hour ?? new Date().getHours();
  const avoidPolygons = buildHighRiskAvoidPolygons();

  let rawCandidates: Array<{ id: string; name: string; pts: Array<{ lat: number; lng: number }>; distanceKm: number; etaMinutes: number }> = [];
  let provider = 'spatial-corridor-engine';

  if (config.routing.orsApiKey) {
    try {
      const [direct, safe] = await Promise.all([
        fetchOrsRoute(origin, dest, mode, null),
        fetchOrsRoute(origin, dest, mode, avoidPolygons),
      ]);
      if (safe) {
        rawCandidates.push({ id: 'route-ors-safe', name: 'Safe Avoidance Corridor', pts: safe.waypoints, distanceKm: safe.distanceKm, etaMinutes: safe.etaMinutes });
      }
      if (direct) {
        rawCandidates.push({ id: 'route-ors-direct', name: 'Direct Road Corridor', pts: direct.waypoints, distanceKm: direct.distanceKm, etaMinutes: direct.etaMinutes });
      }
      if (rawCandidates.length > 0) provider = 'openrouteservice';
    } catch {
      // Proceed to deterministic spatial corridor calculation
    }
  }

  if (rawCandidates.length === 0) {
    const dLat = dest.lat - origin.lat;
    const dLng = dest.lng - origin.lng;
    const mag = Math.sqrt(dLat * dLat + dLng * dLng) || 0.01;
    const perpLat = -dLng / mag;
    const perpLng = dLat / mag;

    const directPts = buildOrthogonalPath(origin, dest);
    const midA = { lat: (origin.lat + dest.lat) / 2 + perpLat * 0.005, lng: (origin.lng + dest.lng) / 2 + perpLng * 0.005 };
    const midB = { lat: (origin.lat + dest.lat) / 2 - perpLat * 0.005, lng: (origin.lng + dest.lng) / 2 - perpLng * 0.005 };
    const corridorA = [...buildOrthogonalPath(origin, midA, 4), ...buildOrthogonalPath(midA, dest, 4).slice(1)];
    const corridorB = [...buildOrthogonalPath(origin, midB, 4), ...buildOrthogonalPath(midB, dest, 4).slice(1)];

    rawCandidates = [
      { id: 'route-direct', name: 'Direct Transit Vector', pts: directPts, distanceKm: polylineDistanceKm(directPts), etaMinutes: estimateEtaMinutes(polylineDistanceKm(directPts), mode) },
      { id: 'route-corridor-a', name: 'Primary Detour Corridor', pts: corridorA, distanceKm: polylineDistanceKm(corridorA), etaMinutes: estimateEtaMinutes(polylineDistanceKm(corridorA), mode) },
      { id: 'route-corridor-b', name: 'Secondary Detour Corridor', pts: corridorB, distanceKm: polylineDistanceKm(corridorB), etaMinutes: estimateEtaMinutes(polylineDistanceKm(corridorB), mode) },
    ];
  }

  const evaluated: RouteCandidate[] = await Promise.all(
    rawCandidates.map(async (c) => {
      const risk = evaluateRouteRisk(c.pts, hour);
      const groqAdvisory = await groqService.synthesizeRouteAdvisory(
        {
          routeName: c.name,
          riskLevel: risk.riskLevel,
          routeIndex: risk.routeIndex,
          distanceKm: c.distanceKm,
          etaMinutes: c.etaMinutes,
          hourOfDay: hour,
          nearestZone: risk.nearestZoneName,
        },
        options.groqOverride
      );

      return {
        id: c.id,
        name: c.name,
        distanceKm: c.distanceKm,
        etaMinutes: c.etaMinutes,
        riskScore: risk.routeIndex,
        riskLevel: risk.riskLevel,
        recommended: false,
        waypoints: c.pts,
        factors: risk.factors,
        recommendations: groqAdvisory ?? buildBaselineAdvisories(risk.riskLevel, hour),
      };
    })
  );

  return {
    provider,
    algorithmVersion: `${routeOptimizer.algorithmVersion}+${spatialRiskEngine.algorithmVersion}`,
    routes: routeOptimizer.rank(evaluated),
  };
}
