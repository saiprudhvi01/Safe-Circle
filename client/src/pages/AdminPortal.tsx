import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Activity,
  CheckCircle2,
  Download,
  FileText,
  History,
  Radio,
  ShieldCheck,
  Users,
  XCircle,
} from 'lucide-react';
import { AppShell } from '../components/AppShell';
import { SafetyMap, type MapMarker } from '../components/SafetyMap';
import { SosTimeline } from '../components/SosTimeline';
import { StatusBadge, formatRelativeTime } from '../components/StatusBadges';
import { apiFetch, getApiBase, getAccessToken, resolveApiAssetUrl } from '../lib/api';
import type { RiskZone, SosDetail } from '../lib/types';
import { connectRealtimeSocket } from '../lib/ws';

type AdminTab = 'ops' | 'verifications' | 'incidents' | 'users' | 'audit';

interface Kpis {
  activeSos: number;
  pendingVerifications: number;
  onlineVolunteers: number;
  totalUsers: number;
  totalIncidents: number;
  falseAlarmRate: number;
  avgResponseMinutes: number;
}

interface AdminVolunteer {
  userId: string;
  fullName: string;
  email: string;
  phone: string;
  addressLine: string;
  city: string;
  state: string;
  postalCode: string;
  govIdLast4: string;
  idDocUrl: string | null;
  addressProofUrl: string | null;
  profilePhotoUrl: string | null;
  serviceTypes: string[];
  availability: string;
  verificationStatus: string;
  rejectionReason: string | null;
  bio: string;
  completedAssists: number;
  lastLat?: number;
  lastLng?: number;
}

interface AdminUser {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  status: 'ACTIVE' | 'SUSPENDED';
  sosCount: number;
  lastLocationAt: string | null;
}

interface AdminIncident {
  id: string;
  sosAlertId: string;
  status: string;
  sosStatus: string;
  severity: string;
  triggerType: string;
  summary: string;
  adminNotes: string;
  userName: string;
  volunteerName: string | null;
  addressLabel: string;
  shareToken: string;
  openedAt: string;
}

interface AuditLogRow {
  id: string;
  actorRole: string;
  action: string;
  entityType: string;
  entityId: string | null;
  details: Record<string, unknown>;
  createdAt: string;
}

export const AdminPortal: React.FC = () => {
  const [tab, setTab] = useState<AdminTab>('ops');
  const [wsConnected, setWsConnected] = useState(false);
  const [kpis, setKpis] = useState<Kpis | null>(null);
  const [liveAlerts, setLiveAlerts] = useState<SosDetail[]>([]);
  const [selectedSos, setSelectedSos] = useState<SosDetail | null>(null);
  const [volunteers, setVolunteers] = useState<AdminVolunteer[]>([]);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [userSearch, setUserSearch] = useState('');
  const [incidents, setIncidents] = useState<AdminIncident[]>([]);
  const [incFilter, setIncFilter] = useState('ALL');
  const [incSearch, setIncSearch] = useState('');
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);
  const [riskZones, setRiskZones] = useState<RiskZone[]>([]);
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({});
  const [briefing, setBriefing] = useState<{ incidentId: string; engine: string; headline: string; briefing: string; recommendedAction: string } | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const showToast = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 4000);
  };

  const loadAll = useCallback(async () => {
    try {
      const [kpiRes, liveRes, volRes, usrRes, incRes, audRes, zoneRes] = await Promise.all([
        apiFetch<{ kpis: Kpis }>('/admin/kpis'),
        apiFetch<{ alerts: SosDetail[] }>('/admin/sos/live'),
        apiFetch<{ volunteers: AdminVolunteer[] }>('/admin/volunteers'),
        apiFetch<{ users: AdminUser[] }>(`/admin/users?q=${encodeURIComponent(userSearch)}`),
        apiFetch<{ incidents: AdminIncident[] }>(`/admin/incidents?status=${incFilter}&q=${encodeURIComponent(incSearch)}`),
        apiFetch<{ logs: AuditLogRow[] }>('/admin/audit-logs'),
        apiFetch<{ zones: RiskZone[] }>('/location/risk-zones'),
      ]);
      setKpis(kpiRes.kpis);
      setLiveAlerts(liveRes.alerts);
      setVolunteers(volRes.volunteers);
      setUsers(usrRes.users);
      setIncidents(incRes.incidents);
      setAuditLogs(audRes.logs);
      setRiskZones(zoneRes.zones);
      if (liveRes.alerts.length > 0 && !selectedSos) {
        setSelectedSos(liveRes.alerts[0]);
      }
    } catch {
      // ignore
    }
  }, [userSearch, incFilter, incSearch]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  useEffect(() => {
    return connectRealtimeSocket(
      (msg) => {
        if (['SOS_CREATED', 'SOS_UPDATED', 'VOLUNTEER_APPLICATION_UPDATED', 'VOLUNTEER_STATUS_CHANGED'].includes(msg.type)) {
          loadAll();
          if (msg.type === 'SOS_CREATED') showToast('New live SOS alert triggered!');
        }
      },
      { onStatusChange: setWsConnected }
    );
  }, [loadAll]);

  const verifyVolunteer = async (volId: string, decision: 'APPROVED' | 'REJECTED' | 'SUSPENDED') => {
    const reason = rejectReasons[volId] || (decision === 'REJECTED' ? 'Submitted KYC documents could not be verified.' : undefined);
    await apiFetch(`/admin/volunteers/${volId}/verify`, {
      method: 'POST',
      body: JSON.stringify({ decision, reason }),
    });
    showToast(`Volunteer marked ${decision}.`);
    loadAll();
  };

  const toggleUserStatus = async (u: AdminUser) => {
    const next = u.status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    await apiFetch(`/admin/users/${u.id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status: next }),
    });
    showToast(`${u.fullName} is now ${next}.`);
    loadAll();
  };

  const updateIncidentStatus = async (incId: string, status: string) => {
    await apiFetch(`/admin/incidents/${incId}`, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    });
    showToast(`Incident status updated to ${status}.`);
    loadAll();
  };

  const generateIncidentBriefing = async (incId: string) => {
    const res = await apiFetch<{
      engine: string;
      summary: { headline: string; briefing: string; recommendedAction: string };
    }>(`/admin/incidents/${incId}/summary`, { method: 'POST' });
    setBriefing({ incidentId: incId, engine: res.engine, ...res.summary });
  };

  const exportIncidents = async (format: 'csv' | 'json') => {
    const res = await fetch(`${getApiBase()}/admin/incidents/export?format=${format}`, {
      headers: { Authorization: `Bearer ${getAccessToken()}` },
    });
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `safecircle-incidents.${format}`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const mapMarkers: MapMarker[] = [
    ...liveAlerts.map((a) => ({
      id: a.id,
      lat: a.latitude,
      lng: a.longitude,
      label: `SOS: ${a.userName}`,
      sublabel: `${a.triggerType} · ${a.status}`,
      kind: 'sos' as const,
    })),
    ...volunteers
      .filter((v) => v.verificationStatus === 'APPROVED' && v.lastLat && v.lastLng)
      .map((v) => ({
        id: v.userId,
        lat: v.lastLat!,
        lng: v.lastLng!,
        label: v.fullName,
        sublabel: `${v.availability} · ${v.serviceTypes.join(', ')}`,
        kind: 'volunteer' as const,
      })),
  ];

  return (
    <AppShell
      title="Admin Command Center"
      subtitle="Live SOS operations, volunteer KYC verification, user governance, and incident audit trails"
      wsConnected={wsConnected}
    >
      {toast && (
        <div className="fixed bottom-5 right-5 z-50 bg-slate-900 border border-rose-500/50 text-slate-100 px-4 py-3 rounded-xl shadow-2xl text-sm">
          {toast}
        </div>
      )}

      {/* KPI Row */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        {[
          { label: 'Active SOS', value: kpis?.activeSos ?? 0, accent: 'text-rose-400' },
          { label: 'Pending KYC', value: kpis?.pendingVerifications ?? 0, accent: 'text-amber-400' },
          { label: 'Online Volunteers', value: kpis?.onlineVolunteers ?? 0, accent: 'text-emerald-400' },
          { label: 'Avg Response', value: `${kpis?.avgResponseMinutes ?? 0}m`, accent: 'text-sky-400' },
          { label: 'False Alarm Rate', value: `${kpis?.falseAlarmRate ?? 0}%`, accent: 'text-slate-200' },
        ].map((k) => (
          <div key={k.label} className="sc-card p-4">
            <div className="text-xs text-slate-400">{k.label}</div>
            <div className={`text-2xl font-extrabold mt-1 ${k.accent}`}>{k.value}</div>
          </div>
        ))}
      </div>

      {/* Tabs */}
      <div className="flex gap-1.5 overflow-x-auto pb-1">
        {[
          { id: 'ops', label: `Live Ops (${liveAlerts.length})`, icon: <Radio className="w-4 h-4" /> },
          { id: 'verifications', label: `KYC Queue (${kpis?.pendingVerifications ?? 0})`, icon: <ShieldCheck className="w-4 h-4" /> },
          { id: 'incidents', label: `Incidents (${incidents.length})`, icon: <FileText className="w-4 h-4" /> },
          { id: 'users', label: `Users (${users.length})`, icon: <Users className="w-4 h-4" /> },
          { id: 'audit', label: 'Audit Logs', icon: <History className="w-4 h-4" /> },
        ].map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id as AdminTab)}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold whitespace-nowrap border transition ${
              tab === t.id
                ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                : 'bg-surface border-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            {t.icon} {t.label}
          </button>
        ))}
      </div>

      {/* LIVE OPS */}
      {tab === 'ops' && (
        <div className="space-y-6">
          <div className="grid lg:grid-cols-12 gap-6">
            <div className="lg:col-span-5 space-y-3">
              {liveAlerts.length === 0 ? (
                <div className="sc-card p-8 text-center text-sm text-slate-400">
                  <Activity className="w-8 h-8 text-emerald-400 mx-auto mb-2" />
                  All quiet — zero active emergencies right now.
                </div>
              ) : (
                liveAlerts.map((a) => (
                  <button
                    key={a.id}
                    onClick={() => setSelectedSos(a)}
                    className={`w-full text-left sc-card p-4 transition border space-y-2 ${
                      selectedSos?.id === a.id ? 'border-rose-500 bg-rose-950/20' : 'border-slate-800'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-bold text-white">{a.userName}</span>
                      <StatusBadge status={a.status} />
                    </div>
                    <div className="text-xs text-rose-300 font-semibold">{a.triggerType.replace(/_/g, ' ')}</div>
                    <div className="text-xs text-slate-400">{a.addressLabel}</div>
                    <div className="flex justify-between text-[11px] text-slate-500">
                      <span>{a.dispatches?.length ?? 0} volunteer(s) pinged</span>
                      <span>{formatRelativeTime(a.triggeredAt)}</span>
                    </div>
                  </button>
                ))
              )}
            </div>

            <div className="lg:col-span-7 sc-card p-5 space-y-3">
              <h2 className="font-semibold text-slate-100">Citywide Active Emergency & Responder Map</h2>
              <SafetyMap
                center={selectedSos ? { lat: selectedSos.latitude, lng: selectedSos.longitude } : { lat: 17.4239, lng: 78.46 }}
                height="400px"
                markers={mapMarkers}
                riskZones={riskZones}
                trail={selectedSos?.locationPings.map((p) => ({ lat: p.lat, lng: p.lng })) ?? []}
              />
            </div>
          </div>

          {selectedSos && (
            <div className="sc-card p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold text-white">Selected Emergency Details — {selectedSos.userName}</h3>
                <Link to={`/track/${selectedSos.shareToken}`} className="text-xs text-sky-400 hover:underline">
                  Open Public Track Link →
                </Link>
              </div>
              <SosTimeline sos={selectedSos} />
            </div>
          )}
        </div>
      )}

      {/* VOLUNTEER VERIFICATION QUEUE */}
      {tab === 'verifications' && (
        <div className="space-y-4">
          {volunteers.map((v) => (
            <div key={v.userId} className="sc-card p-5 space-y-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-lg font-bold text-white">{v.fullName}</span>
                    <StatusBadge status={v.verificationStatus} />
                    <StatusBadge status={v.availability} />
                  </div>
                  <div className="text-xs text-slate-400 mt-1">
                    {v.email} · {v.phone} · ID ending in <span className="font-mono text-slate-200">{v.govIdLast4 || '—'}</span>
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5">
                    {v.addressLine}, {v.city} {v.state} {v.postalCode} · Services: {v.serviceTypes.join(', ') || 'None'}
                  </div>
                </div>
              </div>

              {/* Signed Short-Lived Document Previews */}
              <div className="grid sm:grid-cols-3 gap-3">
                {[
                  { label: 'Identity Document', url: v.idDocUrl },
                  { label: 'Address Proof', url: v.addressProofUrl },
                  { label: 'Profile Photo', url: v.profilePhotoUrl },
                ].map((doc) => (
                  <div key={doc.label} className="bg-elevated border border-slate-800 rounded-xl p-2.5">
                    <div className="text-[11px] text-slate-400 font-semibold mb-1.5">{doc.label}</div>
                    {doc.url ? (
                      <a href={resolveApiAssetUrl(doc.url) ?? '#'} target="_blank" rel="noreferrer">
                        <img
                          src={resolveApiAssetUrl(doc.url) ?? ''}
                          alt={doc.label}
                          className="w-full h-28 object-cover rounded-lg border border-slate-700 bg-slate-950"
                        />
                      </a>
                    ) : (
                      <div className="text-[11px] text-slate-600 py-8 text-center">No upload</div>
                    )}
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2 pt-1">
                <input
                  className="sc-input flex-1 min-w-[200px] text-xs"
                  placeholder="Rejection / audit reason (required if rejecting)"
                  value={rejectReasons[v.userId] ?? ''}
                  onChange={(e) => setRejectReasons((prev) => ({ ...prev, [v.userId]: e.target.value }))}
                />
                {v.verificationStatus !== 'APPROVED' && (
                  <button onClick={() => verifyVolunteer(v.userId, 'APPROVED')} className="sc-btn-safe text-xs py-2">
                    <CheckCircle2 className="w-4 h-4" /> Approve
                  </button>
                )}
                {v.verificationStatus !== 'REJECTED' && (
                  <button onClick={() => verifyVolunteer(v.userId, 'REJECTED')} className="sc-btn-danger text-xs py-2">
                    <XCircle className="w-4 h-4" /> Reject
                  </button>
                )}
                {v.verificationStatus === 'APPROVED' && (
                  <button onClick={() => verifyVolunteer(v.userId, 'SUSPENDED')} className="sc-btn-ghost text-xs py-2 text-rose-300">
                    Suspend Volunteer
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* INCIDENTS */}
      {tab === 'incidents' && (
        <div className="sc-card p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-2">
              <input
                className="sc-input w-64 text-xs"
                placeholder="Search user, summary, address..."
                value={incSearch}
                onChange={(e) => setIncSearch(e.target.value)}
              />
              <select className="sc-input w-44 text-xs" value={incFilter} onChange={(e) => setIncFilter(e.target.value)}>
                <option value="ALL">All Statuses</option>
                <option value="OPEN">Open</option>
                <option value="ACKNOWLEDGED">Acknowledged</option>
                <option value="IN_PROGRESS">In Progress</option>
                <option value="RESOLVED">Resolved</option>
                <option value="FALSE_ALARM">False Alarm</option>
                <option value="CANCELLED">Cancelled</option>
              </select>
            </div>
            <div className="flex gap-2">
              <button onClick={() => exportIncidents('csv')} className="sc-btn-ghost text-xs py-2">
                <Download className="w-3.5 h-3.5" /> Export CSV
              </button>
              <button onClick={() => exportIncidents('json')} className="sc-btn-ghost text-xs py-2">
                <Download className="w-3.5 h-3.5" /> Export JSON
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-slate-500 border-b border-slate-800">
                <tr>
                  <th className="py-2 pr-4">Summary</th>
                  <th className="py-2 pr-4">User</th>
                  <th className="py-2 pr-4">Severity</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2 pr-4">Volunteer</th>
                  <th className="py-2 pr-4">Opened</th>
                  <th className="py-2 text-right">Override</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {incidents.map((inc) => (
                  <tr key={inc.id} className="text-slate-300">
                    <td className="py-3 pr-4">
                      <div className="font-semibold text-slate-100">{inc.summary}</div>
                      <div className="text-[11px] text-slate-500">{inc.addressLabel}</div>
                    </td>
                    <td className="py-3 pr-4">{inc.userName}</td>
                    <td className="py-3 pr-4"><StatusBadge status={inc.severity} /></td>
                    <td className="py-3 pr-4"><StatusBadge status={inc.status} /></td>
                    <td className="py-3 pr-4">{inc.volunteerName ?? '—'}</td>
                    <td className="py-3 pr-4 text-slate-500">{formatRelativeTime(inc.openedAt)}</td>
                    <td className="py-3 text-right space-x-2 whitespace-nowrap">
                      <button
                        onClick={() => generateIncidentBriefing(inc.id)}
                        className="text-sky-400 hover:underline font-semibold"
                      >
                        Briefing
                      </button>
                      <select
                        className="bg-elevated border border-slate-700 rounded-lg px-2 py-1 text-[11px]"
                        value={inc.status}
                        onChange={(e) => updateIncidentStatus(inc.id, e.target.value)}
                      >
                        {['OPEN', 'ACKNOWLEDGED', 'IN_PROGRESS', 'RESOLVED', 'FALSE_ALARM', 'CANCELLED'].map((s) => (
                          <option key={s} value={s}>{s}</option>
                        ))}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {briefing && (
            <div className="bg-elevated border border-sky-500/40 rounded-xl p-4 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="text-sm font-bold text-white">{briefing.headline}</div>
                <div className="flex items-center gap-2">
                  <span className="sc-badge bg-sky-500/15 text-sky-300 font-mono">{briefing.engine}</span>
                  <button onClick={() => setBriefing(null)} className="text-xs text-slate-400 hover:text-white">Dismiss</button>
                </div>
              </div>
              <p className="text-xs text-slate-300">{briefing.briefing}</p>
              <p className="text-xs text-emerald-300 font-medium">Recommended Action: {briefing.recommendedAction}</p>
            </div>
          )}
        </div>
      )}

      {/* USERS */}
      {tab === 'users' && (
        <div className="sc-card p-5 space-y-4">
          <input
            className="sc-input max-w-sm text-xs"
            placeholder="Search users by name, email, or phone..."
            value={userSearch}
            onChange={(e) => setUserSearch(e.target.value)}
          />
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-slate-500 border-b border-slate-800">
                <tr>
                  <th className="py-2 pr-4">User</th>
                  <th className="py-2 pr-4">Phone</th>
                  <th className="py-2 pr-4">SOS Count</th>
                  <th className="py-2 pr-4">Status</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {users.map((u) => (
                  <tr key={u.id} className="text-slate-300">
                    <td className="py-3 pr-4">
                      <div className="font-semibold text-white">{u.fullName}</div>
                      <div className="text-[11px] text-slate-500">{u.email}</div>
                    </td>
                    <td className="py-3 pr-4 font-mono">{u.phone}</td>
                    <td className="py-3 pr-4">{u.sosCount}</td>
                    <td className="py-3 pr-4"><StatusBadge status={u.status} /></td>
                    <td className="py-3 text-right">
                      <button
                        onClick={() => toggleUserStatus(u)}
                        className={`sc-btn-ghost text-xs py-1 px-2.5 ${u.status === 'ACTIVE' ? 'text-rose-300' : 'text-emerald-300'}`}
                      >
                        {u.status === 'ACTIVE' ? 'Suspend' : 'Activate'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {briefing && (
            <div className="bg-elevated border border-sky-500/40 rounded-xl p-4 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="text-sm font-bold text-white">{briefing.headline}</div>
                <div className="flex items-center gap-2">
                  <span className="sc-badge bg-sky-500/15 text-sky-300 font-mono">{briefing.engine}</span>
                  <button onClick={() => setBriefing(null)} className="text-xs text-slate-400 hover:text-white">Dismiss</button>
                </div>
              </div>
              <p className="text-xs text-slate-300">{briefing.briefing}</p>
              <p className="text-xs text-emerald-300 font-medium">Recommended Action: {briefing.recommendedAction}</p>
            </div>
          )}
        </div>
      )}

      {/* AUDIT LOGS */}
      {tab === 'audit' && (
        <div className="sc-card p-5 space-y-3">
          <h2 className="font-semibold text-slate-100">Immutable System Audit Trail</h2>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-slate-500 border-b border-slate-800">
                <tr>
                  <th className="py-2 pr-4">Action</th>
                  <th className="py-2 pr-4">Actor Role</th>
                  <th className="py-2 pr-4">Entity</th>
                  <th className="py-2 pr-4">Details</th>
                  <th className="py-2">Time</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60">
                {auditLogs.map((l) => (
                  <tr key={l.id} className="text-slate-300">
                    <td className="py-2.5 pr-4 font-mono font-semibold text-sky-300">{l.action}</td>
                    <td className="py-2.5 pr-4"><StatusBadge status={l.actorRole} /></td>
                    <td className="py-2.5 pr-4 text-slate-400">{l.entityType}</td>
                    <td className="py-2.5 pr-4 font-mono text-[11px] text-slate-500 max-w-xs truncate">{JSON.stringify(l.details)}</td>
                    <td className="py-2.5 text-slate-500">{formatRelativeTime(l.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {briefing && (
            <div className="bg-elevated border border-sky-500/40 rounded-xl p-4 space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="text-sm font-bold text-white">{briefing.headline}</div>
                <div className="flex items-center gap-2">
                  <span className="sc-badge bg-sky-500/15 text-sky-300 font-mono">{briefing.engine}</span>
                  <button onClick={() => setBriefing(null)} className="text-xs text-slate-400 hover:text-white">Dismiss</button>
                </div>
              </div>
              <p className="text-xs text-slate-300">{briefing.briefing}</p>
              <p className="text-xs text-emerald-300 font-medium">Recommended Action: {briefing.recommendedAction}</p>
            </div>
          )}
        </div>
      )}
    </AppShell>
  );
};
