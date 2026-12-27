import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ArrowLeft, MapPin, Phone, Radio, ShieldAlert, ShieldCheck } from 'lucide-react';
import { SafetyMap, type MapMarker } from '../components/SafetyMap';
import { SosTimeline } from '../components/SosTimeline';
import { StatusBadge, formatRelativeTime } from '../components/StatusBadges';
import { apiFetch } from '../lib/api';
import type { SosDetail } from '../lib/types';
import { connectRealtimeSocket } from '../lib/ws';

export const ContactTrackPage: React.FC = () => {
  const { shareToken } = useParams<{ shareToken: string }>();
  const [tracking, setTracking] = useState<SosDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [notifications, setNotifications] = useState<string[]>([]);

  const load = useCallback(async () => {
    if (!shareToken) return;
    try {
      const res = await apiFetch<{ tracking: SosDetail }>(`/sos/track/${encodeURIComponent(shareToken)}`);
      setTracking(res.tracking);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load live tracking link.');
    }
  }, [shareToken]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (!shareToken) return;
    return connectRealtimeSocket(
      (msg) => {
        if (msg.type === 'SOS_UPDATED' || msg.type === 'SOS_CREATED') {
          load();
        }
        if (msg.type === 'SOS_LOCATION_UPDATED') {
          const p = msg.payload as { lat: number; lng: number; accuracy: number; recordedAt: string };
          setTracking((prev) =>
            prev
              ? {
                  ...prev,
                  latitude: p.lat,
                  longitude: p.lng,
                  accuracy: p.accuracy,
                  locationPings: [...prev.locationPings, { id: String(Date.now()), lat: p.lat, lng: p.lng, accuracy: p.accuracy, source: 'GPS', recordedAt: p.recordedAt }],
                }
              : prev
          );
        }
        if (msg.type === 'VOLUNTEER_LOCATION_UPDATED') {
          const p = msg.payload as { lat: number; lng: number; recordedAt: string };
          setTracking((prev) =>
            prev && prev.assignedVolunteer
              ? { ...prev, assignedVolunteer: { ...prev.assignedVolunteer, lat: p.lat, lng: p.lng, lastLocationAt: p.recordedAt } }
              : prev
          );
        }
        if (msg.type === 'NOTIFICATION') {
          const p = msg.payload as { summary?: string };
          if (p.summary) setNotifications((prev) => [p.summary!, ...prev].slice(0, 8));
        }
      },
      { shareToken, onStatusChange: setWsConnected }
    );
  }, [shareToken, load]);

  const isActive = tracking && !['RESOLVED', 'CANCELLED', 'SAFE_CONFIRMED'].includes(tracking.status);

  const markers: MapMarker[] = tracking
    ? [
        {
          id: 'target',
          lat: tracking.latitude,
          lng: tracking.longitude,
          label: tracking.userName,
          sublabel: `${tracking.addressLabel} (±${tracking.accuracy}m)`,
          kind: isActive ? 'sos' : 'user',
        },
        ...(tracking.assignedVolunteer?.lat && tracking.assignedVolunteer?.lng
          ? [
              {
                id: 'assigned-volunteer',
                lat: tracking.assignedVolunteer.lat,
                lng: tracking.assignedVolunteer.lng,
                label: `Responder: ${tracking.assignedVolunteer.name}`,
                sublabel: tracking.assignedVolunteer.serviceTypes.join(', '),
                kind: 'volunteer' as const,
              },
            ]
          : []),
      ]
    : [];

  return (
    <div className="min-h-screen bg-canvas">
      <header className="bg-surface border-b border-slate-800 px-4 sm:px-6 h-16 flex items-center justify-between">
        <Link to="/" className="flex items-center gap-2 text-sm text-slate-300 hover:text-white">
          <ArrowLeft className="w-4 h-4" />
          <ShieldAlert className="w-5 h-5 text-rose-400" />
          <span className="font-bold">SafeCircle AI — Contact Live Track</span>
        </Link>
        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-300">
          <Radio className={`w-3.5 h-3.5 ${wsConnected ? 'animate-pulse' : 'text-amber-400'}`} />
          {wsConnected ? 'Streaming Live' : 'Syncing...'}
        </span>
      </header>

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-6 space-y-6">
        {error ? (
          <div className="sc-card p-8 text-center space-y-2">
            <ShieldAlert className="w-10 h-10 text-rose-400 mx-auto" />
            <div className="text-lg font-bold text-white">Tracking Link Unavailable</div>
            <p className="text-sm text-slate-400">{error}</p>
          </div>
        ) : !tracking ? (
          <div className="sc-card p-10 text-center text-slate-400">Loading live telemetry...</div>
        ) : (
          <>
            <div
              className={`rounded-2xl p-5 border flex flex-wrap items-center justify-between gap-4 ${
                isActive ? 'bg-rose-950/60 border-rose-500/60' : 'bg-emerald-950/40 border-emerald-500/40'
              }`}
            >
              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  {isActive ? <ShieldAlert className="w-5 h-5 text-rose-400" /> : <ShieldCheck className="w-5 h-5 text-emerald-400" />}
                  <span className="text-lg font-bold text-white">{tracking.userName}</span>
                  <StatusBadge status={tracking.status} />
                </div>
                <div className="text-xs text-slate-300 flex flex-wrap gap-3">
                  <span className="flex items-center gap-1"><MapPin className="w-3.5 h-3.5" /> {tracking.addressLabel}</span>
                  <span className="flex items-center gap-1"><Phone className="w-3.5 h-3.5" /> {tracking.userPhone}</span>
                  <span>Triggered {formatRelativeTime(tracking.triggeredAt)}</span>
                </div>
              </div>
              {tracking.medicalNotes && (
                <div className="text-xs bg-slate-950/60 border border-slate-700 rounded-xl px-3 py-2 text-amber-200 max-w-sm">
                  <strong>Medical Info:</strong> {tracking.medicalNotes}
                </div>
              )}
            </div>

            {/* Shared Telemetry Cards: Voice Transcript, Fall Sensor Output, and Live Volunteer Responder */}
            <div className="grid md:grid-cols-3 gap-4">
              <div className="sc-card p-4 space-y-1.5 border-rose-500/30">
                <div className="text-[11px] font-bold uppercase tracking-wider text-rose-300">
                  Live Voice Transcript
                </div>
                {tracking.voiceTranscript ? (
                  <p className="text-sm text-rose-100 leading-relaxed">"{tracking.voiceTranscript}"</p>
                ) : (
                  <p className="text-xs text-slate-500 italic">No voice transcript captured for this alert.</p>
                )}
              </div>

              <div className="sc-card p-4 space-y-1.5 border-amber-500/30">
                <div className="text-[11px] font-bold uppercase tracking-wider text-amber-300">
                  Fall Sensor Telemetry
                </div>
                {tracking.aiEvents.some((e) => e.eventType === 'FALL') ? (
                  tracking.aiEvents
                    .filter((e) => e.eventType === 'FALL')
                    .slice(0, 2)
                    .map((ev) => {
                      const f = (ev.features ?? {}) as Record<string, unknown>;
                      return (
                        <div key={ev.id} className="text-xs text-amber-100 space-y-0.5">
                          <div className="font-semibold">
                            {ev.classificationLabel} ({Math.round(ev.confidence * 100)}%)
                          </div>
                          <div className="font-mono text-[11px] text-amber-200/80">
                            peakG: {String(f.peakG ?? '—')}g · minG: {String(f.minG ?? '—')}g · stillness: {String(f.postImpactImmobilitySec ?? '—')}s
                          </div>
                        </div>
                      );
                    })
                ) : (
                  <p className="text-xs text-slate-500 italic">No fall event recorded for this alert.</p>
                )}
              </div>

              <div className="sc-card p-4 space-y-1.5 border-emerald-500/30">
                <div className="text-[11px] font-bold uppercase tracking-wider text-emerald-300">
                  Assigned Volunteer Live Location
                </div>
                {tracking.assignedVolunteer ? (
                  <div className="text-xs text-slate-200 space-y-1">
                    <div className="font-bold text-white">{tracking.assignedVolunteer.name}</div>
                    {tracking.assignedVolunteer.phone && (
                      <div className="font-mono text-sky-300">{tracking.assignedVolunteer.phone}</div>
                    )}
                    {tracking.assignedVolunteer.lat && tracking.assignedVolunteer.lng ? (
                      <a
                        href={`https://www.google.com/maps?q=${tracking.assignedVolunteer.lat},${tracking.assignedVolunteer.lng}`}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-block text-emerald-300 underline font-mono text-[11px]"
                      >
                        {tracking.assignedVolunteer.lat.toFixed(5)}, {tracking.assignedVolunteer.lng.toFixed(5)} → Open Maps
                      </a>
                    ) : (
                      <div className="text-slate-400 italic">Waiting for responder GPS update...</div>
                    )}
                  </div>
                ) : (
                  <p className="text-xs text-slate-500 italic">Awaiting verified volunteer acceptance.</p>
                )}
              </div>
            </div>

            <div className="grid lg:grid-cols-12 gap-6">
              <div className="lg:col-span-7 sc-card p-5 space-y-3">
                <h2 className="font-semibold text-slate-100">Live Location Map & Breadcrumb Trail</h2>
                <SafetyMap
                  center={{ lat: tracking.latitude, lng: tracking.longitude }}
                  height="400px"
                  markers={markers}
                  trail={tracking.locationPings.map((p) => ({ lat: p.lat, lng: p.lng }))}
                />
              </div>

              <div className="lg:col-span-5 sc-card p-5 space-y-3">
                <h2 className="font-semibold text-slate-100">Emergency Updates Feed</h2>
                {notifications.length > 0 && (
                  <div className="space-y-2 pb-2 border-b border-slate-800">
                    {notifications.map((n, i) => (
                      <div key={i} className="text-xs bg-sky-500/10 border border-sky-500/30 rounded-xl p-2.5 text-sky-200">
                        {n}
                      </div>
                    ))}
                  </div>
                )}
                <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                  {tracking.timeline.map((item) => (
                    <div key={item.id} className="bg-elevated border border-slate-800 rounded-xl p-3">
                      <div className="flex justify-between text-[11px] text-slate-500">
                        <span className="font-semibold text-sky-400">{item.actorRole}</span>
                        <span>{formatRelativeTime(item.createdAt)}</span>
                      </div>
                      <div className="text-xs text-slate-200 mt-1">{item.message}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="sc-card p-5">
              <h2 className="font-semibold text-slate-100 mb-4">Full Emergency Status Timeline</h2>
              <SosTimeline sos={tracking} />
            </div>
          </>
        )}
      </main>
    </div>
  );
};
