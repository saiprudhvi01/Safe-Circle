import React from 'react';

export function RiskBadge({ level, score }: { level: 'LOW' | 'MEDIUM' | 'HIGH' | string; score?: number }) {
  const styles =
    level === 'HIGH'
      ? 'bg-rose-500/15 text-rose-300 border border-rose-500/30'
      : level === 'MEDIUM'
        ? 'bg-amber-500/15 text-amber-300 border border-amber-500/30'
        : 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30';

  const dot = level === 'HIGH' ? 'bg-rose-400' : level === 'MEDIUM' ? 'bg-amber-400' : 'bg-emerald-400';

  return (
    <span className={`sc-badge ${styles}`}>
      <span className={`w-1.5 h-1.5 rounded-full ${dot}`} />
      {level} RISK{score !== undefined ? ` · ${score}` : ''}
    </span>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const s = status.toUpperCase();
  let cls = 'bg-slate-700/40 text-slate-300 border border-slate-600/40';

  if (['TRIGGERED', 'NOTIFIED', 'OPEN', 'CRITICAL', 'SUSPENDED', 'REJECTED', 'FAILED'].includes(s)) {
    cls = 'bg-rose-500/15 text-rose-300 border border-rose-500/30';
  } else if (['DISPATCHED', 'PENDING', 'SUSPECTED', 'IN_PROGRESS', 'EN_ROUTE', 'MEDIUM', 'BUSY'].includes(s)) {
    cls = 'bg-amber-500/15 text-amber-300 border border-amber-500/30';
  } else if (['ACCEPTED', 'ACKNOWLEDGED', 'ON_SCENE', 'MONITORING', 'SENT'].includes(s)) {
    cls = 'bg-sky-500/15 text-sky-300 border border-sky-500/30';
  } else if (['APPROVED', 'AVAILABLE', 'RESOLVED', 'SAFE_CONFIRMED', 'COMPLETED', 'ASSISTED', 'DELIVERED', 'ACTIVE'].includes(s)) {
    cls = 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30';
  } else if (['FALSE_ALARM', 'CANCELLED', 'DECLINED', 'OFFLINE', 'RELEASED'].includes(s)) {
    cls = 'bg-slate-700/50 text-slate-400 border border-slate-600/40';
  }

  return <span className={`sc-badge ${cls}`}>{s.replace(/_/g, ' ')}</span>;
}

export function formatRelativeTime(iso?: string | null): string {
  if (!iso) return '—';
  const diffSec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (diffSec < 60) return `${diffSec}s ago`;
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
  return new Date(iso).toLocaleDateString();
}
