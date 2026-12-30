import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link2, Search, Unlink } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import { extractSafeErrorMessage, getStatusBadgeClass } from './stage6dHelpers.ts';
import {
  formatReconAmountWithSign,
  validateReconMatchInput,
  validateUnmatchReason,
} from './stage6eHelpers.ts';
import {
  labelize,
  type ReconCandidateTxDto,
  type ReconMatchHistoryItemDto,
  type ReconSessionDetailDto,
  type ReconStatementItemDto,
} from './types.ts';

interface ReconciliationMatchingPanelProps {
  detail: ReconSessionDetailDto;
  matches: ReconMatchHistoryItemDto[];
  canMatch: boolean;
  canUnmatch: boolean;
  money: (val: number | string) => string;
  onChanged: (notice: string) => Promise<void>;
}

export function ReconciliationMatchingPanel({
  detail,
  matches,
  canMatch,
  canUnmatch,
  money,
  onChanged,
}: ReconciliationMatchingPanelProps) {
  const { session, statementItems } = detail;

  const [stmtFilter, setStmtFilter] = useState<'all' | 'unmatched' | 'matched' | 'adjusted'>('unmatched');
  const [stmtSearch, setStmtSearch] = useState('');
  const [selectedStmtId, setSelectedStmtId] = useState<string | null>(null);

  const [bookSearch, setBookSearch] = useState('');
  const [includeOutsidePeriod, setIncludeOutsidePeriod] = useState(false);
  const [candidates, setCandidates] = useState<ReconCandidateTxDto[]>([]);
  const [candidatesTotal, setCandidatesTotal] = useState(0);
  const [loadingCandidates, setLoadingCandidates] = useState(false);
  const [candidatesError, setCandidatesError] = useState<string | null>(null);
  const [selectedTxId, setSelectedTxId] = useState<string | null>(null);

  const [matchReason, setMatchReason] = useState('');
  const [confirmMatchOpen, setConfirmMatchOpen] = useState(false);
  const [matching, setMatching] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const [unmatching, setUnmatching] = useState<ReconMatchHistoryItemDto | null>(null);
  const [unmatchReason, setUnmatchReason] = useState('');

  const filteredStmtItems = useMemo(() => {
    const q = stmtSearch.trim().toLowerCase();
    return statementItems.filter((item) => {
      if (stmtFilter !== 'all' && item.matchStatus !== stmtFilter) return false;
      if (!q) return true;
      return (
        item.description.toLowerCase().includes(q) ||
        (item.externalReference ?? '').toLowerCase().includes(q) ||
        item.statementDate.includes(q) ||
        item.signedAmount.includes(q)
      );
    });
  }, [statementItems, stmtFilter, stmtSearch]);

  const selectedStmt: ReconStatementItemDto | null = useMemo(
    () => statementItems.find((i) => i.id === selectedStmtId) ?? null,
    [statementItems, selectedStmtId],
  );

  const selectedTx: ReconCandidateTxDto | null = useMemo(
    () => candidates.find((c) => c.id === selectedTxId) ?? null,
    [candidates, selectedTxId],
  );

  const loadCandidates = useCallback(async () => {
    setLoadingCandidates(true);
    setCandidatesError(null);
    try {
      const qs = new URLSearchParams();
      if (selectedStmtId) qs.set('statementItemId', selectedStmtId);
      if (bookSearch.trim()) qs.set('search', bookSearch.trim());
      if (includeOutsidePeriod) qs.set('includeOutsidePeriod', 'true');
      qs.set('pageSize', '50');
      const res = await apiRequest<{
        total: number;
        page: number;
        pageSize: number;
        items: ReconCandidateTxDto[];
      }>(`/api/finance/reconciliation/sessions/${session.id}/candidates?${qs.toString()}`);
      setCandidates(res.items);
      setCandidatesTotal(res.total);
    } catch (err) {
      setCandidatesError(extractSafeErrorMessage(err, 'Unable to load unmatched book transactions.'));
    } finally {
      setLoadingCandidates(false);
    }
  }, [session.id, selectedStmtId, bookSearch, includeOutsidePeriod]);

  useEffect(() => {
    void loadCandidates();
  }, [loadCandidates]);

  const activeMatches = useMemo(() => matches.filter((m) => m.status === 'active'), [matches]);

  const matchValidationError = useMemo(() => {
    if (!selectedStmt || !selectedTx) return null;
    return validateReconMatchInput({
      statementItem: selectedStmt,
      bookTransaction: selectedTx,
    });
  }, [selectedStmt, selectedTx]);

  async function handleConfirmMatch() {
    if (!selectedStmt || !selectedTx || matching) return;
    const err = validateReconMatchInput({
      statementItem: selectedStmt,
      bookTransaction: selectedTx,
    });
    if (err) {
      setActionError(err);
      setConfirmMatchOpen(false);
      return;
    }
    setMatching(true);
    setActionError(null);
    try {
      await apiRequest(`/api/finance/reconciliation/sessions/${session.id}/matches`, {
        method: 'POST',
        body: JSON.stringify({
          statementItemId: selectedStmt.id,
          accountTransactionId: selectedTx.id,
          matchMethod: 'manual',
          matchReason: matchReason.trim() || null,
        }),
      });
      setConfirmMatchOpen(false);
      setMatchReason('');
      setSelectedStmtId(null);
      setSelectedTxId(null);
      await onChanged('Statement item matched to book transaction.');
      await loadCandidates();
    } catch (error) {
      setActionError(extractSafeErrorMessage(error, 'Unable to match transactions.'));
    } finally {
      setMatching(false);
    }
  }

  async function handleConfirmUnmatch(e: React.FormEvent) {
    e.preventDefault();
    if (!unmatching || matching) return;
    const err = validateUnmatchReason(unmatchReason);
    if (err) {
      setActionError(err);
      return;
    }
    setMatching(true);
    setActionError(null);
    try {
      await apiRequest(
        `/api/finance/reconciliation/sessions/${session.id}/matches/${unmatching.id}/unmatch`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: unmatchReason.trim() }),
        },
      );
      setUnmatching(null);
      setUnmatchReason('');
      await onChanged('Match reversed with recorded audit reason.');
      await loadCandidates();
    } catch (error) {
      setActionError(extractSafeErrorMessage(error, 'Unable to reverse match.'));
    } finally {
      setMatching(false);
    }
  }

  return (
    <div className="space-y-6">
      {actionError && (
        <div role="alert" className="p-3 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
          {actionError}
        </div>
      )}

      {/* Selection action bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
        <div className="space-y-0.5">
          <p className="font-medium text-slate-900">
            Manual matching workspace — suggestions are assistance only and never auto-match on amount alone.
          </p>
          <p className="text-slate-500">
            Selected statement:{' '}
            <span className="font-mono text-slate-800">
              {selectedStmt
                ? `${selectedStmt.statementDate} · ${formatReconAmountWithSign(selectedStmt.signedAmount, money)}`
                : 'None'}
            </span>{' '}
            · Selected book transaction:{' '}
            <span className="font-mono text-slate-800">
              {selectedTx
                ? `${selectedTx.transactionDate} · ${formatReconAmountWithSign(selectedTx.amount, money)}`
                : 'None'}
            </span>
          </p>
          {matchValidationError && (
            <p className="text-rose-700 font-medium">{matchValidationError}</p>
          )}
        </div>
        <button
          type="button"
          disabled={!canMatch || !selectedStmt || !selectedTx || Boolean(matchValidationError) || matching}
          onClick={() => setConfirmMatchOpen(true)}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-md whitespace-nowrap shrink-0"
        >
          <Link2 className="w-3.5 h-3.5" aria-hidden="true" />
          Compare & match
        </button>
      </div>

      {/* Two-column workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* Statement lines */}
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col">
          <div className="p-4 border-b border-slate-200 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                Statement Items ({filteredStmtItems.length})
              </h3>
              <select
                aria-label="Filter statement items by status"
                value={stmtFilter}
                onChange={(e) => setStmtFilter(e.target.value as typeof stmtFilter)}
                className="px-2 py-1 text-xs border border-slate-300 rounded bg-white"
              >
                <option value="unmatched">Unmatched</option>
                <option value="matched">Matched</option>
                <option value="adjusted">Adjusted</option>
                <option value="all">All</option>
              </select>
            </div>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" aria-hidden="true" />
              <input
                type="search"
                value={stmtSearch}
                onChange={(e) => setStmtSearch(e.target.value)}
                placeholder="Search date, amount, reference, description..."
                className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md"
              />
            </div>
          </div>

          <div className="max-h-[420px] overflow-y-auto divide-y divide-slate-200">
            {filteredStmtItems.length === 0 ? (
              <p className="p-6 text-xs text-slate-500">No statement items match this filter.</p>
            ) : (
              filteredStmtItems.map((item) => {
                const isSelected = item.id === selectedStmtId;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setSelectedStmtId(isSelected ? null : item.id);
                      setSelectedTxId(null);
                    }}
                    className={`w-full text-left px-4 py-3 text-xs transition-colors ${
                      isSelected ? 'bg-indigo-50' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-medium text-slate-900 truncate">{item.description}</p>
                        <p className="text-[11px] text-slate-500 mt-0.5 font-mono">
                          {item.statementDate}
                          {item.externalReference ? ` · Ref ${item.externalReference}` : ''}
                          {item.occurrenceIndex > 1 ? ` · #${item.occurrenceIndex}` : ''}
                        </p>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="font-mono font-semibold tabular-nums text-slate-900">
                          {formatReconAmountWithSign(item.signedAmount, money)}
                        </p>
                        <span
                          className={`inline-block mt-1 px-1.5 py-0.5 text-[10px] font-medium uppercase rounded border ${getStatusBadgeClass(
                            item.matchStatus,
                          )}`}
                        >
                          {labelize(item.matchStatus)}
                        </span>
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </section>

        {/* Book candidate transactions */}
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col">
          <div className="p-4 border-b border-slate-200 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-slate-900">
                Unmatched Book Transactions ({candidatesTotal})
              </h3>
              <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-600">
                <input
                  type="checkbox"
                  checked={includeOutsidePeriod}
                  onChange={(e) => setIncludeOutsidePeriod(e.target.checked)}
                />
                Include outside period
              </label>
            </div>
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5" aria-hidden="true" />
              <input
                type="search"
                value={bookSearch}
                onChange={(e) => setBookSearch(e.target.value)}
                placeholder="Search book description or reference..."
                className="w-full pl-8 pr-3 py-1.5 text-xs border border-slate-300 rounded-md"
              />
            </div>
          </div>

          <div className="max-h-[420px] overflow-y-auto divide-y divide-slate-200">
            {loadingCandidates ? (
              <p className="p-6 text-xs text-slate-500">Loading candidate transactions...</p>
            ) : candidatesError ? (
              <p className="p-6 text-xs text-rose-700">{candidatesError}</p>
            ) : candidates.length === 0 ? (
              <p className="p-6 text-xs text-slate-500">
                No unmatched book transactions found for this account and period.
              </p>
            ) : (
              candidates.map((tx) => {
                const isSelected = tx.id === selectedTxId;
                const sug = tx.suggestion;
                return (
                  <button
                    key={tx.id}
                    type="button"
                    onClick={() => setSelectedTxId(isSelected ? null : tx.id)}
                    className={`w-full text-left px-4 py-3 text-xs transition-colors ${
                      isSelected ? 'bg-indigo-50' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="font-medium text-slate-900 truncate">{tx.description}</p>
                        <p className="text-[11px] text-slate-500 mt-0.5 font-mono">
                          {tx.transactionDate} · {labelize(tx.sourceType)}
                          {tx.externalReference ? ` · Ref ${tx.externalReference}` : ''}
                        </p>
                        {sug && (
                          <p className="text-[11px] text-indigo-700 mt-1">
                            Score {sug.score}: {sug.suggestedReason}
                          </p>
                        )}
                      </div>
                      <p className="font-mono font-semibold tabular-nums text-slate-900 shrink-0">
                        {formatReconAmountWithSign(tx.amount, money)}
                      </p>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </section>
      </div>

      {/* Active matches & unmatch */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between">
          <h3 className="text-sm font-semibold text-slate-900">Active Matches ({activeMatches.length})</h3>
          <span className="text-[11px] text-slate-500">Unmatching requires a documented reason</span>
        </div>
        {activeMatches.length === 0 ? (
          <p className="p-5 text-xs text-slate-500">No active matches recorded in this session yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2 text-left font-medium">Statement line</th>
                  <th className="px-4 py-2 text-left font-medium">Book tx ID</th>
                  <th className="px-4 py-2 text-left font-medium">Method</th>
                  <th className="px-4 py-2 text-left font-medium">Matched at</th>
                  <th className="px-4 py-2 text-left font-medium">Reason</th>
                  <th className="px-4 py-2 text-right font-medium">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {activeMatches.map((m) => {
                  const sItem = statementItems.find((i) => i.id === m.statementItemId);
                  return (
                    <tr key={m.id}>
                      <td className="px-4 py-2">
                        {sItem ? (
                          <span>
                            <span className="font-mono">{sItem.statementDate}</span> · {sItem.description} (
                            <span className="font-mono tabular-nums">
                              {formatReconAmountWithSign(sItem.signedAmount, money)}
                            </span>
                            )
                          </span>
                        ) : (
                          <span className="font-mono text-slate-500">{m.statementItemId.slice(0, 8)}</span>
                        )}
                      </td>
                      <td className="px-4 py-2 font-mono text-slate-600">{m.accountTransactionId.slice(0, 8)}</td>
                      <td className="px-4 py-2 whitespace-nowrap">{labelize(m.matchMethod)}</td>
                      <td className="px-4 py-2 font-mono whitespace-nowrap">{m.matchedAt.slice(0, 16).replace('T', ' ')}</td>
                      <td className="px-4 py-2 text-slate-600">{m.matchReason ?? '—'}</td>
                      <td className="px-4 py-2 text-right whitespace-nowrap">
                        {canUnmatch ? (
                          <button
                            type="button"
                            onClick={() => {
                              setUnmatching(m);
                              setUnmatchReason('');
                              setActionError(null);
                            }}
                            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-rose-700 bg-white border border-rose-200 rounded hover:bg-rose-50"
                          >
                            <Unlink className="w-3 h-3" aria-hidden="true" />
                            Unmatch
                          </button>
                        ) : (
                          <span className="text-slate-400">Locked</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Match comparison dialog */}
      {confirmMatchOpen && selectedStmt && selectedTx && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="recon-match-confirm-title"
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
        >
          <div className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-lg space-y-4">
            <h4 id="recon-match-confirm-title" className="text-base font-semibold text-slate-900">
              Confirm transaction match
            </h4>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
              <div className="border border-slate-200 rounded-md p-3 bg-slate-50 space-y-1">
                <p className="text-[11px] font-medium text-slate-500 uppercase">Statement line</p>
                <p className="font-mono font-semibold text-slate-900 tabular-nums">
                  {formatReconAmountWithSign(selectedStmt.signedAmount, money)}
                </p>
                <p className="font-mono text-slate-600">{selectedStmt.statementDate}</p>
                <p className="text-slate-700">{selectedStmt.description}</p>
                <p className="font-mono text-slate-500">Ref: {selectedStmt.externalReference ?? '—'}</p>
              </div>
              <div className="border border-slate-200 rounded-md p-3 bg-slate-50 space-y-1">
                <p className="text-[11px] font-medium text-slate-500 uppercase">Book transaction</p>
                <p className="font-mono font-semibold text-slate-900 tabular-nums">
                  {formatReconAmountWithSign(selectedTx.amount, money)}
                </p>
                <p className="font-mono text-slate-600">{selectedTx.transactionDate}</p>
                <p className="text-slate-700">{selectedTx.description}</p>
                <p className="font-mono text-slate-500">Ref: {selectedTx.externalReference ?? '—'}</p>
              </div>
            </div>
            <label className="block text-xs">
              <span className="font-medium text-slate-700">Match note (optional)</span>
              <input
                type="text"
                value={matchReason}
                onChange={(e) => setMatchReason(e.target.value)}
                placeholder="e.g. Verified bank deposit slip reference"
                className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={matching}
                onClick={() => setConfirmMatchOpen(false)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={matching}
                onClick={() => void handleConfirmMatch()}
                className="px-4 py-1.5 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-md"
              >
                {matching ? 'Matching...' : 'Confirm match'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Unmatch dialog */}
      {unmatching && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="recon-unmatch-title"
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
        >
          <form
            onSubmit={(e) => void handleConfirmUnmatch(e)}
            className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-md space-y-4"
          >
            <h4 id="recon-unmatch-title" className="text-base font-semibold text-slate-900">
              Reverse match
            </h4>
            <p className="text-xs text-slate-600">
              This preserves the original match in history and restores both items to unmatched status.
            </p>
            <label className="block text-xs">
              <span className="font-medium text-slate-700">Mandatory unmatch reason</span>
              <textarea
                required
                rows={3}
                value={unmatchReason}
                onChange={(e) => setUnmatchReason(e.target.value)}
                placeholder="Explain why this match is being reversed (min 3 characters)..."
                className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={matching}
                onClick={() => setUnmatching(null)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={matching || unmatchReason.trim().length < 3}
                className="px-4 py-1.5 text-xs font-medium text-white bg-rose-700 hover:bg-rose-800 disabled:opacity-50 rounded-md"
              >
                {matching ? 'Reversing...' : 'Confirm unmatch'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
