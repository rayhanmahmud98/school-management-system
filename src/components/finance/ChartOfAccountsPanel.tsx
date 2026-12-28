import { useCallback, useEffect, useState } from 'react';
import { Plus, RotateCcw, Trash2 } from 'lucide-react';
import { ACCOUNT_TYPES, type AccountType } from '../../../shared/schemas/finance.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import {
  labelize,
  sumDecimalStrings,
  type JournalDetailItem,
  type JournalSummaryItem,
  type LedgerAccountItem,
  type TrialBalanceResponse,
} from './types.ts';

type GlSubTab = 'coa' | 'journals' | 'trial-balance';

interface ChartOfAccountsPanelProps {
  canManageSettings: boolean;
  canRequestApprovals: boolean;
  today: string;
  money: (val: number | string) => string;
}

interface JournalDraftLine {
  id: string;
  ledgerAccountId: string;
  debitAmount: string;
  creditAmount: string;
  memo: string;
}

let jSeq = 1;
function newJournalLine(): JournalDraftLine {
  jSeq += 1;
  return { id: `jl-${jSeq}`, ledgerAccountId: '', debitAmount: '0.00', creditAmount: '0.00', memo: '' };
}

export function ChartOfAccountsPanel({
  canManageSettings,
  canRequestApprovals,
  today,
  money,
}: ChartOfAccountsPanelProps) {
  const [subTab, setSubTab] = useState<GlSubTab>('coa');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [accounts, setAccounts] = useState<LedgerAccountItem[]>([]);
  const [journals, setJournals] = useState<JournalSummaryItem[]>([]);
  const [selectedJournal, setSelectedJournal] = useState<JournalDetailItem | null>(null);
  const [trialBalance, setTrialBalance] = useState<TrialBalanceResponse | null>(null);
  const [asOf, setAsOf] = useState(today);

  // Create COA sub-account
  const [accCode, setAccCode] = useState('');
  const [accName, setAccName] = useState('');
  const [accType, setAccType] = useState<AccountType>('expense');
  const [accParentId, setAccParentId] = useState('');
  const [accDesc, setAccDesc] = useState('');

  // Manual journal form
  const [jeDate, setJeDate] = useState(today);
  const [jeDesc, setJeDesc] = useState('');
  const [jeLines, setJeLines] = useState<JournalDraftLine[]>([newJournalLine(), newJournalLine()]);

  // Reversal request modal
  const [reversingJournal, setReversingJournal] = useState<JournalSummaryItem | null>(null);
  const [revReason, setRevReason] = useState('');
  const [revDate, setRevDate] = useState(today);

  const loadAccounts = useCallback(async () => {
    try {
      const res = await apiRequest<{ items: LedgerAccountItem[] }>('/api/finance/ledger/accounts');
      setAccounts(res.items);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load chart of accounts.');
    }
  }, []);

  const loadJournals = useCallback(async () => {
    try {
      const res = await apiRequest<{ items: JournalSummaryItem[] }>('/api/finance/ledger/journals');
      setJournals(res.items);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load journal entries.');
    }
  }, []);

  const loadTrialBalance = useCallback(async () => {
    try {
      const qs = asOf ? `?asOf=${encodeURIComponent(asOf)}` : '';
      const res = await apiRequest<TrialBalanceResponse>(`/api/finance/ledger/trial-balance${qs}`);
      setTrialBalance(res);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load trial balance.');
    }
  }, [asOf]);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  useEffect(() => {
    if (subTab === 'journals') void loadJournals();
    if (subTab === 'trial-balance') void loadTrialBalance();
  }, [subTab, loadJournals, loadTrialBalance]);

  const nonControlActiveAccounts = accounts.filter((a) => a.isActive && !a.isControlAccount);
  const debitPreview = sumDecimalStrings(jeLines.map((l) => l.debitAmount));
  const creditPreview = sumDecimalStrings(jeLines.map((l) => l.creditAmount));
  const isDraftBalanced = debitPreview === creditPreview && debitPreview !== '0.00';

  async function handleCreateAccount(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/finance/ledger/accounts', {
        method: 'POST',
        body: JSON.stringify({
          code: accCode,
          name: accName,
          accountType: accType,
          parentId: accParentId || null,
          description: accDesc.trim() || null,
        }),
      });
      setNotice('Ledger account created.');
      setAccCode('');
      setAccName('');
      setAccParentId('');
      setAccDesc('');
      await loadAccounts();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create ledger account.');
    }
  }

  async function toggleAccountActive(acc: LedgerAccountItem) {
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/finance/ledger/accounts/${acc.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !acc.isActive }),
      });
      setNotice(`Account ${acc.code} ${acc.isActive ? 'deactivated' : 'activated'}.`);
      await loadAccounts();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to update ledger account.');
    }
  }

  async function openJournal(id: string) {
    setError(null);
    try {
      const res = await apiRequest<{ journal: JournalDetailItem }>(`/api/finance/ledger/journals/${id}`);
      setSelectedJournal(res.journal);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load journal entry.');
    }
  }

  async function handlePostManualJournal(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ entryNumber: string }>('/api/finance/ledger/journals', {
        method: 'POST',
        body: JSON.stringify({
          entryDate: jeDate,
          description: jeDesc,
          lines: jeLines.map((l) => ({
            ledgerAccountId: l.ledgerAccountId,
            debitAmount: l.debitAmount.trim() || '0.00',
            creditAmount: l.creditAmount.trim() || '0.00',
            memo: l.memo.trim() || null,
          })),
        }),
      });
      setNotice(`Journal entry ${res.entryNumber} posted.`);
      setJeDesc('');
      setJeLines([newJournalLine(), newJournalLine()]);
      await loadJournals();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to post journal entry.');
    }
  }

  async function handleRequestReversal(e: React.FormEvent) {
    e.preventDefault();
    if (!reversingJournal) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ requestNumber: string }>(
        `/api/finance/ledger/journals/${reversingJournal.id}/reversal-requests`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: revReason, reversalDate: revDate }),
        },
      );
      setNotice(
        `Reversal request ${res.requestNumber} submitted to the maker/checker queue. A second authorized user must approve it.`,
      );
      setReversingJournal(null);
      setRevReason('');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to request journal reversal.');
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {(
          [
            ['coa', 'Chart of accounts'],
            ['journals', 'Journal entries'],
            ['trial-balance', 'Trial balance'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setSubTab(key)}
            className={`px-3 py-1.5 text-xs font-medium rounded-md border ${
              subTab === key
                ? 'bg-blue-700 text-white border-blue-700'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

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

      {subTab === 'coa' && (
        <div className="space-y-6">
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-5 py-2.5">Code</th>
                    <th className="px-5 py-2.5">Account Name</th>
                    <th className="px-5 py-2.5">Type</th>
                    <th className="px-5 py-2.5">Normal</th>
                    <th className="px-5 py-2.5">Flags</th>
                    <th className="px-5 py-2.5">Status</th>
                    {canManageSettings && <th className="px-5 py-2.5 text-right">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {accounts.map((a) => (
                    <tr key={a.id}>
                      <td className="px-5 py-2.5 font-mono font-medium text-slate-900">{a.code}</td>
                      <td className="px-5 py-2.5">
                        <span className="font-medium text-slate-900">{a.name}</span>
                        {a.parentCode && (
                          <span className="block text-slate-500">Parent: {a.parentCode}</span>
                        )}
                      </td>
                      <td className="px-5 py-2.5 text-slate-700">{labelize(a.accountType)}</td>
                      <td className="px-5 py-2.5 text-slate-600">{labelize(a.normalBalance)}</td>
                      <td className="px-5 py-2.5 text-slate-600">
                        {[
                          a.isSystem ? 'System' : 'Custom',
                          a.isControlAccount ? 'Control' : null,
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </td>
                      <td className="px-5 py-2.5 text-slate-700">
                        {a.isActive ? 'Active' : 'Inactive'}
                      </td>
                      {canManageSettings && (
                        <td className="px-5 py-2.5 text-right">
                          {!a.isSystem && (
                            <button
                              type="button"
                              onClick={() => void toggleAccountActive(a)}
                              className="text-blue-700 hover:underline font-medium"
                            >
                              {a.isActive ? 'Deactivate' : 'Activate'}
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {canManageSettings && (
            <form
              onSubmit={(e) => void handleCreateAccount(e)}
              className="bg-white border border-slate-200 rounded-lg p-5 space-y-3"
            >
              <h3 className="text-sm font-semibold text-slate-900">Add custom ledger account</h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                <input
                  required
                  aria-label="Ledger account code"
                  value={accCode}
                  onChange={(e) => setAccCode(e.target.value)}
                  placeholder="Code (e.g. 5110)"
                  className="px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-md"
                />
                <input
                  required
                  aria-label="Ledger account name"
                  value={accName}
                  onChange={(e) => setAccName(e.target.value)}
                  placeholder="Account name"
                  className="px-2.5 py-2 text-xs border border-slate-300 rounded-md"
                />
                <select
                  aria-label="Ledger account type"
                  value={accType}
                  onChange={(e) => setAccType(e.target.value as AccountType)}
                  className="px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
                >
                  {ACCOUNT_TYPES.map((t) => (
                    <option key={t} value={t}>
                      {labelize(t)}
                    </option>
                  ))}
                </select>
                <select
                  aria-label="Parent ledger account"
                  value={accParentId}
                  onChange={(e) => setAccParentId(e.target.value)}
                  className="px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
                >
                  <option value="">No parent account</option>
                  {accounts
                    .filter((a) => a.accountType === accType)
                    .map((a) => (
                      <option key={a.id} value={a.id}>
                        {a.code} — {a.name}
                      </option>
                    ))}
                </select>
              </div>
              <div className="flex flex-wrap gap-2">
                <input
                  value={accDesc}
                  onChange={(e) => setAccDesc(e.target.value)}
                  placeholder="Optional description"
                  className="flex-1 min-w-[200px] px-2.5 py-2 text-xs border border-slate-300 rounded-md"
                />
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
                >
                  Add account
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {subTab === 'journals' && (
        <div className="space-y-6">
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-semibold text-slate-900">Append-only journal entries</h3>
              <span className="text-xs font-mono text-slate-500">{journals.length} entry/entries</span>
            </div>
            {journals.length === 0 ? (
              <p className="p-6 text-sm text-slate-500">No journal entries posted yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="px-5 py-2.5">Entry #</th>
                      <th className="px-5 py-2.5">Date / Period</th>
                      <th className="px-5 py-2.5">Source</th>
                      <th className="px-5 py-2.5">Description</th>
                      <th className="px-5 py-2.5 text-right">Debit</th>
                      <th className="px-5 py-2.5 text-right">Credit</th>
                      <th className="px-5 py-2.5 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {journals.map((j) => (
                      <tr key={j.id} className="hover:bg-slate-50">
                        <td className="px-5 py-2.5 font-mono">
                          <button
                            type="button"
                            onClick={() => void openJournal(j.id)}
                            className="font-medium text-blue-700 hover:underline"
                          >
                            {j.entryNumber}
                          </button>
                          {j.reversalOfEntryId && (
                            <span className="block text-[11px] text-amber-700">Reversal</span>
                          )}
                          {j.reversedByEntryId && (
                            <span className="block text-[11px] text-rose-700">Reversed</span>
                          )}
                        </td>
                        <td className="px-5 py-2.5 font-mono text-slate-600">
                          {j.entryDate}
                          <span className="block text-slate-400">{j.fiscalPeriodCode}</span>
                        </td>
                        <td className="px-5 py-2.5 text-slate-600">{labelize(j.sourceType)}</td>
                        <td className="px-5 py-2.5 text-slate-700">{j.description}</td>
                        <td className="px-5 py-2.5 text-right font-mono tabular-nums">
                          {money(j.totalDebit)}
                        </td>
                        <td className="px-5 py-2.5 text-right font-mono tabular-nums">
                          {money(j.totalCredit)}
                        </td>
                        <td className="px-5 py-2.5 text-right">
                          {canRequestApprovals &&
                            !j.reversalOfEntryId &&
                            !j.reversedByEntryId &&
                            j.sourceType !== 'opening_balance' && (
                              <button
                                type="button"
                                onClick={() => setReversingJournal(j)}
                                className="inline-flex items-center gap-1 text-rose-700 hover:underline"
                              >
                                <RotateCcw className="h-3 w-3" aria-hidden="true" />
                                Request reversal
                              </button>
                            )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {selectedJournal && (
            <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <h4 className="text-sm font-semibold text-slate-900">
                    {selectedJournal.entryNumber} — {selectedJournal.description}
                  </h4>
                  <p className="text-xs text-slate-500">
                    {selectedJournal.entryDate} · Period {selectedJournal.fiscalPeriodCode} ·{' '}
                    {labelize(selectedJournal.sourceType)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedJournal(null)}
                  className="text-xs text-slate-600 hover:text-slate-900"
                >
                  Close
                </button>
              </div>
              <table className="w-full text-xs text-left border border-slate-200">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <tr>
                    <th className="px-4 py-2">#</th>
                    <th className="px-4 py-2">Account</th>
                    <th className="px-4 py-2">Memo</th>
                    <th className="px-4 py-2 text-right">Debit</th>
                    <th className="px-4 py-2 text-right">Credit</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {selectedJournal.lines.map((l) => (
                    <tr key={l.id}>
                      <td className="px-4 py-2 font-mono">{l.lineNumber}</td>
                      <td className="px-4 py-2 font-mono">
                        {l.accountCode} — {l.accountName}
                      </td>
                      <td className="px-4 py-2 text-slate-600">{l.memo ?? '—'}</td>
                      <td className="px-4 py-2 text-right font-mono tabular-nums">
                        {Number(l.debitAmount) > 0 ? money(l.debitAmount) : '—'}
                      </td>
                      <td className="px-4 py-2 text-right font-mono tabular-nums">
                        {Number(l.creditAmount) > 0 ? money(l.creditAmount) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          {canManageSettings && (
            <form
              onSubmit={(e) => void handlePostManualJournal(e)}
              className="bg-white border border-slate-200 rounded-lg p-5 space-y-3"
            >
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-900">
                  Post manual journal entry (non-control accounts only)
                </h3>
                <span
                  className={`text-xs font-mono tabular-nums ${
                    isDraftBalanced ? 'text-emerald-700' : 'text-amber-700'
                  }`}
                >
                  DR {money(debitPreview)} / CR {money(creditPreview)}
                </span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <input
                  type="date"
                  required
                  aria-label="Journal entry date"
                  value={jeDate}
                  onChange={(e) => setJeDate(e.target.value)}
                  className="px-2.5 py-2 text-xs border border-slate-300 rounded-md"
                />
                <input
                  required
                  minLength={3}
                  aria-label="Journal description"
                  value={jeDesc}
                  onChange={(e) => setJeDesc(e.target.value)}
                  placeholder="Journal description / rationale"
                  className="sm:col-span-2 px-2.5 py-2 text-xs border border-slate-300 rounded-md"
                />
              </div>
              <div className="space-y-2">
                {jeLines.map((line, i) => (
                  <div key={line.id} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
                    <select
                      required
                      aria-label={`Account for journal line ${i + 1}`}
                      value={line.ledgerAccountId}
                      onChange={(e) =>
                        setJeLines((prev) =>
                          prev.map((item) =>
                            item.id === line.id ? { ...item, ledgerAccountId: e.target.value } : item,
                          ),
                        )
                      }
                      className="sm:col-span-5 px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
                    >
                      <option value="">Select non-control account</option>
                      {nonControlActiveAccounts.map((a) => (
                        <option key={a.id} value={a.id}>
                          {a.code} — {a.name}
                        </option>
                      ))}
                    </select>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      aria-label={`Debit for line ${i + 1}`}
                      value={line.debitAmount}
                      onChange={(e) =>
                        setJeLines((prev) =>
                          prev.map((item) =>
                            item.id === line.id ? { ...item, debitAmount: e.target.value } : item,
                          ),
                        )
                      }
                      placeholder="Debit"
                      className="sm:col-span-2 px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-md"
                    />
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      aria-label={`Credit for line ${i + 1}`}
                      value={line.creditAmount}
                      onChange={(e) =>
                        setJeLines((prev) =>
                          prev.map((item) =>
                            item.id === line.id ? { ...item, creditAmount: e.target.value } : item,
                          ),
                        )
                      }
                      placeholder="Credit"
                      className="sm:col-span-2 px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-md"
                    />
                    <input
                      aria-label={`Memo for line ${i + 1}`}
                      value={line.memo}
                      onChange={(e) =>
                        setJeLines((prev) =>
                          prev.map((item) =>
                            item.id === line.id ? { ...item, memo: e.target.value } : item,
                          ),
                        )
                      }
                      placeholder="Memo"
                      className="sm:col-span-2 px-2.5 py-2 text-xs border border-slate-300 rounded-md"
                    />
                    <button
                      type="button"
                      disabled={jeLines.length <= 2}
                      aria-label={`Remove journal line ${i + 1}`}
                      onClick={() => setJeLines((prev) => prev.filter((item) => item.id !== line.id))}
                      className="sm:col-span-1 p-2 text-slate-500 hover:text-rose-700 disabled:opacity-30"
                    >
                      <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    </button>
                  </div>
                ))}
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setJeLines((prev) => [...prev, newJournalLine()])}
                  className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
                >
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  Add line
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
                >
                  Post journal entry
                </button>
              </div>
            </form>
          )}
        </div>
      )}

      {subTab === 'trial-balance' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <label htmlFor="tb-as-of" className="text-xs font-medium text-slate-700">
              As of date:
            </label>
            <input
              id="tb-as-of"
              type="date"
              value={asOf}
              onChange={(e) => setAsOf(e.target.value)}
              className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-md"
            />
            <button
              type="button"
              onClick={() => void loadTrialBalance()}
              className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
            >
              Refresh trial balance
            </button>
            {trialBalance && (
              <span
                className={`ml-auto text-xs font-medium ${
                  trialBalance.isBalanced ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                {trialBalance.isBalanced ? 'Balanced' : 'Out of balance'}
              </span>
            )}
          </div>

          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {!trialBalance || trialBalance.accounts.length === 0 ? (
              <p className="p-6 text-sm text-slate-500">No posted GL balances as of the selected date.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="px-5 py-2.5">Code</th>
                      <th className="px-5 py-2.5">Account</th>
                      <th className="px-5 py-2.5">Type</th>
                      <th className="px-5 py-2.5 text-right">Total Debit</th>
                      <th className="px-5 py-2.5 text-right">Total Credit</th>
                      <th className="px-5 py-2.5 text-right">Net Balance</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {trialBalance.accounts.map((row) => (
                      <tr key={row.id}>
                        <td className="px-5 py-2.5 font-mono font-medium text-slate-900">
                          {row.code}
                        </td>
                        <td className="px-5 py-2.5 text-slate-900">{row.name}</td>
                        <td className="px-5 py-2.5 text-slate-600">{labelize(row.accountType)}</td>
                        <td className="px-5 py-2.5 text-right font-mono tabular-nums">
                          {money(row.totalDebit)}
                        </td>
                        <td className="px-5 py-2.5 text-right font-mono tabular-nums">
                          {money(row.totalCredit)}
                        </td>
                        <td className="px-5 py-2.5 text-right font-mono tabular-nums font-medium">
                          {money(row.netBalance)}
                        </td>
                      </tr>
                    ))}
                    <tr className="bg-slate-50 font-semibold">
                      <td colSpan={3} className="px-5 py-2.5">
                        Totals
                      </td>
                      <td className="px-5 py-2.5 text-right font-mono tabular-nums">
                        {money(trialBalance.totalDebits)}
                      </td>
                      <td className="px-5 py-2.5 text-right font-mono tabular-nums">
                        {money(trialBalance.totalCredits)}
                      </td>
                      <td className="px-5 py-2.5 text-right font-mono tabular-nums">
                        {trialBalance.isBalanced ? '0.00' : 'DIFF'}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {reversingJournal && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleRequestReversal(e)}
            className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-md space-y-4"
          >
            <h3 className="text-base font-semibold text-slate-900">
              Request reversal of {reversingJournal.entryNumber}
            </h3>
            <p className="text-xs text-slate-600">
              Submits a maker/checker approval request. A second distinct authorized user must approve before the reversing journal entry is posted.
            </p>
            <div>
              <label htmlFor="rev-date" className="block text-xs font-medium text-slate-700 mb-1">
                Reversal date
              </label>
              <input
                id="rev-date"
                type="date"
                required
                value={revDate}
                onChange={(e) => setRevDate(e.target.value)}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md"
              />
            </div>
            <textarea
              required
              minLength={3}
              rows={3}
              aria-label="Reversal reason"
              value={revReason}
              onChange={(e) => setRevReason(e.target.value)}
              placeholder="Mandatory reason for reversal..."
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  setReversingJournal(null);
                  setRevReason('');
                }}
                className="px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="px-4 py-2 text-xs font-medium text-white bg-rose-700 hover:bg-rose-800 rounded-md"
              >
                Submit reversal request
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
