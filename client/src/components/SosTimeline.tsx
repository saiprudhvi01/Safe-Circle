import React from 'react';
import { CheckCircle2, Clock, Radio, ShieldAlert, UserCheck } from 'lucide-react';
import type { SosDetail } from '../lib/types';
import { StatusBadge, formatRelativeTime } from './StatusBadges';

const STAGES = ['TRIGGERED', 'NOTIFIED', 'ACCEPTED', 'EN_ROUTE', 'ON_SCENE', 'RESOLVED'];

function stageIndex(status: string): number {
  const s = status.toUpperCase();
  if (s === 'SAFE_CONFIRMED' || s === 'RESOLVED') return 5;
  if (s === 'CANCELLED') return 1;
  if (s === 'DISPATCHED') return 1;
  return Math.max(0, STAGES.indexOf(s));
}

export const SosTimeline: React.FC<{ sos: SosDetail }> = ({ sos }) => {
  const currentIdx = stageIndex(sos.status);

  return (
    <div className="space-y-5">
      {/* Stage Stepper */}
      <div className="grid grid-cols-3 sm:grid-cols-6 gap-2">
        {STAGES.map((stage, idx) => {
          const done = idx <= currentIdx && sos.status !== 'CANCELLED';
          const active = idx === currentIdx && sos.status !== 'CANCELLED';
          return (
            <div
              key={stage}
              className={`rounded-xl px-2.5 py-2 border text-center transition ${
                done
                  ? active
                    ? 'bg-rose-500/15 border-rose-500/50 text-rose-200'
                    : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                  : 'bg-elevated border-slate-800 text-slate-500'
              }`}
            >
              <div className="text-[10px] font-bold tracking-wider">{stage.replace('_', ' ')}</div>
            </div>
          );
        })}
      </div>

      {/* Assigned Volunteer & Deliveries */}
      <div className="grid md:grid-cols-2 gap-4">
        <div className="bg-elevated/70 border border-slate-800 rounded-xl p-4">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
            <UserCheck className="w-4 h-4 text-emerald-400" />
            Volunteer Responder
          </div>
          {sos.assignedVolunteer ? (
            <div className="space-y-1">
              <div className="font-semibold text-slate-100">{sos.assignedVolunteer.name}</div>
              {sos.assignedVolunteer.phone && (
                <div className="text-xs text-slate-400 font-mono">{sos.assignedVolunteer.phone}</div>
              )}
              <div className="flex flex-wrap gap-1.5 pt-1">
                {sos.assignedVolunteer.serviceTypes.map((st) => (
                  <span key={st} className="sc-badge bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                    {st.replace('_', ' ')}
                  </span>
                ))}
              </div>
            </div>
          ) : (
            <p className="text-sm text-slate-400">
              {sos.status === 'CANCELLED' || sos.status === 'SAFE_CONFIRMED'
                ? 'No volunteer assignment required.'
                : 'Dispatch broadcast active — awaiting first verified volunteer claim.'}
            </p>
          )}
        </div>

        <div className="bg-elevated/70 border border-slate-800 rounded-xl p-4">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
            <Radio className="w-4 h-4 text-sky-400" />
            Notification Deliveries ({sos.deliveries.length})
          </div>
          <div className="space-y-1.5 max-h-28 overflow-y-auto pr-1">
            {sos.deliveries.length === 0 ? (
              <p className="text-xs text-slate-500">No delivery logs recorded yet.</p>
            ) : (
              sos.deliveries.slice(0, 6).map((d) => (
                <div key={d.id} className="flex items-center justify-between gap-2 text-xs">
                  <span className="text-slate-300 truncate">
                    {d.recipientLabel} <span className="text-slate-500">({d.channel})</span>
                  </span>
                  <StatusBadge status={d.status} />
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* Event Replay Log */}
      <div>
        <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400 mb-3">
          <Clock className="w-4 h-4 text-amber-400" />
          Incident Replay Timeline
        </div>
        <div className="space-y-2 border-l border-slate-800 pl-4 ml-1.5">
          {sos.timeline.map((item) => (
            <div key={item.id} className="relative">
              <span className="absolute -left-[21px] top-1.5 w-2.5 h-2.5 rounded-full bg-slate-700 border border-slate-500" />
              <div className="flex items-start justify-between gap-3">
                <div>
                  <span className="text-xs font-semibold text-sky-400 mr-2">{item.actorRole}</span>
                  <span className="text-sm text-slate-200">{item.message}</span>
                </div>
                <span className="text-[11px] text-slate-500 whitespace-nowrap">{formatRelativeTime(item.createdAt)}</span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* AI Trigger Metadata */}
      {sos.aiEvents.length > 0 && (
        <div className="bg-elevated/60 border border-slate-800 rounded-xl p-3.5">
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-slate-400 mb-2">
            <ShieldAlert className="w-4 h-4 text-rose-400" />
            Linked AI Detection Events
          </div>
          <div className="space-y-1.5">
            {sos.aiEvents.map((ev) => (
              <div key={ev.id} className="flex items-center justify-between text-xs gap-2">
                <span className="text-slate-200">
                  {ev.classificationLabel} <span className="text-slate-500 font-mono">({Math.round(ev.confidence * 100)}%)</span>
                </span>
                <div className="flex items-center gap-1.5">
                  {ev.isFalseAlarm ? (
                    <StatusBadge status="FALSE_ALARM" />
                  ) : (
                    <span className="inline-flex items-center gap-1 text-emerald-400 text-[11px]">
                      <CheckCircle2 className="w-3 h-3" /> {ev.detectionStatus}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
