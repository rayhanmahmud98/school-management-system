import { useCallback, useEffect, useState } from 'react';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import { labelize, type FiscalPeriodItem } from './types.ts';

interface FiscalPeriodsPanelProps {
  canManagePeriods: boolean;
}

export function FiscalPeriodsPanel({ canManagePeriods }: FiscalPeriodsPanelProps) {
  const [periods, setPeriods] = useState<FiscalPeriodItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const [startYear, setStartYear] = useState(() => {
    const now = new Date();
    return now.getUTCMonth() >= 6 ? now.getUTCFullYear() : now.getUTCFullYear() - 1;
  });
  const [timezone, setTimezone] = useState('Asia/Dhaka');

  // Reopen closed period modal (maker/checker!)
  const [reopeningPeriod, setReopeningPeriod] = useState<FiscalPeriodItem | null>(null);
  const [reopenTarget, setReopenTarget] = useState<'open' | 'soft_closed'>('soft_closed');
  const [reopenReason, setReopenReason] = useState('');

  const loadPeriods = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ items: FiscalPeriodItem[] }>('/api/finance/periods');
      setPeriods(res.items);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load fiscal periods.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPeriods();
  }, [loadPeriods]);

  async function handleGenerateYear(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        fiscalYearLabel: string;
        createdCodes: string[];
        skippedCodes: string[];
      }>('/api/finance/periods/generate-year', {
        method: 'POST',
        body: JSON.stringify({ startYear, timezone }),
      });
      setNotice(
        `${res.fiscalYearLabel}: created ${res.createdCodes.length} monthly period(s), skipped ${res.skippedCodes.length} existing.`,
      );
      await loadPeriods();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to generate fiscal year.');
    }
  }

  async function changeStatus(period: FiscalPeriodItem, status: 'open' | 'soft_closed' | 'closed') {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/finance/periods/${period.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setNotice(`Period ${period.code} updated to ${labelize(status)}.`);
      await loadPeriods();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to update period status.');
    }
  }

  async function handleRequestReopen(e: React.FormEvent) {
    e.preventDefault();
    if (!reopeningPeriod) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ approvalRequestNumber?: string }>(
        `/api/finance/periods/${reopeningPeriod.id}/status`,
        {
          method: 'PATCH',
          body: JSON.stringify({ status: reopenTarget, reason: reopenReason }),
        },
      );
      setNotice(
        res.approvalRequestNumber
          ? `Reopen request ${res.approvalRequestNumber} submitted to the maker/checker queue.`
          : `Period ${reopeningPeriod.code} reopen submitted.`,
      );
      setReopeningPeriod(null);
      setReopenReason('');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to submit reopen request.');
    }
  }

  return (
    <div className="space-y-6">
      {error && (
        <div className="p-3 text-sm text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3 text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md">
          {notice}
        </div>
      )}

      {canManagePeriods && (
        <form
          onSubmit={(e) => void handleGenerateYear(e)}
          className="bg-white border border-slate-200 rounded-lg p-5 space-y-3"
        >
          <h2 className="text-sm font-semibold text-slate-900">
            Generate fiscal year (1 July – 30 June)
          </h2>
          <p className="text-xs text-slate-600">
            Creates 12 non-overlapping monthly accounting periods independent of academic-year dates.
          </p>
          <div className="flex flex-wrap gap-2 items-center">
            <label htmlFor="fy-start-year" className="text-xs text-slate-700">
              Start year (July):
            </label>
            <input
              id="fy-start-year"
              type="number"
              min={2000}
              max={2100}
              required
              value={startYear}
              onChange={(e) => setStartYear(Number(e.target.value))}
              className="w-24 px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-md"
            />
            <input
              required
              aria-label="Fiscal timezone"
              value={timezone}
              onChange={(e) => setTimezone(e.target.value)}
              className="w-40 px-2.5 py-2 text-xs border border-slate-300 rounded-md"
            />
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
            >
              Generate FY {startYear}-{String(startYear + 1).slice(-2)}
            </button>
          </div>
        </form>
      )}

      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">Monthly fiscal periods</h2>
          <span className="text-xs font-mono text-slate-500">{periods.length} period(s)</span>
        </div>
        {loading ? (
          <p className="p-6 text-sm text-slate-500">Loading fiscal periods...</p>
        ) : periods.length === 0 ? (
          <p className="p-6 text-sm text-slate-500">
            No fiscal periods generated yet. Generate a July–June fiscal year before posting opening balances or journals.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="px-5 py-2.5">Code</th>
                  <th className="px-5 py-2.5">Period</th>
                  <th className="px-5 py-2.5">Date Range</th>
                  <th className="px-5 py-2.5">Status</th>
                  <th className="px-5 py-2.5">Audit</th>
                  {canManagePeriods && <th className="px-5 py-2.5 text-right">Actions</th>}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {periods.map((p) => (
                  <tr key={p.id}>
                    <td className="px-5 py-2.5 font-mono font-medium text-slate-900">{p.code}</td>
                    <td className="px-5 py-2.5 text-slate-900">{p.name}</td>
                    <td className="px-5 py-2.5 font-mono text-slate-600 tabular-nums">
                      {p.startDate} → {p.endDate}
                    </td>
                    <td className="px-5 py-2.5 font-medium text-slate-700">{labelize(p.status)}</td>
                    <td className="px-5 py-2.5 text-slate-500">
                      {p.closedByName ? `Closed by ${p.closedByName}` : p.reopenedByName ? `Reopened by ${p.reopenedByName}` : p.timezone}
                    </td>
                    {canManagePeriods && (
                      <td className="px-5 py-2.5 text-right space-x-3 whitespace-nowrap">
                        {p.status === 'open' && (
                          <>
                            <button
                              type="button"
                              onClick={() => void changeStatus(p, 'soft_closed')}
                              className="text-amber-700 hover:underline font-medium"
                            >
                              Soft-close
                            </button>
                            <button
                              type="button"
                              onClick={() => void changeStatus(p, 'closed')}
                              className="text-rose-700 hover:underline font-medium"
                            >
                              Close
                            </button>
                          </>
                        )}
                        {p.status === 'soft_closed' && (
                          <>
                            <button
                              type="button"
                              onClick={() => void changeStatus(p, 'open')}
                              className="text-blue-700 hover:underline font-medium"
                            >
                              Open
                            </button>
                            <button
                              type="button"
                              onClick={() => void changeStatus(p, 'closed')}
                              className="text-rose-700 hover:underline font-medium"
                            >
                              Close
                            </button>
                          </>
                        )}
                        {p.status === 'closed' && (
                          <button
                            type="button"
                            onClick={() => setReopeningPeriod(p)}
                            className="text-blue-700 hover:underline font-medium"
                          >
                            Request reopen
                          </button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {reopeningPeriod && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleRequestReopen(e)}
            className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-md space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900">
              Request reopen of {reopeningPeriod.code}
            </h3>
            <p className="text-xs text-slate-600">
              Reopening a closed fiscal period requires approval from a second distinct authorized user.
            </p>
            <select
              aria-label="Target reopened status"
              value={reopenTarget}
              onChange={(e) => setReopenTarget(e.target.value as 'open' | 'soft_closed')}
              className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md bg-white"
            >
              <option value="soft_closed">Soft-closed (override permission required)</option>
              <option value="open">Open</option>
            </select>
            <textarea
              required
              minLength={3}
              rows={3}
              aria-label="Reopen reason"
              value={reopenReason}
              onChange={(e) => setReopenReason(e.target.value)}
              placeholder="Mandatory reason for reopening this closed period..."
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setReopeningPeriod(null);
                  setReopenReason('');
                }}
                className="px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
              >
                Submit request
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
