import { Fragment, useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Search,
} from 'lucide-react';
import {
  AUDIT_SEVERITIES,
  type AuditLogRecord,
  type PaginatedResponse,
} from '../../../shared/schemas/admin.ts';
import { apiRequest } from '../../lib/api.ts';

function formatTimestamp(iso: string): string {
  return new Date(iso).toLocaleString();
}

export function AuditLogsView() {
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [eventType, setEventType] = useState('');
  const [severity, setSeverity] = useState<string>('all');
  const [fromDate, setFromDate] = useState('');
  const [toDate, setToDate] = useState('');
  const [page, setPage] = useState(1);

  const [eventTypes, setEventTypes] = useState<string[]>([]);
  const [data, setData] = useState<PaginatedResponse<AuditLogRecord> | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    void apiRequest<{ eventTypes: string[] }>('/api/admin/audit-logs/event-types')
      .then((res) => setEventTypes(res.eventTypes))
      .catch(() => {
        // Non-fatal filter options load failure.
      });
  }, []);

  const loadLogs = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: '25',
        severity,
      });
      if (search.trim()) params.set('search', search.trim());
      if (eventType) params.set('eventType', eventType);
      if (fromDate) params.set('fromDate', fromDate);
      if (toDate) params.set('toDate', toDate);

      const result = await apiRequest<PaginatedResponse<AuditLogRecord>>(
        `/api/admin/audit-logs?${params.toString()}`,
      );
      setData(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load audit logs.');
    } finally {
      setLoading(false);
    }
  }, [page, search, eventType, severity, fromDate, toDate]);

  useEffect(() => {
    void loadLogs();
  }, [loadLogs]);

  function handleSearchSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPage(1);
    setSearch(searchInput);
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Audit logs</h1>
        <p className="text-sm text-slate-600">
          Immutable log of authentication, account lifecycle, session, and RBAC events.
        </p>
      </div>

      {error && (
        <div
          role="alert"
          className="flex items-start gap-2.5 border border-red-200 bg-red-50 px-4 py-3 rounded-md text-sm text-red-800"
        >
          <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
          <span>{error}</span>
        </div>
      )}

      <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
        <form onSubmit={handleSearchSubmit} className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search
              className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none"
              aria-hidden="true"
            />
            <input
              type="search"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search actor email, event type, or target ID..."
              className="w-full h-9 pl-9 pr-3 text-sm bg-white border border-slate-300 rounded-md"
            />
          </div>
          <button
            type="submit"
            className="h-9 px-3.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md whitespace-nowrap shrink-0"
          >
            Search
          </button>
        </form>

        <div className="flex flex-wrap items-center gap-2">
          <select
            aria-label="Filter by event type"
            value={eventType}
            onChange={(e) => {
              setPage(1);
              setEventType(e.target.value);
            }}
            className="h-9 px-3 text-sm bg-white border border-slate-300 rounded-md"
          >
            <option value="">All events</option>
            {eventTypes.map((type) => (
              <option key={type} value={type}>
                {type}
              </option>
            ))}
          </select>

          <select
            aria-label="Filter by severity"
            value={severity}
            onChange={(e) => {
              setPage(1);
              setSeverity(e.target.value);
            }}
            className="h-9 px-3 text-sm bg-white border border-slate-300 rounded-md"
          >
            <option value="all">All severities</option>
            {AUDIT_SEVERITIES.map((item) => (
              <option key={item} value={item}>
                {item.charAt(0).toUpperCase() + item.slice(1)}
              </option>
            ))}
          </select>

          <input
            type="date"
            aria-label="From date"
            value={fromDate}
            onChange={(e) => {
              setPage(1);
              setFromDate(e.target.value);
            }}
            className="h-9 px-3 text-sm bg-white border border-slate-300 rounded-md"
          />

          <input
            type="date"
            aria-label="To date"
            value={toDate}
            onChange={(e) => {
              setPage(1);
              setToDate(e.target.value);
            }}
            className="h-9 px-3 text-sm bg-white border border-slate-300 rounded-md"
          />
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-x-auto">
        <table className="w-full text-left border-collapse min-w-[820px]">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-500">
              <th className="py-3 px-5">Timestamp</th>
              <th className="py-3 px-4">Event</th>
              <th className="py-3 px-4">Actor</th>
              <th className="py-3 px-4">Target</th>
              <th className="py-3 px-4">Severity</th>
              <th className="py-3 px-4">IP address</th>
              <th className="py-3 px-5 text-right">Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 text-sm">
            {loading ? (
              <tr>
                <td colSpan={7} className="py-10 px-5 text-center text-slate-500">
                  Loading audit logs...
                </td>
              </tr>
            ) : !data || data.items.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-10 px-5 text-center text-slate-500">
                  No audit events match the current filters.
                </td>
              </tr>
            ) : (
              data.items.map((log) => {
                const expanded = expandedId === log.id;
                return (
                  <Fragment key={log.id}>
                    <tr className="hover:bg-slate-50/60 transition-colors">
                      <td className="py-3 px-5 font-mono text-xs tabular-nums text-slate-600 whitespace-nowrap">
                        {formatTimestamp(log.createdAt)}
                      </td>
                      <td className="py-3 px-4 font-mono text-xs text-slate-900">
                        {log.eventType}
                      </td>
                      <td className="py-3 px-4">
                        <div className="text-slate-900">{log.actorName ?? 'System'}</div>
                        {log.actorEmail && (
                          <div className="text-xs text-slate-500">{log.actorEmail}</div>
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600">
                        {log.targetType ? (
                          <span>
                            {log.targetType}
                            {log.targetId ? ` · ${log.targetId.slice(0, 8)}` : ''}
                          </span>
                        ) : (
                          '—'
                        )}
                      </td>
                      <td className="py-3 px-4 text-xs font-medium">
                        <span
                          className={
                            log.severity === 'critical'
                              ? 'text-red-700'
                              : log.severity === 'warning'
                                ? 'text-amber-700'
                                : 'text-slate-600'
                          }
                        >
                          {log.severity.charAt(0).toUpperCase() + log.severity.slice(1)}
                        </span>
                      </td>
                      <td className="py-3 px-4 font-mono text-xs tabular-nums text-slate-600">
                        {log.ipAddress ?? '—'}
                      </td>
                      <td className="py-3 px-5 text-right">
                        <button
                          type="button"
                          onClick={() => setExpandedId(expanded ? null : log.id)}
                          aria-label={expanded ? 'Collapse metadata' : 'Expand metadata'}
                          className="inline-flex items-center gap-1 px-2 py-1 text-xs text-slate-600 hover:text-slate-900 rounded"
                        >
                          {expanded ? (
                            <ChevronUp className="h-4 w-4" aria-hidden="true" />
                          ) : (
                            <ChevronDown className="h-4 w-4" aria-hidden="true" />
                          )}
                        </button>
                      </td>
                    </tr>
                    {expanded && (
                      <tr className="bg-slate-50/70">
                        <td colSpan={7} className="px-5 py-3">
                          <pre className="font-mono text-xs text-slate-700 overflow-x-auto whitespace-pre-wrap">
                            {JSON.stringify(
                              {
                                id: log.id,
                                targetId: log.targetId,
                                userAgent: log.userAgent,
                                metadata: log.metadata,
                              },
                              null,
                              2,
                            )}
                          </pre>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })
            )}
          </tbody>
        </table>

        {data && data.pagination.totalItems > 0 && (
          <div className="px-5 py-3 border-t border-slate-200 flex items-center justify-between gap-4 text-xs text-slate-600">
            <span className="tabular-nums">
              Showing page {data.pagination.page} of {data.pagination.totalPages} ·{' '}
              {data.pagination.totalItems} total
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40 rounded-md"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden="true" />
                Previous
              </button>
              <button
                type="button"
                disabled={page >= data.pagination.totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 bg-white hover:bg-slate-50 disabled:opacity-40 rounded-md"
              >
                Next
                <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
