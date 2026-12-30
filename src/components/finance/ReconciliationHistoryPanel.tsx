import { useMemo } from 'react';
import { History } from 'lucide-react';
import { getStatusBadgeClass } from './stage6dHelpers.ts';
import { buildReconciliationAuditTimeline } from './stage6eHelpers.ts';
import {
  labelize,
  type ReconApprovalHistoryItemDto,
  type ReconMatchHistoryItemDto,
  type ReconSessionDetailDto,
} from './types.ts';

interface ReconciliationHistoryPanelProps {
  detail: ReconSessionDetailDto;
  matches: ReconMatchHistoryItemDto[];
  approvals: ReconApprovalHistoryItemDto[];
}

export function ReconciliationHistoryPanel({
  detail,
  matches,
  approvals,
}: ReconciliationHistoryPanelProps) {
  const events = useMemo(
    () => buildReconciliationAuditTimeline(detail, matches, approvals),
    [detail, matches, approvals],
  );

  return (
    <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
          <History className="w-4 h-4 text-slate-600" aria-hidden="true" />
          Audit History — <span className="font-mono">{detail.session.sessionNumber}</span>
        </h3>
        <span className="text-[11px] font-mono text-slate-500">
          {events.length} event(s) · v{detail.session.version}
        </span>
      </div>

      {events.length === 0 ? (
        <p className="p-6 text-xs text-slate-500">No audit events recorded for this session yet.</p>
      ) : (
        <ol className="divide-y divide-slate-200">
          {events.map((ev) => (
            <li key={ev.id} className="px-5 py-3.5 text-xs flex flex-wrap items-start justify-between gap-3">
              <div className="space-y-1 min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-slate-900">{ev.title}</span>
                  <span className="text-[11px] text-slate-500">· {labelize(ev.category)}</span>
                  {ev.status && (
                    <span
                      className={`px-1.5 py-0.5 text-[10px] font-medium uppercase rounded border ${getStatusBadgeClass(
                        ev.status,
                      )}`}
                    >
                      {labelize(ev.status)}
                    </span>
                  )}
                </div>
                <p className="text-slate-600 break-words">{ev.detail}</p>
                {ev.actor && (
                  <p className="text-[11px] text-slate-500 font-mono">Actor ID: {ev.actor.slice(0, 12)}</p>
                )}
              </div>
              <time className="text-[11px] font-mono text-slate-500 whitespace-nowrap shrink-0">
                {ev.timestamp.slice(0, 19).replace('T', ' ')}
              </time>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}
