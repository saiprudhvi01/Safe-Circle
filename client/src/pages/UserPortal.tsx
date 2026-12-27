import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Clock,
  Copy,
  MapPin,
  Navigation,
  Phone,
  Plus,
  Route as RouteIcon,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  User as UserIcon,
  Users,
  XCircle,
} from 'lucide-react';
import { AiDetectionPanel } from '../components/AiDetectionPanel';
import { AppShell } from '../components/AppShell';
import { SafetyMap, type MapMarker } from '../components/SafetyMap';
import { SosTimeline } from '../components/SosTimeline';
import { RiskBadge, StatusBadge, formatRelativeTime } from '../components/StatusBadges';
import { useAuth } from '../context/AuthContext';
import { triggerAlertCue } from '../lib/alerts';
import { apiFetch, enqueueOfflineAction, getOfflineQueue } from '../lib/api';
import type {
  DestinationPlace,
  EmergencyContact,
  RiskFactor,
  RiskZone,
  RouteCandidate,
  SosDetail,
} from '../lib/types';
import { connectRealtimeSocket } from '../lib/ws';

type Tab = 'dashboard' | 'ai' | 'routes' | 'contacts' | 'history' | 'profile';

interface HistoryItem {
  id: string;
  triggerType: string;
  status: string;
  incidentStatus: string;
  severity: string;
  summary: string;
  addressLabel: string;
  volunteerName: string | null;
  resolutionReason: string | null;
  triggeredAt: string;
  shareToken: string;
}

export const UserPortal: React.FC = () => {
  const { user, refreshSession } = useAuth();
  const [tab, setTab] = useState<Tab>('dashboard');
  const [wsConnected, setWsConnected] = useState(false);

  const [coords, setCoords] = useState<{ lat: number; lng: number; accuracy: number }>({
    lat: user?.lastLocation?.lat ?? 17.4126,
    lng: user?.lastLocation?.lng ?? 78.4483,
    accuracy: user?.lastLocation?.accuracy ?? 12,
  });
  const [gpsSource, setGpsSource] = useState<string>('Acquiring Live GPS...');
  const [resolvedAddress, setResolvedAddress] = useState<string>('');
  const [notificationTick, setNotificationTick] = useState(0);
  const [nearbyVolunteers, setNearbyVolunteers] = useState<Array<{
    id: string;
    displayName: string;
    lat: number;
    lng: number;
    distanceKm: number;
    etaMinutes: number;
    serviceTypes: string[];
    rating: number;
  }>>([]);
  const [nearbyPolice, setNearbyPolice] = useState<Array<{
    id: string;
    name: string;
    category: 'POLICE';
    address: string;
    phone: string | null;
    lat: number;
    lng: number;
    distanceKm: number;
    etaMinutes: number;
  }>>([]);
  const [nearbyHospitals, setNearbyHospitals] = useState<Array<{
    id: string;
    name: string;
    category: 'HOSPITAL';
    address: string;
    phone: string | null;
    lat: number;
    lng: number;
    distanceKm: number;
    etaMinutes: number;
  }>>([]);
  const [loadingPlaces, setLoadingPlaces] = useState(false);

  const [activeSos, setActiveSos] = useState<SosDetail | null>(null);
  const [armingCountdown, setArmingCountdown] = useState<number | null>(null);
  const [cancelPin, setCancelPin] = useState('');
  const [cancelReason, setCancelReason] = useState('Accidental trigger / false alarm');
  const [sosNote, setSosNote] = useState('');
  const [toast, setToast] = useState<string | null>(null);

  const [riskZones, setRiskZones] = useState<RiskZone[]>([]);
  const [pointRisk, setPointRisk] = useState<{ riskScore: number; riskLevel: 'LOW' | 'MEDIUM' | 'HIGH'; factors: RiskFactor[] } | null>(null);
  const [destQuery, setDestQuery] = useState('');
  const [destinations, setDestinations] = useState<DestinationPlace[]>([]);
  const [selectedDest, setSelectedDest] = useState<DestinationPlace | null>(null);
  const [routes, setRoutes] = useState<RouteCandidate[]>([]);
  const [selectedRouteId, setSelectedRouteId] = useState<string | null>(null);
  const [travelMode, setTravelMode] = useState<'walking' | 'vehicle'>('walking');

  const [contacts, setContacts] = useState<EmergencyContact[]>([]);
  const [newContact, setNewContact] = useState<{
    name: string;
    relationship: string;
    phone: string;
    email: string;
    channel: 'SMS' | 'PUSH' | 'EMAIL' | 'IN_APP' | 'WHATSAPP';
  }>({ name: '', relationship: 'Family', phone: '', email: '', channel: 'SMS' });

  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [historyFilter, setHistoryFilter] = useState('ALL');
  const [selectedHistorySos, setSelectedHistorySos] = useState<SosDetail | null>(null);

  const [profileForm, setProfileForm] = useState({
    fullName: user?.fullName ?? '',
    phone: user?.phone ?? '',
    medicalNotes: user?.medicalNotes ?? '',
    safetyNotes: user?.safetyNotes ?? '',
    cancelPin: '',
  });

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 4000);
  };

  const loadInitial = useCallback(async () => {
    try {
      const [activeRes, zonesRes, contactsRes, histRes, destRes] = await Promise.all([
        apiFetch<{ sos: SosDetail | null }>('/sos/active'),
        apiFetch<{ zones: RiskZone[] }>('/location/risk-zones'),
        apiFetch<{ contacts: EmergencyContact[] }>('/user/contacts'),
        apiFetch<{ history: HistoryItem[] }>('/user/history'),
        apiFetch<{ destinations: DestinationPlace[] }>('/location/destinations'),
      ]);
      setActiveSos(activeRes.sos);
      setRiskZones(zonesRes.zones);
      setContacts(contactsRes.contacts);
      setHistory(histRes.history);
      setDestinations(destRes.destinations);
    } catch {
      // ignore
    }
  }, []);

  // Live GPS first on mount — automatically resolves real street address (no hardcoded city label)
  useEffect(() => {
    loadInitial();
    if (navigator.geolocation) {
      navigator.geolocation.getCurrentPosition(
        (pos) => {
          setCoords({
            lat: Number(pos.coords.latitude.toFixed(6)),
            lng: Number(pos.coords.longitude.toFixed(6)),
            accuracy: Math.round(pos.coords.accuracy),
          });
          setGpsSource('Browser Live GPS');
        },
        () => {
          setGpsSource('Location Permission Pending — Click Map');
        },
        { enableHighAccuracy: true, timeout: 8000 }
      );
    } else {
      setGpsSource('Click Map to Set Location');
    }
  }, [loadInitial]);

  useEffect(() => {
    const disconnect = connectRealtimeSocket(
      (msg) => {
        if (msg.type === 'SOS_UPDATED' || msg.type === 'SOS_CREATED') {
          const updated = msg.payload as SosDetail;
          if (updated.userId === user?.id) {
            if (['RESOLVED', 'CANCELLED', 'SAFE_CONFIRMED'].includes(updated.status)) {
              setActiveSos(null);
              showToast(`SOS status updated: ${updated.status.replace('_', ' ')}`);
              triggerAlertCue('UPDATE');
              setNotificationTick((t) => t + 1);
              apiFetch<{ history: HistoryItem[] }>('/user/history').then((r) => setHistory(r.history)).catch(() => undefined);
            } else {
              setActiveSos(updated);
              triggerAlertCue('SOS');
              setNotificationTick((t) => t + 1);
            }
          }
        }
        if (msg.type === 'VOLUNTEER_LOCATION_UPDATED') {
          const p = msg.payload as { sosAlertId: string; lat: number; lng: number; recordedAt: string };
          setActiveSos((prev) =>
            prev && prev.id === p.sosAlertId && prev.assignedVolunteer
              ? { ...prev, assignedVolunteer: { ...prev.assignedVolunteer, lat: p.lat, lng: p.lng, lastLocationAt: p.recordedAt } }
              : prev
          );
        }
        if (msg.type === 'NOTIFICATION') {
          const p = msg.payload as { summary?: string };
          if (p.summary) {
            showToast(p.summary);
            triggerAlertCue('UPDATE');
            setNotificationTick((t) => t + 1);
          }
        }
      },
      { onStatusChange: setWsConnected }
    );
    return disconnect;
  }, [user?.id]);

  // Fetch reverse-geocoded street label, risk assessment, nearby verified volunteers & Top 3 Police/Hospitals
  useEffect(() => {
    apiFetch<{ addressLabel: string }>(`/location/reverse?lat=${coords.lat}&lng=${coords.lng}`)
      .then((r) => setResolvedAddress(r.addressLabel))
      .catch(() => undefined);

    apiFetch<{ riskScore: number; riskLevel: 'LOW' | 'MEDIUM' | 'HIGH'; factors: RiskFactor[] }>(
      `/location/risk-assessment?lat=${coords.lat}&lng=${coords.lng}`
    )
      .then(setPointRisk)
      .catch(() => undefined);

    apiFetch<{ volunteers: typeof nearbyVolunteers }>(`/location/nearby-volunteers?lat=${coords.lat}&lng=${coords.lng}&radiusKm=30`)
      .then((r) => setNearbyVolunteers(r.volunteers))
      .catch(() => undefined);

    setLoadingPlaces(true);
    apiFetch<{ police: typeof nearbyPolice; hospitals: typeof nearbyHospitals }>(
      `/location/nearby-emergency-places?lat=${coords.lat}&lng=${coords.lng}`
    )
      .then((r) => {
        setNearbyPolice(r.police);
        setNearbyHospitals(r.hospitals);
      })
      .catch(() => undefined)
      .finally(() => setLoadingPlaces(false));
  }, [coords.lat, coords.lng]);

  // Live GPS ping interval when SOS is active
  useEffect(() => {
    if (!activeSos) return;
    const t = window.setInterval(() => {
      const pingBody = {
        latitude: coords.lat,
        longitude: coords.lng,
        accuracy: coords.accuracy,
        source: gpsSource.includes('Browser') ? 'GPS' : 'SIMULATED',
      };
      apiFetch(`/sos/${activeSos.id}/ping`, { method: 'POST', body: JSON.stringify(pingBody) }).catch(() => {
        enqueueOfflineAction(`/sos/${activeSos.id}/ping`, pingBody);
      });
    }, 12000);
    return () => window.clearInterval(t);
  }, [activeSos, coords, gpsSource]);

  const detectBrowserLocation = () => {
    if (!navigator.geolocation) {
      showToast('Geolocation API unavailable — click anywhere on the map to set position.');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setCoords({
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          accuracy: Math.round(pos.coords.accuracy),
        });
        setGpsSource('Browser GPS');
        showToast('Current GPS location updated.');
      },
      () => {
        showToast('Location permission denied — using fallback pin. Click map to adjust.');
      }
    );
  };

  const triggerSosNow = useCallback(
    async (opts?: {
      triggerType?: 'ONE_TAP' | 'VOICE_COMMAND' | 'AI_SCREAM' | 'AI_DISTRESS' | 'AI_HELP_REQUEST' | 'FALL_DETECTED';
      note?: string;
      voiceTranscript?: string;
      detectionEventId?: string;
      isAutoTriggered?: boolean;
    }) => {
      const idempKey = `sos-${user?.id}-${Math.floor(Date.now() / 5000)}`;
      let addressLabel = `Hyderabad (${coords.lat.toFixed(4)}, ${coords.lng.toFixed(4)})`;
      try {
        const rev = await apiFetch<{ addressLabel: string }>(`/location/reverse?lat=${coords.lat}&lng=${coords.lng}`);
        if (rev.addressLabel) addressLabel = rev.addressLabel;
      } catch {
        // Fallback cleanly to coordinates label if offline
      }
      const payload = {
        clientIdempotencyKey: idempKey,
        triggerType: opts?.triggerType ?? 'ONE_TAP',
        latitude: coords.lat,
        longitude: coords.lng,
        accuracy: coords.accuracy,
        addressLabel,
        note: opts?.note ?? sosNote,
        voiceTranscript: opts?.voiceTranscript,
        isAutoTriggered: opts?.isAutoTriggered ?? false,
        detectionEventId: opts?.detectionEventId,
      };
      try {
        const res = await apiFetch<{ sos: SosDetail }>('/sos/trigger', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setActiveSos(res.sos);
        setSosNote('');
        setTab('dashboard');
        showToast('Emergency SOS active! Contacts & nearby verified volunteers notified.');
      } catch {
        enqueueOfflineAction('/sos/trigger', payload);
        showToast('Offline: SOS queued locally and will retry automatically upon reconnection.');
      }
    },
    [coords, sosNote, user?.id]
  );

  // 3-second accidental-tap safety countdown for One-Tap SOS
  useEffect(() => {
    if (armingCountdown === null) return;
    if (armingCountdown <= 0) {
      setArmingCountdown(null);
      triggerSosNow({ triggerType: 'ONE_TAP' });
      return;
    }
    const timer = window.setTimeout(() => setArmingCountdown((c) => (c !== null ? c - 1 : null)), 1000);
    return () => window.clearTimeout(timer);
  }, [armingCountdown, triggerSosNow]);

  const handleMarkSafe = async () => {
    if (!activeSos) return;
    await apiFetch(`/sos/${activeSos.id}/safe`, {
      method: 'POST',
      body: JSON.stringify({ note: 'Marked safe via SafeCircle dashboard.' }),
    });
    setActiveSos(null);
    showToast('Marked as Safe. Contacts and volunteers have been notified.');
    const histRes = await apiFetch<{ history: HistoryItem[] }>('/user/history');
    setHistory(histRes.history);
  };

  const handleCancelSos = async () => {
    if (!activeSos) return;
    try {
      await apiFetch(`/sos/${activeSos.id}/cancel`, {
        method: 'POST',
        body: JSON.stringify({
          pin: cancelPin || undefined,
          reason: cancelReason,
          isFalseAlarm: true,
        }),
      });
      setActiveSos(null);
      setCancelPin('');
      showToast('SOS cancelled and logged.');
      const histRes = await apiFetch<{ history: HistoryItem[] }>('/user/history');
      setHistory(histRes.history);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to cancel SOS');
    }
  };

  const searchDests = async (q: string) => {
    setDestQuery(q);
    const res = await apiFetch<{ destinations: DestinationPlace[] }>(`/location/destinations?q=${encodeURIComponent(q)}`);
    setDestinations(res.destinations);
  };

  const computeRoutes = async (dest: DestinationPlace) => {
    setSelectedDest(dest);
    const res = await apiFetch<{ routes: RouteCandidate[] }>('/location/safe-routes', {
      method: 'POST',
      body: JSON.stringify({
        origin: { lat: coords.lat, lng: coords.lng },
        destination: { lat: dest.lat, lng: dest.lng },
        mode: travelMode,
      }),
    });
    setRoutes(res.routes);
    const best = res.routes.find((r) => r.recommended) ?? res.routes[0];
    setSelectedRouteId(best?.id ?? null);
  };

  const addContact = async (e: React.FormEvent) => {
    e.preventDefault();
    const res = await apiFetch<{ contact: EmergencyContact }>('/user/contacts', {
      method: 'POST',
      body: JSON.stringify(newContact),
    });
    setContacts((prev) => [...prev, res.contact]);
    setNewContact({ name: '', relationship: 'Family', phone: '', email: '', channel: 'SMS' });
    showToast('Trusted contact added.');
  };

  const toggleContact = async (c: EmergencyContact) => {
    const res = await apiFetch<{ contact: EmergencyContact }>(`/user/contacts/${c.id}`, {
      method: 'PUT',
      body: JSON.stringify({ isActive: !c.isActive }),
    });
    setContacts((prev) => prev.map((x) => (x.id === c.id ? res.contact : x)));
  };

  const moveContact = async (idx: number, dir: -1 | 1) => {
    const next = [...contacts];
    const target = idx + dir;
    if (target < 0 || target >= next.length) return;
    [next[idx], next[target]] = [next[target], next[idx]];
    setContacts(next);
    const res = await apiFetch<{ contacts: EmergencyContact[] }>('/user/contacts/reorder', {
      method: 'POST',
      body: JSON.stringify({ orderedIds: next.map((c) => c.id) }),
    });
    setContacts(res.contacts);
  };

  const deleteContact = async (id: string) => {
    await apiFetch(`/user/contacts/${id}`, { method: 'DELETE' });
    setContacts((prev) => prev.filter((c) => c.id !== id));
    showToast('Contact removed.');
  };

  const saveProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    await apiFetch('/user/profile', {
      method: 'PUT',
      body: JSON.stringify({
        fullName: profileForm.fullName,
        phone: profileForm.phone,
        medicalNotes: profileForm.medicalNotes,
        safetyNotes: profileForm.safetyNotes,
        cancelPin: profileForm.cancelPin || undefined,
      }),
    });
    await refreshSession();
    setProfileForm((p) => ({ ...p, cancelPin: '' }));
    showToast('Safety profile updated.');
  };

  const openHistoryReplay = async (id: string) => {
    const res = await apiFetch<{ sos: SosDetail }>(`/sos/${id}`);
    setSelectedHistorySos(res.sos);
  };

  const mapMarkers: MapMarker[] = [
    {
      id: 'me',
      lat: coords.lat,
      lng: coords.lng,
      label: activeSos ? 'Active SOS Beacon' : 'Your Live Location',
      sublabel: `${resolvedAddress || gpsSource} (±${coords.accuracy}m)`,
      kind: activeSos ? 'sos' : 'user',
    },
  ];
  // Accepting volunteer live pin takes priority during an active SOS
  if (activeSos?.assignedVolunteer?.lat && activeSos?.assignedVolunteer?.lng) {
    mapMarkers.push({
      id: 'assigned-vol-live',
      lat: activeSos.assignedVolunteer.lat,
      lng: activeSos.assignedVolunteer.lng,
      label: `Responding: ${activeSos.assignedVolunteer.name}`,
      sublabel: activeSos.assignedVolunteer.serviceTypes.join(', '),
      kind: 'volunteer',
    });
  } else {
    // Rapido-style nearby verified AVAILABLE volunteers ranked by shortest distance
    for (const v of nearbyVolunteers) {
      mapMarkers.push({
        id: `near-vol-${v.id}`,
        lat: v.lat,
        lng: v.lng,
        label: `${v.displayName} (Verified Volunteer)`,
        sublabel: `${v.distanceKm} km away · ~${v.etaMinutes} min ETA`,
        kind: 'volunteer',
      });
    }
  }
  if (tab === 'routes') {
    for (const p of nearbyPolice) {
      mapMarkers.push({ id: p.id, lat: p.lat, lng: p.lng, label: p.name, sublabel: `Police · ${p.distanceKm} km`, kind: 'police' });
    }
    for (const h of nearbyHospitals) {
      mapMarkers.push({ id: h.id, lat: h.lat, lng: h.lng, label: h.name, sublabel: `Hospital · ${h.distanceKm} km`, kind: 'hospital' });
    }
  }
  if (selectedDest && tab === 'routes') {
    mapMarkers.push({
      id: 'dest',
      lat: selectedDest.lat,
      lng: selectedDest.lng,
      label: selectedDest.name,
      sublabel: selectedDest.address,
      kind: 'destination',
    });
  }

  const tabs: Array<{ id: Tab; label: string; icon: React.ReactNode }> = [
    { id: 'dashboard', label: 'Safety Hub', icon: <ShieldAlert className="w-4 h-4" /> },
    { id: 'ai', label: 'Voice & AI Guard', icon: <Sparkles className="w-4 h-4" /> },
    { id: 'routes', label: 'Safe Routes', icon: <RouteIcon className="w-4 h-4" /> },
    { id: 'contacts', label: `Contacts (${contacts.length})`, icon: <Users className="w-4 h-4" /> },
    { id: 'history', label: 'History', icon: <Clock className="w-4 h-4" /> },
    { id: 'profile', label: 'Profile', icon: <UserIcon className="w-4 h-4" /> },
  ];

  const activeBanner = activeSos ? (
    <div className="bg-rose-600 text-white px-4 py-2.5 text-sm font-semibold">
      <div className="max-w-7xl mx-auto flex flex-wrap items-center justify-between gap-2">
        <span className="flex items-center gap-2">
          <span className="w-2.5 h-2.5 rounded-full bg-white animate-ping" />
          ACTIVE SOS ({activeSos.status.replace('_', ' ')}) — Live location streaming to trusted contacts & responders
        </span>
        <div className="flex items-center gap-2">
          <Link to={`/track/${activeSos.shareToken}`} className="underline text-xs text-rose-100">
            Open Contact Share View
          </Link>
          <button onClick={handleMarkSafe} className="bg-emerald-400 hover:bg-emerald-300 text-slate-950 text-xs font-bold px-3 py-1 rounded-lg">
            Mark as Safe
          </button>
        </div>
      </div>
    </div>
  ) : undefined;

  const mobileBottomNav = (
    <nav className="md:hidden fixed bottom-0 left-0 right-0 z-30 sc-glass-bar border-t safe-pb px-2 pt-1.5">
      <div className="grid grid-cols-6 gap-0.5 max-w-lg mx-auto">
        {tabs.map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`flex flex-col items-center justify-center py-1.5 px-1 rounded-2xl transition ${
                active ? 'text-sky-300 bg-sky-500/15' : 'text-slate-400'
              }`}
            >
              {t.icon}
              <span className="text-[9px] font-bold mt-1 truncate max-w-full">
                {t.id === 'dashboard'
                  ? 'SOS'
                  : t.id === 'ai'
                    ? 'Voice AI'
                    : t.id === 'routes'
                      ? 'Routes'
                      : t.id === 'contacts'
                        ? 'Contacts'
                        : t.id === 'history'
                          ? 'History'
                          : 'Profile'}
              </span>
            </button>
          );
        })}
      </div>
    </nav>
  );

  return (
    <AppShell
      title={`Welcome, ${user?.fullName?.split(' ')[0] ?? 'User'}`}
      subtitle="Personal safety hub, live AI distress detection, and risk-aware routing"
      wsConnected={wsConnected}
      banner={activeBanner}
      bottomNav={mobileBottomNav}
      notificationTick={notificationTick}
    >
      {toast && (
        <div className="fixed top-20 left-4 right-4 sm:left-auto sm:right-5 sm:top-auto sm:bottom-5 z-50 bg-[#0D1629]/95 backdrop-blur-xl border border-sky-400/50 text-slate-100 px-4 py-3 rounded-2xl shadow-2xl text-sm sm:max-w-sm">
          {toast}
        </div>
      )}

      {/* Desktop Navigation Tabs (Mobile uses sticky bottom bar) */}
      <div className="hidden md:flex gap-1.5 overflow-x-auto pb-1">
        {tabs.map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id)}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-2xl text-sm font-semibold whitespace-nowrap transition border ${
              tab === t.id
                ? 'bg-sky-500/15 border-sky-400/45 text-sky-300'
                : 'bg-white/[0.03] border-white/[0.08] text-slate-400 hover:text-slate-200'
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {/* Offline Queue indicator */}
      {getOfflineQueue().length > 0 && (
        <div className="text-xs bg-amber-500/10 border border-amber-500/30 text-amber-300 rounded-xl px-4 py-2.5">
          {getOfflineQueue().length} offline safety action(s) queued for automatic sync when connectivity resumes.
        </div>
      )}

      {/* TAB: DASHBOARD */}
      {tab === 'dashboard' && (
        <div className="space-y-6">
          <div className="grid lg:grid-cols-12 gap-6">
            {/* One-Tap SOS Hero */}
            <div className="lg:col-span-5 sc-card p-6 flex flex-col items-center justify-between text-center gap-5 bg-gradient-to-b from-surface to-[#160A13]">
              <div className="w-full flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-400">
                  <ShieldCheck className="w-4 h-4" />
                  {activeSos ? 'ALERT ACTIVE' : 'Protected · Standby'}
                </span>
                {pointRisk && <RiskBadge level={pointRisk.riskLevel} score={pointRisk.riskScore} />}
              </div>

              {!activeSos ? (
                <>
                  <div className="relative flex items-center justify-center my-4">
                    <span className="sos-radar-1 absolute w-48 h-48 rounded-full border border-rose-500/50 bg-rose-500/10 pointer-events-none" />
                    <span className="sos-radar-2 absolute w-48 h-48 rounded-full border border-rose-400/40 bg-rose-500/5 pointer-events-none" />
                    <button
                      onClick={() => setArmingCountdown(3)}
                      className="relative w-44 h-44 rounded-full bg-gradient-to-br from-rose-500 via-rose-600 to-pink-700 hover:from-rose-400 hover:to-pink-600 text-white font-extrabold text-4xl tracking-wider shadow-[0_0_50px_rgba(244,63,94,0.55)] border-[5px] border-rose-200/40 flex flex-col items-center justify-center transition active:scale-95"
                    >
                      <span>SOS</span>
                      <span className="text-[10px] font-bold tracking-[0.2em] uppercase text-rose-100 mt-1">
                        Tap to Alert
                      </span>
                    </button>
                  </div>

                  {armingCountdown !== null && (
                    <div className="w-full bg-rose-950/80 border border-rose-500 rounded-xl p-3 flex items-center justify-between gap-3">
                      <span className="text-sm font-bold text-rose-200">
                        Sending SOS in {armingCountdown}s...
                      </span>
                      <button onClick={() => setArmingCountdown(null)} className="sc-btn-ghost py-1 px-3 text-xs">
                        Cancel
                      </button>
                    </div>
                  )}

                  <div className="w-full space-y-2 text-left">
                    <input
                      className="sc-input text-xs"
                      placeholder="Optional context note (e.g., 'Walking near 6th St exit')"
                      value={sosNote}
                      onChange={(e) => setSosNote(e.target.value)}
                    />
                    <div className="flex gap-2">
                      <button onClick={detectBrowserLocation} className="sc-btn-ghost flex-1 text-xs py-2">
                        <Navigation className="w-3.5 h-3.5" /> Refresh GPS
                      </button>
                      <button onClick={() => setTab('ai')} className="sc-btn-ghost flex-1 text-xs py-2">
                        <Sparkles className="w-3.5 h-3.5 text-sky-400" /> Voice SOS
                      </button>
                    </div>
                  </div>
                </>
              ) : (
                <div className="w-full space-y-4 text-left">
                  <div className="bg-rose-500/15 border border-rose-500/40 rounded-xl p-4 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-bold uppercase tracking-wider text-rose-300">
                        {activeSos.triggerType.replace(/_/g, ' ')}
                      </span>
                      <StatusBadge status={activeSos.status} />
                    </div>
                    <div className="text-sm text-slate-100">{activeSos.addressLabel}</div>
                    <div className="flex items-center gap-2 pt-1">
                      <button
                        onClick={() => {
                          navigator.clipboard?.writeText(`${window.location.origin}/track/${activeSos.shareToken}`);
                          showToast('Shareable contact live-tracking URL copied.');
                        }}
                        className="sc-btn-ghost text-xs py-1.5 px-2.5"
                      >
                        <Copy className="w-3.5 h-3.5" /> Copy Track Link
                      </button>
                      <Link to={`/track/${activeSos.shareToken}`} className="text-xs text-sky-400 underline">
                        Preview Link
                      </Link>
                    </div>
                  </div>

                  <button onClick={handleMarkSafe} className="sc-btn-safe w-full py-3">
                    <CheckCircle2 className="w-4 h-4" /> Mark as Safe
                  </button>

                  <div className="border-t border-slate-800 pt-3 space-y-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                      Cancel Alert (PIN optional if configured)
                    </div>
                    <div className="flex gap-2">
                      <input
                        className="sc-input w-24 font-mono text-xs"
                        placeholder="PIN"
                        maxLength={6}
                        value={cancelPin}
                        onChange={(e) => setCancelPin(e.target.value)}
                      />
                      <input
                        className="sc-input flex-1 text-xs"
                        value={cancelReason}
                        onChange={(e) => setCancelReason(e.target.value)}
                      />
                    </div>
                    <button onClick={handleCancelSos} className="sc-btn-ghost w-full text-xs text-rose-300 border-rose-500/30">
                      <XCircle className="w-3.5 h-3.5" /> Cancel SOS & Flag False Alarm
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* Live Map + Nearby Risk Summary */}
            <div className="lg:col-span-7 sc-card p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="font-semibold text-slate-100 flex items-center gap-2">
                    <MapPin className="w-4 h-4 text-sky-400" />
                    Live Safety Map
                  </h2>
                  <p className="text-xs text-slate-400">
                    Click anywhere on the map to update your position ({coords.lat.toFixed(4)}, {coords.lng.toFixed(4)})
                  </p>
                </div>
                <span className="text-xs text-slate-400 truncate max-w-[260px]" title={resolvedAddress || gpsSource}>
                  {resolvedAddress || gpsSource}
                </span>
              </div>

              <div className="space-y-3">
                {activeSos?.assignedVolunteer && (
                  <div className="bg-emerald-950/40 border border-emerald-500/40 rounded-xl p-3 text-xs text-emerald-200 flex items-center justify-between gap-2">
                    <span>
                      Responder <strong>{activeSos.assignedVolunteer.name}</strong> accepted your SOS
                      {activeSos.assignedVolunteer.lat ? ' — live location shown on map' : ' — waiting for GPS ping'}
                    </span>
                  </div>
                )}
                {!activeSos && nearbyVolunteers.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {nearbyVolunteers.slice(0, 3).map((v) => (
                      <div key={v.id} className="bg-elevated border border-emerald-500/30 rounded-xl px-3 py-1.5 text-[11px] text-slate-200">
                        <span className="font-semibold text-emerald-300">{v.displayName}</span> · {v.distanceKm} km (~{v.etaMinutes}m)
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <SafetyMap
                center={coords}
                height="300px"
                markers={mapMarkers}
                riskZones={riskZones}
                trail={activeSos?.locationPings.map((p) => ({ lat: p.lat, lng: p.lng })) ?? []}
                onMapClick={(lat, lng) => {
                  setCoords({ lat, lng, accuracy: 8 });
                  setGpsSource('Manual Map Pin');
                }}
              />

              {pointRisk && (
                <div className="grid sm:grid-cols-3 gap-2.5">
                  {pointRisk.factors.map((f) => (
                    <div key={f.label} className="bg-elevated/70 border border-slate-800 rounded-xl p-3">
                      <div className="flex items-center justify-between gap-1 text-xs font-semibold text-slate-200">
                        <span className="truncate">{f.label}</span>
                        <span className="font-mono text-amber-300">+{f.impact}</span>
                      </div>
                      <p className="text-[11px] text-slate-400 mt-1 line-clamp-2">{f.description}</p>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {activeSos && (
            <>
              <div className="sc-card p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="font-semibold text-slate-100">Nearest Emergency Services (Live GPS)</h3>
                  {loadingPlaces && <span className="text-xs text-slate-400">Scanning live GPS...</span>}
                </div>
                <div className="grid md:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <div className="text-xs font-semibold uppercase tracking-wider text-blue-300">
                      Top 3 Nearest Police Stations
                    </div>
                    {nearbyPolice.length === 0 ? (
                      <div className="text-xs text-slate-500 bg-elevated/60 rounded-xl p-3">
                        {loadingPlaces ? 'Finding nearest police stations...' : 'No police stations loaded yet — tap Refresh GPS.'}
                      </div>
                    ) : (
                      nearbyPolice.map((p) => (
                        <button
                          key={p.id}
                          onClick={() => {
                            setTab('routes');
                            computeRoutes({ id: p.id, name: p.name, address: p.address, category: 'Police', lat: p.lat, lng: p.lng });
                          }}
                          className="w-full text-left bg-elevated border border-blue-500/30 hover:border-blue-400 rounded-xl p-3 transition"
                        >
                          <div className="flex justify-between gap-2 text-xs">
                            <span className="font-semibold text-blue-200 truncate">{p.name}</span>
                            <span className="font-mono text-slate-300 shrink-0">{p.distanceKm} km</span>
                          </div>
                          <div className="text-[11px] text-slate-400 truncate mt-0.5">{p.address}{p.phone ? ` · ${p.phone}` : ''}</div>
                        </button>
                      ))
                    )}
                  </div>
                  <div className="space-y-2">
                    <div className="text-xs font-semibold uppercase tracking-wider text-rose-300">
                      Top 3 Nearest Hospitals
                    </div>
                    {nearbyHospitals.length === 0 ? (
                      <div className="text-xs text-slate-500 bg-elevated/60 rounded-xl p-3">
                        {loadingPlaces ? 'Finding nearest hospitals...' : 'No hospitals loaded yet — tap Refresh GPS.'}
                      </div>
                    ) : (
                      nearbyHospitals.map((h) => (
                        <button
                          key={h.id}
                          onClick={() => {
                            setTab('routes');
                            computeRoutes({ id: h.id, name: h.name, address: h.address, category: 'Hospital', lat: h.lat, lng: h.lng });
                          }}
                          className="w-full text-left bg-elevated border border-rose-500/30 hover:border-rose-400 rounded-xl p-3 transition"
                        >
                          <div className="flex justify-between gap-2 text-xs">
                            <span className="font-semibold text-rose-200 truncate">{h.name}</span>
                            <span className="font-mono text-slate-300 shrink-0">{h.distanceKm} km</span>
                          </div>
                          <div className="text-[11px] text-slate-400 truncate mt-0.5">{h.address}{h.phone ? ` · ${h.phone}` : ''}</div>
                        </button>
                      ))
                    )}
                  </div>
                </div>
              </div>

              <div className="sc-card p-5">
                <h3 className="font-semibold text-slate-100 mb-4">Live Emergency Tracking Timeline</h3>
                <SosTimeline sos={activeSos} />
              </div>
            </>
          )}

          {/* Quick Stats Row */}
          <div className="grid sm:grid-cols-3 gap-4">
            <div className="sc-card p-4">
              <div className="text-xs text-slate-400">Active Trusted Contacts</div>
              <div className="text-2xl font-bold text-white mt-1">
                {contacts.filter((c) => c.isActive).length} <span className="text-xs font-normal text-slate-500">/ {contacts.length}</span>
              </div>
            </div>
            <div className="sc-card p-4">
              <div className="text-xs text-slate-400">Past Incidents Logged</div>
              <div className="text-2xl font-bold text-white mt-1">{history.length}</div>
            </div>
            <div className="sc-card p-4">
              <div className="text-xs text-slate-400">Local Risk Zones Tracked</div>
              <div className="text-2xl font-bold text-white mt-1">
                {riskZones.length}{' '}
                <span className="text-xs font-normal text-rose-400">
                  ({riskZones.filter((z) => z.risk_level === 'HIGH').length} high)
                </span>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB: AI GUARD */}
      {tab === 'ai' && (
        <AiDetectionPanel
          onEscalateSos={async (payload) => {
            await triggerSosNow({ ...payload, isAutoTriggered: true });
          }}
        />
      )}

      {/* TAB: SAFE ROUTES */}
      {tab === 'routes' && (
        <div className="grid lg:grid-cols-12 gap-6">
          <div className="lg:col-span-5 space-y-4">
            <div className="sc-card p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h2 className="font-semibold text-slate-100">Destination & Risk Routing</h2>
                <div className="flex gap-1 bg-elevated p-0.5 rounded-lg border border-slate-800">
                  {(['walking', 'vehicle'] as const).map((m) => (
                    <button
                      key={m}
                      onClick={() => setTravelMode(m)}
                      className={`px-2.5 py-1 rounded-md text-xs font-semibold capitalize ${
                        travelMode === m ? 'bg-sky-500 text-slate-950' : 'text-slate-400'
                      }`}
                    >
                      {m}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wider text-blue-300">
                    Top 3 Nearest Police Stations
                  </span>
                  {loadingPlaces && <span className="text-[11px] text-slate-500">Scanning GPS...</span>}
                </div>
                <div className="space-y-1.5">
                  {nearbyPolice.length === 0 ? (
                    <div className="text-xs text-slate-500 bg-elevated/60 rounded-xl p-2.5">
                      {loadingPlaces ? 'Finding nearest police stations...' : 'No police stations found nearby — refresh GPS or search below.'}
                    </div>
                  ) : (
                    nearbyPolice.map((p) => (
                      <button
                        key={p.id}
                        onClick={() => computeRoutes({ id: p.id, name: p.name, address: p.address, category: 'Police', lat: p.lat, lng: p.lng })}
                        className="w-full text-left bg-elevated border border-blue-500/30 hover:border-blue-400 rounded-xl p-2.5 transition"
                      >
                        <div className="flex justify-between gap-2 text-xs">
                          <span className="font-semibold text-blue-200 truncate">{p.name}</span>
                          <span className="font-mono text-slate-300 shrink-0">{p.distanceKm} km</span>
                        </div>
                        <div className="text-[11px] text-slate-400 truncate">{p.address}{p.phone ? ` · ${p.phone}` : ''}</div>
                      </button>
                    ))
                  )}
                </div>

                <div className="text-xs font-semibold uppercase tracking-wider text-rose-300 pt-1">
                  Top 3 Nearest Hospitals
                </div>
                <div className="space-y-1.5">
                  {nearbyHospitals.length === 0 ? (
                    <div className="text-xs text-slate-500 bg-elevated/60 rounded-xl p-2.5">
                      {loadingPlaces ? 'Finding nearest hospitals...' : 'No hospitals found nearby — refresh GPS or search below.'}
                    </div>
                  ) : (
                    nearbyHospitals.map((h) => (
                      <button
                        key={h.id}
                        onClick={() => computeRoutes({ id: h.id, name: h.name, address: h.address, category: 'Hospital', lat: h.lat, lng: h.lng })}
                        className="w-full text-left bg-elevated border border-rose-500/30 hover:border-rose-400 rounded-xl p-2.5 transition"
                      >
                        <div className="flex justify-between gap-2 text-xs">
                          <span className="font-semibold text-rose-200 truncate">{h.name}</span>
                          <span className="font-mono text-slate-300 shrink-0">{h.distanceKm} km</span>
                        </div>
                        <div className="text-[11px] text-slate-400 truncate">{h.address}{h.phone ? ` · ${h.phone}` : ''}</div>
                      </button>
                    ))
                  )}
                </div>
              </div>

              <input
                className="sc-input"
                placeholder="Search destination (e.g., BART, Hospital, Police, Park)"
                value={destQuery}
                onChange={(e) => searchDests(e.target.value)}
              />

              <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                {destinations.map((d) => (
                  <button
                    key={d.id}
                    onClick={() => computeRoutes(d)}
                    className={`w-full text-left p-3 rounded-xl border transition ${
                      selectedDest?.id === d.id
                        ? 'bg-sky-500/15 border-sky-500/50'
                        : 'bg-elevated border-slate-800 hover:border-slate-700'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-sm text-slate-100">{d.name}</span>
                      <span className="sc-badge bg-slate-800 text-slate-300">{d.category}</span>
                    </div>
                    <div className="text-xs text-slate-400 mt-0.5">{d.address}</div>
                  </button>
                ))}
              </div>
            </div>

            {routes.length > 0 && (
              <div className="space-y-3">
                {routes.map((r) => (
                  <button
                    key={r.id}
                    onClick={() => setSelectedRouteId(r.id)}
                    className={`w-full text-left sc-card p-4 transition border ${
                      selectedRouteId === r.id ? 'border-emerald-500/60 bg-emerald-950/20' : 'border-slate-800'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-semibold text-sm text-slate-100 flex items-center gap-2">
                          {r.name}
                          {r.recommended && (
                            <span className="sc-badge bg-emerald-500/20 text-emerald-300 border border-emerald-500/40">
                              Recommended
                            </span>
                          )}
                        </div>
                        <div className="text-xs text-slate-400 mt-1">
                          {r.distanceKm} km · ~{r.etaMinutes} min ({travelMode})
                        </div>
                      </div>
                      <RiskBadge level={r.riskLevel} score={r.riskScore} />
                    </div>
                    <ul className="mt-2.5 space-y-1">
                      {r.recommendations.slice(0, 2).map((rec) => (
                        <li key={rec} className="text-[11px] text-slate-400 flex items-start gap-1.5">
                          <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0 mt-0.5" />
                          {rec}
                        </li>
                      ))}
                    </ul>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="lg:col-span-7 sc-card p-5 space-y-3">
            <h3 className="font-semibold text-slate-100">Candidate Route Comparison Map</h3>
            <SafetyMap
              center={selectedDest ? { lat: (coords.lat + selectedDest.lat) / 2, lng: (coords.lng + selectedDest.lng) / 2 } : coords}
              height="520px"
              markers={mapMarkers}
              riskZones={riskZones}
              routes={routes}
              selectedRouteId={selectedRouteId}
              onMapClick={(lat, lng) => setCoords({ lat, lng, accuracy: 8 })}
            />
          </div>
        </div>
      )}

      {/* TAB: CONTACTS */}
      {tab === 'contacts' && (
        <div className="grid lg:grid-cols-12 gap-6">
          <form onSubmit={addContact} className="lg:col-span-5 sc-card p-5 space-y-3 h-fit">
            <h2 className="font-semibold text-slate-100 flex items-center gap-2">
              <Plus className="w-4 h-4 text-sky-400" /> Add Trusted Contact
            </h2>
            <input className="sc-input" required placeholder="Full Name" value={newContact.name} onChange={(e) => setNewContact({ ...newContact, name: e.target.value })} />
            <div className="grid grid-cols-2 gap-2">
              <input className="sc-input" required placeholder="Relationship" value={newContact.relationship} onChange={(e) => setNewContact({ ...newContact, relationship: e.target.value })} />
              <select
                className="sc-input"
                value={newContact.channel}
                onChange={(e) => setNewContact({ ...newContact, channel: e.target.value as typeof newContact.channel })}
              >
                <option value="SMS">SMS</option>
                <option value="WHATSAPP">WhatsApp</option>
                <option value="PUSH">Push</option>
                <option value="EMAIL">Email</option>
                <option value="IN_APP">In-App</option>
              </select>
            </div>
            <input className="sc-input" required placeholder="Phone (+14155550123)" value={newContact.phone} onChange={(e) => setNewContact({ ...newContact, phone: e.target.value })} />
            <input className="sc-input" type="email" placeholder="Email (optional)" value={newContact.email} onChange={(e) => setNewContact({ ...newContact, email: e.target.value })} />
            <button type="submit" className="sc-btn-primary w-full">Save Trusted Contact</button>
          </form>

          <div className="lg:col-span-7 sc-card p-5 space-y-3">
            <h2 className="font-semibold text-slate-100">Priority Escalation Roster</h2>
            <div className="space-y-2.5">
              {contacts.map((c, idx) => (
                <div key={c.id} className="bg-elevated border border-slate-800 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-mono text-sky-400">#{idx + 1}</span>
                      <span className="font-semibold text-slate-100">{c.name}</span>
                      <span className="sc-badge bg-slate-800 text-slate-300">{c.relationship}</span>
                      <span className="sc-badge bg-sky-500/10 text-sky-300">{c.channel}</span>
                    </div>
                    <div className="text-xs text-slate-400 flex items-center gap-3">
                      <span className="flex items-center gap-1"><Phone className="w-3 h-3" /> {c.phone}</span>
                      {c.email && <span>{c.email}</span>}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button onClick={() => moveContact(idx, -1)} className="sc-btn-ghost p-2" title="Move Up"><ArrowUp className="w-3.5 h-3.5" /></button>
                    <button onClick={() => moveContact(idx, 1)} className="sc-btn-ghost p-2" title="Move Down"><ArrowDown className="w-3.5 h-3.5" /></button>
                    <button onClick={() => toggleContact(c)} className={`sc-btn-ghost text-xs py-1.5 px-2.5 ${c.isActive ? 'text-emerald-300' : 'text-slate-500'}`}>
                      {c.isActive ? 'Active' : 'Paused'}
                    </button>
                    <Link to={`/track/${c.accessToken}`} className="sc-btn-ghost text-xs py-1.5 px-2.5">Track Link</Link>
                    <button onClick={() => deleteContact(c.id)} className="sc-btn-ghost p-2 text-rose-400" title="Remove"><Trash2 className="w-3.5 h-3.5" /></button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB: HISTORY */}
      {tab === 'history' && (
        <div className="space-y-5">
          <div className="sc-card p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="font-semibold text-slate-100">Emergency History</h2>
              <select className="sc-input w-44" value={historyFilter} onChange={(e) => setHistoryFilter(e.target.value)}>
                <option value="ALL">All Statuses</option>
                <option value="SAFE_CONFIRMED">Safe Confirmed</option>
                <option value="RESOLVED">Resolved</option>
                <option value="CANCELLED">Cancelled</option>
                <option value="NOTIFIED">Active / Notified</option>
              </select>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="text-slate-500 border-b border-slate-800">
                  <tr>
                    <th className="py-2 pr-4">Trigger</th>
                    <th className="py-2 pr-4">Location</th>
                    <th className="py-2 pr-4">Status</th>
                    <th className="py-2 pr-4">Responder</th>
                    <th className="py-2 pr-4">When</th>
                    <th className="py-2 text-right">Replay</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/60">
                  {history
                    .filter((h) => historyFilter === 'ALL' || h.status === historyFilter)
                    .map((h) => (
                      <tr key={h.id} className="text-slate-300">
                        <td className="py-3 pr-4 font-semibold">{h.triggerType.replace(/_/g, ' ')}</td>
                        <td className="py-3 pr-4 text-slate-400">{h.addressLabel}</td>
                        <td className="py-3 pr-4"><StatusBadge status={h.status} /></td>
                        <td className="py-3 pr-4">{h.volunteerName ?? '—'}</td>
                        <td className="py-3 pr-4 text-slate-500">{formatRelativeTime(h.triggeredAt)}</td>
                        <td className="py-3 text-right">
                          <button onClick={() => openHistoryReplay(h.id)} className="text-sky-400 hover:underline font-semibold">
                            View Timeline
                          </button>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>

          {selectedHistorySos && (
            <div className="sc-card p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold text-slate-100">Incident Replay — {selectedHistorySos.addressLabel}</h3>
                <button onClick={() => setSelectedHistorySos(null)} className="sc-btn-ghost text-xs py-1 px-2.5">Close</button>
              </div>
              <SosTimeline sos={selectedHistorySos} />
            </div>
          )}
        </div>
      )}

      {/* TAB: PROFILE */}
      {tab === 'profile' && (
        <form onSubmit={saveProfile} className="sc-card p-6 max-w-2xl space-y-4">
          <h2 className="font-semibold text-slate-100">Profile & Medical Safety Notes</h2>
          <div className="grid sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs text-slate-400 mb-1">Full Name</label>
              <input className="sc-input" value={profileForm.fullName} onChange={(e) => setProfileForm({ ...profileForm, fullName: e.target.value })} />
            </div>
            <div>
              <label className="block text-xs text-slate-400 mb-1">Phone</label>
              <input className="sc-input" value={profileForm.phone} onChange={(e) => setProfileForm({ ...profileForm, phone: e.target.value })} />
            </div>
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Medical Notes (shared with assigned responder during SOS)</label>
            <textarea className="sc-input min-h-[80px]" value={profileForm.medicalNotes} onChange={(e) => setProfileForm({ ...profileForm, medicalNotes: e.target.value })} />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Safety & Commute Notes</label>
            <textarea className="sc-input min-h-[80px]" value={profileForm.safetyNotes} onChange={(e) => setProfileForm({ ...profileForm, safetyNotes: e.target.value })} />
          </div>
          <div>
            <label className="block text-xs text-slate-400 mb-1">Update Cancel PIN (optional, 4–6 digits)</label>
            <input className="sc-input w-40 font-mono" maxLength={6} placeholder="••••" value={profileForm.cancelPin} onChange={(e) => setProfileForm({ ...profileForm, cancelPin: e.target.value.replace(/\D/g, '') })} />
          </div>
          <div className="pt-2">
            <button type="submit" className="sc-btn-primary">Save Changes</button>
          </div>
        </form>
      )}
    </AppShell>
  );
};
