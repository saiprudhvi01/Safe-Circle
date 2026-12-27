import React, { useEffect, useRef } from 'react';
import L from 'leaflet';
import type { RiskZone, RouteCandidate } from '../lib/types';

export interface MapMarker {
  id: string;
  lat: number;
  lng: number;
  label: string;
  sublabel?: string;
  kind: 'user' | 'sos' | 'volunteer' | 'destination' | 'police' | 'hospital';
}

interface SafetyMapProps {
  center: { lat: number; lng: number };
  zoom?: number;
  height?: string;
  markers?: MapMarker[];
  riskZones?: RiskZone[];
  routes?: RouteCandidate[];
  selectedRouteId?: string | null;
  trail?: Array<{ lat: number; lng: number }>;
  onMapClick?: (lat: number, lng: number) => void;
}

function makeMarkerIcon(kind: MapMarker['kind']) {
  if (kind === 'sos') {
    return L.divIcon({
      className: 'custom-sos-pin',
      html: `<div style="position:relative;width:28px;height:28px;display:flex;align-items:center;justify-content:center;">
        <span class="sos-beacon-ring" style="position:absolute;inset:0;border-radius:9999px;background:rgba(244,63,94,0.55);"></span>
        <span style="position:relative;width:16px;height:16px;border-radius:9999px;background:#f43f5e;border:3px solid #fff;box-shadow:0 0 14px rgba(244,63,94,0.9);"></span>
      </div>`,
      iconSize: [28, 28],
      iconAnchor: [14, 14],
    });
  }
  if (kind === 'volunteer') {
    return L.divIcon({
      className: 'custom-vol-pin',
      html: `<div style="width:18px;height:18px;border-radius:9999px;background:#10b981;border:2.5px solid #ecfdf5;box-shadow:0 0 10px rgba(16,185,129,0.75);"></div>`,
      iconSize: [18, 18],
      iconAnchor: [9, 9],
    });
  }
  if (kind === 'police') {
    return L.divIcon({
      className: 'custom-police-pin',
      html: `<div style="width:22px;height:22px;border-radius:6px;background:#2563eb;color:#fff;font-size:11px;font-weight:800;display:flex;align-items:center;justify-content:center;border:2px solid #dbeafe;box-shadow:0 0 10px rgba(37,99,235,0.75);">P</div>`,
      iconSize: [22, 22],
      iconAnchor: [11, 11],
    });
  }
  if (kind === 'hospital') {
    return L.divIcon({
      className: 'custom-hospital-pin',
      html: `<div style="width:22px;height:22px;border-radius:6px;background:#dc2626;color:#fff;font-size:13px;font-weight:900;display:flex;align-items:center;justify-content:center;border:2px solid #fee2e2;box-shadow:0 0 10px rgba(220,38,38,0.75);">+</div>`,
      iconSize: [22, 22],
      iconAnchor: [11, 11],
    });
  }
  if (kind === 'destination') {
    return L.divIcon({
      className: 'custom-dest-pin',
      html: `<div style="width:18px;height:18px;border-radius:5px;transform:rotate(45deg);background:#f59e0b;border:2px solid #fff;box-shadow:0 0 10px rgba(245,158,11,0.75);"></div>`,
      iconSize: [18, 18],
      iconAnchor: [9, 9],
    });
  }
  return L.divIcon({
    className: 'custom-user-pin',
    html: `<div style="width:18px;height:18px;border-radius:9999px;background:#38bdf8;border:3px solid #e0f2fe;box-shadow:0 0 12px rgba(56,189,248,0.8);"></div>`,
    iconSize: [18, 18],
    iconAnchor: [9, 9],
  });
}

export const SafetyMap: React.FC<SafetyMapProps> = ({
  center,
  zoom = 14,
  height = '380px',
  markers = [],
  riskZones = [],
  routes = [],
  selectedRouteId,
  trail = [],
  onMapClick,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);

  useEffect(() => {
    if (!containerRef.current || mapRef.current) return;

    const map = L.map(containerRef.current, {
      center: [center.lat, center.lng],
      zoom,
      zoomControl: true,
    });

    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
      className: 'sc-dark-tiles',
    }).addTo(map);

    layerGroupRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    if (onMapClick) {
      map.on('click', (e: L.LeafletMouseEvent) => {
        onMapClick(Number(e.latlng.lat.toFixed(6)), Number(e.latlng.lng.toFixed(6)));
      });
    }

    return () => {
      map.remove();
      mapRef.current = null;
      layerGroupRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (mapRef.current) {
      mapRef.current.setView([center.lat, center.lng], mapRef.current.getZoom(), { animate: true });
    }
  }, [center.lat, center.lng]);

  useEffect(() => {
    const group = layerGroupRef.current;
    if (!group) return;
    group.clearLayers();

    // Risk zones
    for (const z of riskZones) {
      const color = z.risk_level === 'HIGH' ? '#f43f5e' : z.risk_level === 'MEDIUM' ? '#f59e0b' : '#10b981';
      L.circle([z.center_lat, z.center_lng], {
        radius: z.radius_meters,
        color,
        weight: 1.5,
        fillColor: color,
        fillOpacity: z.risk_level === 'HIGH' ? 0.18 : 0.11,
      })
        .bindPopup(`<div style="color:#0f172a"><strong>${z.name}</strong><br/>Risk: ${z.risk_level} (${z.base_score}/100)<br/><small>${z.description}</small></div>`)
        .addTo(group);
    }

    // Safe route comparison polylines
    for (const r of routes) {
      const isSelected = selectedRouteId ? r.id === selectedRouteId : r.recommended;
      const color = r.riskLevel === 'LOW' ? '#10b981' : r.riskLevel === 'MEDIUM' ? '#f59e0b' : '#f43f5e';
      L.polyline(
        r.waypoints.map((w) => [w.lat, w.lng] as [number, number]),
        {
          color,
          weight: isSelected ? 6 : 3,
          opacity: isSelected ? 0.95 : 0.45,
          dashArray: isSelected ? undefined : '8 8',
        }
      )
        .bindPopup(
          `<div style="color:#0f172a"><strong>${r.name}</strong>${r.recommended ? ' (Recommended)' : ''}<br/>Risk: ${r.riskLevel} (${r.riskScore}) · ${r.distanceKm} km · ${r.etaMinutes} min</div>`
        )
        .addTo(group);
    }

    // Live GPS trail polyline
    if (trail.length >= 2) {
      L.polyline(
        trail.map((p) => [p.lat, p.lng] as [number, number]),
        {
          color: '#38bdf8',
          weight: 4,
          opacity: 0.85,
          dashArray: '6 4',
        }
      ).addTo(group);
    }

    // Markers
    for (const m of markers) {
      L.marker([m.lat, m.lng], { icon: makeMarkerIcon(m.kind) })
        .bindPopup(`<div style="color:#0f172a"><strong>${m.label}</strong>${m.sublabel ? `<br/><small>${m.sublabel}</small>` : ''}</div>`)
        .addTo(group);
    }
  }, [markers, riskZones, routes, selectedRouteId, trail]);

  return (
    <div
      className="relative rounded-2xl overflow-hidden border border-slate-800/90 bg-slate-950"
      style={{ height }}
    >
      <div ref={containerRef} className="w-full h-full z-0" />
      <div className="pointer-events-none absolute bottom-3 left-3 z-[400] flex flex-wrap gap-2 bg-slate-950/85 backdrop-blur px-3 py-1.5 rounded-xl border border-slate-800 text-[11px] text-slate-300">
        <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-rose-500" />High Risk / SOS</span>
        <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-amber-400" />Medium</span>
        <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-emerald-400" />Low / Volunteer</span>
        <span className="inline-flex items-center gap-1"><span className="w-2 h-2 rounded-full bg-sky-400" />You / Trail</span>
      </div>
    </div>
  );
};
