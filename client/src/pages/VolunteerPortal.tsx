import React, { useCallback, useEffect, useState } from 'react';
import {
  CheckCircle2,
  ClipboardCheck,
  Clock,
  FileUp,
  Lock,
  MapPin,
  Navigation,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from 'lucide-react';
import { AppShell } from '../components/AppShell';
import { SafetyMap, type MapMarker } from '../components/SafetyMap';
import { StatusBadge, formatRelativeTime } from '../components/StatusBadges';
import { useAuth } from '../context/AuthContext';
import { triggerAlertCue } from '../lib/alerts';
import { apiFetch, resolveApiAssetUrl } from '../lib/api';
import { connectRealtimeSocket } from '../lib/ws';

interface VolunteerFullProfile {
  userId: string;
  addressLine: string;
  city: string;
  state: string;
  postalCode: string;
  govIdLast4: string;
  idDocUrl: string | null;
  addressProofUrl: string | null;
  profilePhotoUrl: string | null;
  serviceTypes: Array<'FIRST_AID' | 'TRANSPORT' | 'RESCUE'>;
  availability: 'AVAILABLE' | 'BUSY' | 'OFFLINE';
  verificationStatus: 'UNSUBMITTED' | 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';
  rejectionReason: string | null;
  bio: string;
  rating: number;
  completedAssists: number;
}

interface DispatchRequest {
  dispatchId: string;
  sosAlertId: string;
  status: string;
  sosStatus: string;
  triggerType: string;
  distanceKm: number;
  etaMinutes: number;
  addressLabel: string;
  latitude: number;
  longitude: number;
  note: string;
  voiceTranscript?: string;
  triggeredAt: string;
  userName: string;
  userPhone: string;
  userEmail?: string;
  medicalNotes: string;
  safetyNotes?: string;
  emergencyContacts?: Array<{ name: string; relationship: string; phone: string; email: string; priority: number }>;
  claimedByOther: boolean;
}

interface HistoryRow {
  dispatchId: string;
  sosAlertId: string;
  status: string;
  sosStatus: string;
  triggerType: string;
  distanceKm: number;
  addressLabel: string;
  notes: string;
  declineReason: string | null;
  notifiedAt: string;
  completedAt: string | null;
}

const SERVICE_OPTIONS: Array<{ id: 'FIRST_AID' | 'TRANSPORT' | 'RESCUE'; label: string }> = [
  { id: 'FIRST_AID', label: 'First Aid' },
  { id: 'TRANSPORT', label: 'Transport' },
  { id: 'RESCUE', label: 'Rescue' },
];

export const VolunteerPortal: React.FC = () => {
  const { user, refreshSession } = useAuth();
  const [wsConnected, setWsConnected] = useState(false);
  const [tab, setTab] = useState<'dispatch' | 'kyc' | 'history'>('dispatch');
  const [profile, setProfile] = useState<VolunteerFullProfile | null>(null);
  const [requests, setRequests] = useState<DispatchRequest[]>([]);
  const [gated, setGated] = useState(false);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [selectedReq, setSelectedReq] = useState<DispatchRequest | null>(null);
  const [volCoords, setVolCoords] = useState<{ lat: number; lng: number } | null>(null);
  const [gpsLabel, setGpsLabel] = useState('Acquiring live GPS...');
  const [notificationTick, setNotificationTick] = useState(0);
  const [toast, setToast] = useState<string | null>(null);

  const [kycForm, setKycForm] = useState({
    fullName: user?.fullName ?? '',
    phone: user?.phone ?? '',
    addressLine: '',
    city: '',
    state: '',
    postalCode: '',
    govIdLast4: '',
    bio: '',
    serviceTypes: ['FIRST_AID'] as Array<'FIRST_AID' | 'TRANSPORT' | 'RESCUE'>,
  });
  const [files, setFiles] = useState<{ idDoc?: File; addressProof?: File; profilePhoto?: File }>({});

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 4000);
  };

  const loadData = useCallback(async () => {
    try {
      const [pRes, rRes, hRes] = await Promise.all([
        apiFetch<{ profile: VolunteerFullProfile }>('/volunteer/profile'),
        apiFetch<{ gated: boolean; requests: DispatchRequest[] }>('/volunteer/requests'),
        apiFetch<{ history: HistoryRow[] }>('/volunteer/history'),
      ]);
      setProfile(pRes.profile);
      setGated(rRes.gated);
      setRequests(rRes.requests);
      setHistory(hRes.history);
      if (rRes.gated) setTab('kyc');
      if (rRes.requests.length > 0 && !selectedReq) {
        setSelectedReq(rRes.requests[0]);
      }
      setKycForm((prev) => ({
        ...prev,
        addressLine: pRes.profile.addressLine,
        city: pRes.profile.city,
        state: pRes.profile.state,
        postalCode: pRes.profile.postalCode,
        govIdLast4: pRes.profile.govIdLast4,
        bio: pRes.profile.bio,
        serviceTypes: pRes.profile.serviceTypes.length > 0 ? pRes.profile.serviceTypes : prev.serviceTypes,
      }));
    } catch {
      // ignore
    }
  }, []);

  // Location-first: capture live volunteer GPS on load and stream while on duty/assigned
  const pushLiveLocation = useCallback(() => {
    if (!navigator.geolocation) {
      setGpsLabel('Geolocation unavailable');
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        const lat = Number(pos.coords.latitude.toFixed(6));
        const lng = Number(pos.coords.longitude.toFixed(6));
        const accuracy = Math.round(pos.coords.accuracy);
        setVolCoords({ lat, lng });
        setGpsLabel(`Live GPS (±${accuracy}m)`);
        apiFetch('/volunteer/location', { method: 'POST', body: JSON.stringify({ lat, lng, accuracy }) }).catch(() => undefined);
      },
      () => setGpsLabel('Enable GPS for nearest-dispatch matching'),
      { enableHighAccuracy: true, timeout: 8000 }
    );
  }, []);

  useEffect(() => {
    loadData();
    pushLiveLocation();
    const t = window.setInterval(pushLiveLocation, 12000);
    return () => window.clearInterval(t);
  }, [loadData, pushLiveLocation]);

  useEffect(() => {
    return connectRealtimeSocket(
      (msg) => {
        if (['SOS_CREATED', 'SOS_UPDATED', 'VOLUNTEER_VERIFIED'].includes(msg.type)) {
          loadData();
          refreshSession().catch(() => undefined);
          setNotificationTick((n) => n + 1);
          if (msg.type === 'SOS_CREATED') {
            showToast('New nearby SOS dispatch request received!');
            triggerAlertCue('SOS');
          }
          if (msg.type === 'VOLUNTEER_VERIFIED') {
            showToast('Your volunteer verification status was updated by Admin.');
            triggerAlertCue('UPDATE');
          }
        }
      },
      { onStatusChange: setWsConnected }
    );
  }, [loadData, refreshSession]);

  const setAvailability = async (next: 'AVAILABLE' | 'BUSY' | 'OFFLINE') => {
    try {
      await apiFetch('/volunteer/availability', {
        method: 'PATCH',
        body: JSON.stringify({ availability: next }),
      });
      setProfile((p) => (p ? { ...p, availability: next } : p));
      showToast(`Duty status set to ${next}.`);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to update availability.');
    }
  };

  const acceptRequest = async (sosId: string) => {
    try {
      await apiFetch(`/volunteer/requests/${sosId}/accept`, { method: 'POST' });
      showToast('Emergency accepted! Live user details & route unlocked.');
      await loadData();
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Could not accept request.');
      await loadData();
    }
  };

  const declineRequest = async (sosId: string) => {
    await apiFetch(`/volunteer/requests/${sosId}/decline`, {
      method: 'POST',
      body: JSON.stringify({ reason: 'Currently unable to reach incident quickly' }),
    });
    showToast('Request declined.');
    await loadData();
  };

  const updateDispatchStatus = async (sosId: string, status: 'EN_ROUTE' | 'ON_SCENE' | 'ASSISTED' | 'COMPLETED') => {
    await apiFetch(`/volunteer/requests/${sosId}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    showToast(`Status updated to ${status.replace('_', ' ')}.`);
    await loadData();
  };

  const toggleService = (id: 'FIRST_AID' | 'TRANSPORT' | 'RESCUE') => {
    setKycForm((prev) => ({
      ...prev,
      serviceTypes: prev.serviceTypes.includes(id)
        ? prev.serviceTypes.filter((s) => s !== id)
        : [...prev.serviceTypes, id],
    }));
  };

  const submitKyc = async (e: React.FormEvent) => {
    e.preventDefault();
    const fd = new FormData();
    fd.append('fullName', kycForm.fullName);
    fd.append('phone', kycForm.phone);
    fd.append('addressLine', kycForm.addressLine);
    fd.append('city', kycForm.city);
    fd.append('state', kycForm.state);
    fd.append('postalCode', kycForm.postalCode);
    fd.append('govIdLast4', kycForm.govIdLast4);
    fd.append('bio', kycForm.bio);
    fd.append('serviceTypes', JSON.stringify(kycForm.serviceTypes));
    if (files.idDoc) fd.append('idDoc', files.idDoc);
    if (files.addressProof) fd.append('addressProof', files.addressProof);
    if (files.profilePhoto) fd.append('profilePhoto', files.profilePhoto);

    const res = await apiFetch<{ profile: VolunteerFullProfile }>('/volunteer/onboarding', {
      method: 'POST',
      body: fd,
    });
    setProfile(res.profile);
    showToast('KYC verification application submitted for Admin review.');
    await loadData();
  };

  const markers: MapMarker[] = [];
  if (volCoords) {
    markers.push({ id: 'vol-me', lat: volCoords.lat, lng: volCoords.lng, label: 'Your Live Location', sublabel: gpsLabel, kind: 'volunteer' });
  }
  if (selectedReq) {
    markers.push({
      id: 'sos',
      lat: selectedReq.latitude,
      lng: selectedReq.longitude,
      label: `SOS · ${selectedReq.userName}`,
      sublabel: selectedReq.addressLabel,
      kind: 'sos',
    });
  }

  const volBottomNav = (
    <nav className="md:hidden fixed bottom-0 left-0 right-0 z-30 sc-glass-bar border-t safe-pb px-3 pt-1.5">
      <div className="grid grid-cols-3 gap-1 max-w-md mx-auto">
        {[
          { id: 'dispatch', label: `Dispatch (${requests.length})`, icon: <Navigation className="w-4 h-4" /> },
          { id: 'kyc', label: 'KYC', icon: <ClipboardCheck className="w-4 h-4" /> },
          { id: 'history', label: 'History', icon: <Clock className="w-4 h-4" /> },
        ].map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id as typeof tab)}
            className={`flex flex-col items-center justify-center py-2 rounded-2xl transition ${
              tab === t.id ? 'bg-emerald-500/15 text-emerald-300' : 'text-slate-400'
            }`}
          >
            {t.icon}
            <span className="text-[10px] font-bold mt-1">{t.label}</span>
          </button>
        ))}
      </div>
    </nav>
  );

  return (
    <AppShell
      title="Volunteer Responder Hub"
      subtitle={`Location-first dispatch · ${gpsLabel}`}
      wsConnected={wsConnected}
      bottomNav={volBottomNav}
      notificationTick={notificationTick}
    >
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 bg-slate-900 border border-emerald-500/50 text-slate-100 px-4 py-3 rounded-xl shadow-2xl text-sm max-w-sm">
          {toast}
        </div>
      )}

      {/* Duty Status Bar */}
      <div className="sc-card p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-3">
          <StatusBadge status={profile?.verificationStatus ?? 'PENDING'} />
          <div className="text-sm text-slate-300">
            Services:{' '}
            <span className="font-semibold text-white">
              {profile?.serviceTypes.length ? profile.serviceTypes.map((s) => s.replace('_', ' ')).join(', ') : 'None selected'}
            </span>
          </div>
          <span className="text-xs text-slate-400">
            Assists: <strong className="text-slate-200">{profile?.completedAssists ?? 0}</strong> · Rating:{' '}
            <strong className="text-amber-300">{profile?.rating?.toFixed(2) ?? '5.00'}</strong>
          </span>
        </div>

        <div className="flex items-center gap-2">
          {(['AVAILABLE', 'BUSY', 'OFFLINE'] as const).map((status) => (
            <button
              key={status}
              onClick={() => setAvailability(status)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold border transition ${
                profile?.availability === status
                  ? status === 'AVAILABLE'
                    ? 'bg-emerald-500 text-slate-950 border-emerald-400'
                    : status === 'BUSY'
                      ? 'bg-amber-500 text-slate-950 border-amber-400'
                      : 'bg-slate-600 text-white border-slate-500'
                  : 'bg-elevated border-slate-800 text-slate-400 hover:text-slate-200'
              }`}
            >
              {status}
            </button>
          ))}
        </div>
      </div>

      {/* Desktop Tabs (Mobile uses sticky bottom bar) */}
      <div className="hidden md:flex gap-2">
        {[
          { id: 'dispatch', label: `Live Dispatch (${requests.length})`, icon: <Navigation className="w-4 h-4" /> },
          { id: 'kyc', label: 'KYC & Services', icon: <ClipboardCheck className="w-4 h-4" /> },
          { id: 'history', label: 'History', icon: <Clock className="w-4 h-4" /> },
        ].map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id as typeof tab)}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold border transition ${
              tab === t.id
                ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300'
                : 'bg-surface border-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            {t.icon} {t.label}
          </button>
        ))}
      </div>

      {/* DISPATCH TAB */}
      {tab === 'dispatch' && (
        <>
          {gated ? (
            <div className="sc-card p-8 text-center space-y-3 border-amber-500/30 bg-amber-950/10">
              <Lock className="w-10 h-10 text-amber-400 mx-auto" />
              <h2 className="text-lg font-bold text-white">Dispatch Locked Pending Admin Approval</h2>
              <p className="text-sm text-slate-400 max-w-lg mx-auto">
                Your verification status is <strong>{profile?.verificationStatus}</strong>. For victim safety & PII
                protection, only Admin-approved volunteers can view live SOS requests or accept dispatches.
              </p>
              {profile?.rejectionReason && (
                <div className="text-xs text-rose-300 bg-rose-500/10 border border-rose-500/30 rounded-xl p-3 max-w-md mx-auto">
                  Rejection Reason: {profile.rejectionReason}
                </div>
              )}
              <button onClick={() => setTab('kyc')} className="sc-btn-primary">
                Complete / Update KYC Submission
              </button>
            </div>
          ) : (
            <div className="grid lg:grid-cols-12 gap-6">
              <div className="lg:col-span-5 space-y-3">
                {requests.length === 0 ? (
                  <div className="sc-card p-8 text-center text-slate-400 text-sm">
                    <ShieldCheck className="w-8 h-8 text-emerald-400 mx-auto mb-2" />
                    No active SOS requests within your geofence right now.
                  </div>
                ) : (
                  requests.map((r) => (
                    <div
                      key={r.dispatchId}
                      onClick={() => setSelectedReq(r)}
                      className={`sc-card p-4 cursor-pointer transition space-y-3 border ${
                        selectedReq?.dispatchId === r.dispatchId ? 'border-rose-500/60 bg-rose-950/15' : 'border-slate-800'
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <div className="text-xs font-bold text-rose-300 uppercase tracking-wider">
                            {r.triggerType.replace(/_/g, ' ')}
                          </div>
                          <div className="font-semibold text-white mt-0.5">{r.userName}</div>
                          <div className="text-xs text-slate-400 font-mono">{r.userPhone}</div>
                        </div>
                        <StatusBadge status={r.status} />
                      </div>

                      <div className="text-xs text-slate-300 flex items-center gap-1.5">
                        <MapPin className="w-3.5 h-3.5 text-sky-400 shrink-0" />
                        {r.addressLabel} · <strong>{r.distanceKm} km</strong> (~{r.etaMinutes} min)
                      </div>

                      {r.voiceTranscript && (
                        <div className="text-[11px] text-rose-100 bg-rose-500/15 border border-rose-500/40 rounded-lg px-2.5 py-2">
                          <div className="text-[10px] font-bold uppercase tracking-wider text-rose-300 mb-0.5">
                            Live Voice Transcript
                          </div>
                          "{r.voiceTranscript}"
                        </div>
                      )}
                      {r.medicalNotes && (
                        <div className="text-[11px] text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-lg px-2.5 py-1.5">
                          <strong>Medical Notes:</strong> {r.medicalNotes}
                        </div>
                      )}
                      {r.userEmail && (
                        <div className="text-[11px] text-slate-300">
                          <strong>Email:</strong> {r.userEmail}
                        </div>
                      )}
                      {r.safetyNotes && (
                        <div className="text-[11px] text-slate-300">
                          <strong>Safety Notes:</strong> {r.safetyNotes}
                        </div>
                      )}
                      {r.emergencyContacts && r.emergencyContacts.length > 0 && (
                        <div className="bg-elevated border border-emerald-500/30 rounded-lg p-2.5 space-y-1">
                          <div className="text-[10px] font-bold uppercase tracking-wider text-emerald-300">
                            User Emergency Contacts (Unlocked)
                          </div>
                          {r.emergencyContacts.map((ec) => (
                            <div key={ec.phone} className="text-[11px] text-slate-200 flex justify-between gap-2">
                              <span>{ec.name} <span className="text-slate-500">({ec.relationship})</span></span>
                              <span className="font-mono text-sky-300">{ec.phone}</span>
                            </div>
                          ))}
                        </div>
                      )}

                      {r.status === 'NOTIFIED' && !r.claimedByOther && (
                        <div className="flex gap-2 pt-1">
                          <button onClick={(e) => { e.stopPropagation(); acceptRequest(r.sosAlertId); }} className="sc-btn-safe flex-1 py-2 text-xs">
                            <CheckCircle2 className="w-3.5 h-3.5" /> Accept & Claim
                          </button>
                          <button onClick={(e) => { e.stopPropagation(); declineRequest(r.sosAlertId); }} className="sc-btn-ghost py-2 text-xs text-rose-300">
                            <XCircle className="w-3.5 h-3.5" /> Decline
                          </button>
                        </div>
                      )}

                      {r.status === 'ACCEPTED' && (
                        <button onClick={(e) => { e.stopPropagation(); updateDispatchStatus(r.sosAlertId, 'EN_ROUTE'); }} className="sc-btn-primary w-full py-2 text-xs">
                          Mark En Route
                        </button>
                      )}
                      {r.status === 'EN_ROUTE' && (
                        <button onClick={(e) => { e.stopPropagation(); updateDispatchStatus(r.sosAlertId, 'ON_SCENE'); }} className="sc-btn-primary w-full py-2 text-xs">
                          Mark On Scene
                        </button>
                      )}
                      {r.status === 'ON_SCENE' && (
                        <button onClick={(e) => { e.stopPropagation(); updateDispatchStatus(r.sosAlertId, 'ASSISTED'); }} className="sc-btn-safe w-full py-2 text-xs">
                          Mark Assisted
                        </button>
                      )}
                      {r.status === 'ASSISTED' && (
                        <button onClick={(e) => { e.stopPropagation(); updateDispatchStatus(r.sosAlertId, 'COMPLETED'); }} className="sc-btn-safe w-full py-2 text-xs">
                          Complete Response
                        </button>
                      )}
                    </div>
                  ))
                )}
              </div>

              <div className="lg:col-span-7 sc-card p-5 space-y-3">
                <h3 className="font-semibold text-slate-100 flex items-center gap-2">
                  <ShieldAlert className="w-4 h-4 text-rose-400" />
                  Live User Location Telemetry
                </h3>
                <SafetyMap
                  center={
                    selectedReq
                      ? { lat: selectedReq.latitude, lng: selectedReq.longitude }
                      : volCoords ?? { lat: 20.5937, lng: 78.9629 }
                  }
                  height="430px"
                  markers={markers}
                />
              </div>
            </div>
          )}
        </>
      )}

      {/* KYC TAB */}
      {tab === 'kyc' && (
        <div className="grid lg:grid-cols-12 gap-6">
          <form onSubmit={submitKyc} className="lg:col-span-7 sc-card p-6 space-y-4">
            <h2 className="font-semibold text-slate-100">Onboarding & Verification Submission</h2>

            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-400 mb-1">Full Name</label>
                <input className="sc-input" value={kycForm.fullName} onChange={(e) => setKycForm({ ...kycForm, fullName: e.target.value })} />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Phone</label>
                <input className="sc-input" value={kycForm.phone} onChange={(e) => setKycForm({ ...kycForm, phone: e.target.value })} />
              </div>
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1">Street Address</label>
              <input className="sc-input" required value={kycForm.addressLine} onChange={(e) => setKycForm({ ...kycForm, addressLine: e.target.value })} />
            </div>

            <div className="grid sm:grid-cols-3 gap-3">
              <input className="sc-input" required placeholder="City" value={kycForm.city} onChange={(e) => setKycForm({ ...kycForm, city: e.target.value })} />
              <input className="sc-input" required placeholder="State" value={kycForm.state} onChange={(e) => setKycForm({ ...kycForm, state: e.target.value })} />
              <input className="sc-input" required placeholder="Postal Code" value={kycForm.postalCode} onChange={(e) => setKycForm({ ...kycForm, postalCode: e.target.value })} />
            </div>

            <div className="grid sm:grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-slate-400 mb-1">Gov ID Last 4 Digits</label>
                <input className="sc-input font-mono" maxLength={4} value={kycForm.govIdLast4} onChange={(e) => setKycForm({ ...kycForm, govIdLast4: e.target.value })} />
              </div>
              <div>
                <label className="block text-xs text-slate-400 mb-1">Service Types</label>
                <div className="flex gap-1.5">
                  {SERVICE_OPTIONS.map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => toggleService(opt.id)}
                      className={`flex-1 py-2 rounded-lg text-[11px] font-semibold border ${
                        kycForm.serviceTypes.includes(opt.id)
                          ? 'bg-emerald-500/20 border-emerald-500/50 text-emerald-300'
                          : 'bg-elevated border-slate-800 text-slate-400'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div>
              <label className="block text-xs text-slate-400 mb-1">Experience / Responder Bio</label>
              <textarea className="sc-input min-h-[70px]" value={kycForm.bio} onChange={(e) => setKycForm({ ...kycForm, bio: e.target.value })} />
            </div>

            <div className="grid sm:grid-cols-3 gap-3 pt-1">
              {[
                { key: 'idDoc' as const, label: 'Identity Document' },
                { key: 'addressProof' as const, label: 'Address Proof' },
                { key: 'profilePhoto' as const, label: 'Profile Photo' },
              ].map((u) => (
                <label key={u.key} className="bg-elevated border border-dashed border-slate-700 hover:border-sky-500/60 rounded-xl p-3 text-center cursor-pointer transition">
                  <FileUp className="w-5 h-5 text-sky-400 mx-auto mb-1" />
                  <div className="text-[11px] font-semibold text-slate-200">{u.label}</div>
                  <div className="text-[10px] text-slate-500 truncate mt-0.5">{files[u.key]?.name ?? 'PNG / JPG / PDF'}</div>
                  <input
                    type="file"
                    className="hidden"
                    accept=".png,.jpg,.jpeg,.pdf,.svg,.webp"
                    onChange={(e) => setFiles((prev) => ({ ...prev, [u.key]: e.target.files?.[0] }))}
                  />
                </label>
              ))}
            </div>

            <button type="submit" className="sc-btn-primary w-full">Submit Verification Package</button>
          </form>

          <div className="lg:col-span-5 sc-card p-5 space-y-4 h-fit">
            <h3 className="font-semibold text-slate-100">Uploaded Verification Documents (Signed URLs)</h3>
            {[
              { label: 'Identity Verification', url: profile?.idDocUrl },
              { label: 'Address Proof', url: profile?.addressProofUrl },
              { label: 'Profile Photo', url: profile?.profilePhotoUrl },
            ].map((doc) => (
              <div key={doc.label} className="bg-elevated border border-slate-800 rounded-xl p-3 space-y-2">
                <div className="text-xs font-semibold text-slate-300">{doc.label}</div>
                {doc.url ? (
                  <img
                    src={resolveApiAssetUrl(doc.url) ?? ''}
                    alt={doc.label}
                    className="w-full h-32 object-cover rounded-lg border border-slate-700 bg-slate-950"
                  />
                ) : (
                  <div className="text-[11px] text-slate-500 py-4 text-center">Not yet uploaded</div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* HISTORY TAB */}
      {tab === 'history' && (
        <div className="sc-card p-5">
          <h2 className="font-semibold text-slate-100 mb-3">Previous Assistance History</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-slate-500 border-b border-slate-800">
                <tr>
                  <th className="py-2 pr-4">Trigger</th>
                  <th className="py-2 pr-4">Location</th>
                  <th className="py-2 pr-4">Distance</th>
                  <th className="py-2 pr-4">Dispatch Status</th>
                  <th className="py-2 pr-4">Notified</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {history.map((h) => (
                  <tr key={h.dispatchId} className="text-slate-300">
                    <td className="py-3 pr-4 font-semibold">{h.triggerType.replace(/_/g, ' ')}</td>
                    <td className="py-3 pr-4 text-slate-400">{h.addressLabel}</td>
                    <td className="py-3 pr-4 font-mono">{h.distanceKm} km</td>
                    <td className="py-3 pr-4"><StatusBadge status={h.status} /></td>
                    <td className="py-3 pr-4 text-slate-500">{formatRelativeTime(h.notifiedAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </AppShell>
  );
};
