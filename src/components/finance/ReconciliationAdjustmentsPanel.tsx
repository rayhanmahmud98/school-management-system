import { useMemo, useState } from 'react';
import { Scale } from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import { RECONCILIATION_ADJUSTMENT_TYPES } from '../../../shared/schemas/finance.ts';
import { apiRequest } from '../../lib/api.ts';
import { extractSafeErrorMessage, getStatusBadgeClass } from './stage6dHelpers.ts';
import {
  ADJUSTMENT_TYPE_DEFAULT_DIRECTION,
  canDecideReconAdjustmentUi,
  filterEligibleAdjustmentLedgerAccounts,
  formatReconAmountWithSign,
  validateReconAdjustmentInput,
} from './stage6eHelpers.ts';
import {
  labelize,
  type LedgerAccountItem,
  type ReconAdjustmentDirectionDto,
  type ReconAdjustmentDto,
  type ReconAdjustmentTypeDto,
  type ReconSessionDetailDto,
} from './types.ts';

interface ReconciliationAdjustmentsPanelProps {
  currentUser: AuthenticatedUser;
  detail: ReconSessionDetailDto;
  ledgerAccounts: LedgerAccountItem[];
  canPropose: boolean;
  today: string;
  money: (val: number | string) => string;
  onChanged: (notice: string) => Promise<void>;
}

export function ReconciliationAdjustmentsPanel({
  currentUser,
  detail,
  ledgerAccounts,
  canPropose,
  today,
  money,
  onChanged,
}: ReconciliationAdjustmentsPanelProps) {
  const { session, statementItems, adjustments } = detail;

  const [statementItemId, setStatementItemId] = useState('');
  const [adjustmentType, setAdjustmentType] = useState<ReconAdjustmentTypeDto>('bank_charge');
  const [direction, setDirection] = useState<ReconAdjustmentDirectionDto>('outflow');
  const [amount, setAmount] = useState('');
  const [counterpartLedgerAccountId, setCounterpartLedgerAccountId] = useState('');
  const [adjustmentDate, setAdjustmentDate] = useState(session.periodEndDate || today);
  const [description, setDescription] = useState('');

  const [confirmOpen, setConfirmOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [deciding, setDeciding] = useState<{
    adj: ReconAdjustmentDto;
    action: 'approve' | 'reject';
  } | null>(null);
  const [decisionReason, setDecisionReason] = useState('');

  const eligibleAccounts = useMemo(
    () => filterEligibleAdjustmentLedgerAccounts(ledgerAccounts, adjustmentType),
    [ledgerAccounts, adjustmentType],
  );

  const selectedCounterpart = useMemo(
    () => ledgerAccounts.find((a) => a.id === counterpartLedgerAccountId) ?? null,
    [ledgerAccounts, counterpartLedgerAccountId],
  );

  const unmatchedStatementItems = useMemo(
    () => statementItems.filter((i) => i.matchStatus === 'unmatched'),
    [statementItems],
  );

  function handleTypeChange(nextType: ReconAdjustmentTypeDto) {
    setAdjustmentType(nextType);
    const fixedDir = ADJUSTMENT_TYPE_DEFAULT_DIRECTION[nextType];
    if (fixedDir) setDirection(fixedDir);
    setCounterpartLedgerAccountId('');
  }

  function handleRequestSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    const validationErr = validateReconAdjustmentInput(
      {
        adjustmentType,
        direction,
        amount,
        counterpartLedgerAccountId,
        adjustmentDate,
        description,
      },
      selectedCounterpart,
    );
    if (validationErr) {
      setError(validationErr);
      return;
    }
    setConfirmOpen(true);
  }

  async function handleConfirmPropose() {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await apiRequest<{
        id: string;
        approvalRequestId: string;
        requestNumber?: string;
        status: string;
      }>(`/api/finance/reconciliation/sessions/${session.id}/adjustments`, {
        method: 'POST',
        body: JSON.stringify({
          statementItemId: statementItemId || null,
          adjustmentType,
          direction,
          amount: amount.trim().replace(/,/g, ''),
          counterpartLedgerAccountId,
          adjustmentDate,
          description: description.trim(),
        }),
      });
      setConfirmOpen(false);
      setStatementItemId('');
      setAmount('');
      setDescription('');
      await onChanged(
        `Adjustment requested (${res.requestNumber ?? res.id.slice(0, 8)}). It is pending checker approval and has NOT been posted yet.`,
      );
    } catch (err) {
      setError(extractSafeErrorMessage(err, 'Unable to submit reconciliation adjustment request.'));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleConfirmDecision(e: React.FormEvent) {
    e.preventDefault();
    if (!deciding || submitting) return;
    if (deciding.action === 'reject' && decisionReason.trim().length < 3) {
      setError('Provide a rejection reason (minimum 3 characters).');
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await apiRequest(
        `/api/finance/reconciliation/sessions/${session.id}/adjustments/${deciding.adj.id}/${deciding.action}`,
        {
          method: 'POST',
          body: JSON.stringify({ reason: decisionReason.trim() || null }),
        },
      );
      const verb = deciding.action === 'approve' ? 'approved and posted' : 'rejected';
      setDeciding(null);
      setDecisionReason('');
      await onChanged(`Reconciliation adjustment ${verb}.`);
    } catch (err) {
      setError(extractSafeErrorMessage(err, 'Unable to record adjustment decision.'));
    } finally {
      setSubmitting(false);
    }
  }

  const requiredDir = ADJUSTMENT_TYPE_DEFAULT_DIRECTION[adjustmentType];

  return (
    <div className="space-y-6">
      {error && (
        <div role="alert" className="p-3 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
          {error}
        </div>
      )}

      {/* Adjustment request list */}
      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-slate-900">
            Reconciliation Adjustments ({adjustments.length})
          </h3>
          <span className="text-[11px] text-amber-800">
            Pending adjustments are not yet posted to account balances or the general ledger.
          </span>
        </div>
        {adjustments.length === 0 ? (
          <p className="p-5 text-xs text-slate-500">No reconciliation adjustments recorded for this session.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                <tr>
                  <th className="px-4 py-2 text-left font-medium">Date</th>
                  <th className="px-4 py-2 text-left font-medium">Type & direction</th>
                  <th className="px-4 py-2 text-left font-medium">Counterpart ledger</th>
                  <th className="px-4 py-2 text-left font-medium">Description</th>
                  <th className="px-4 py-2 text-right font-medium">Amount</th>
                  <th className="px-4 py-2 text-left font-medium">Status</th>
                  <th className="px-4 py-2 text-left font-medium">Journal</th>
                  <th className="px-4 py-2 text-right font-medium">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {adjustments.map((adj) => {
                  const canDecideThis = canDecideReconAdjustmentUi(adj, session.status, currentUser);
                  const isOwnPending = adj.status === 'pending_approval' && adj.requestedBy === currentUser.id;
                  return (
                    <tr key={adj.id}>
                      <td className="px-4 py-2.5 font-mono whitespace-nowrap">{adj.adjustmentDate}</td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <p className="font-medium text-slate-900">{labelize(adj.adjustmentType)}</p>
                        <p className="text-[11px] text-slate-500">{labelize(adj.direction)}</p>
                      </td>
                      <td className="px-4 py-2.5">
                        <span className="font-mono text-slate-800">{adj.counterpartCode}</span> ·{' '}
                        <span className="text-slate-600">{adj.counterpartName}</span>
                      </td>
                      <td className="px-4 py-2.5 max-w-[240px]">
                        <p className="text-slate-800">{adj.description}</p>
                        {adj.status === 'pending_approval' && (
                          <p className="text-[11px] text-amber-700 mt-0.5">
                            Pending approval — not posted to ledger
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono font-medium tabular-nums whitespace-nowrap">
                        {formatReconAmountWithSign(adj.signedAmount, money)}
                      </td>
                      <td className="px-4 py-2.5 whitespace-nowrap">
                        <span
                          className={`px-2 py-0.5 text-[10px] font-medium uppercase rounded border ${getStatusBadgeClass(
                            adj.status,
                          )}`}
                        >
                          {labelize(adj.status)}
                        </span>
                      </td>
                      <td className="px-4 py-2.5 font-mono text-slate-600 whitespace-nowrap">
                        {adj.journalEntryId ? adj.journalEntryId.slice(0, 8) : '—'}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        {canDecideThis ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setDeciding({ adj, action: 'approve' });
                                setDecisionReason('');
                              }}
                              className="px-2 py-1 text-[11px] font-medium text-white bg-emerald-700 hover:bg-emerald-800 rounded"
                            >
                              Approve
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setDeciding({ adj, action: 'reject' });
                                setDecisionReason('');
                              }}
                              className="px-2 py-1 text-[11px] font-medium text-white bg-rose-700 hover:bg-rose-800 rounded"
                            >
                              Reject
                            </button>
                          </div>
                        ) : isOwnPending ? (
                          <span className="text-[11px] text-amber-700">Awaiting second checker</span>
                        ) : (
                          <span className="text-slate-400">—</span>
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

      {/* Propose new adjustment */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <Scale className="w-4 h-4 text-indigo-600" aria-hidden="true" />
            Propose Reconciliation Adjustment
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Creates an approval request (never posts directly). Once approved by a distinct checker, a balanced journal entry and immutable account transaction post atomically.
          </p>
        </div>

        {!canPropose ? (
          <p className="text-xs text-slate-500">
            Proposing adjustments requires a Draft or Reopened session and{' '}
            <span className="font-mono">finance.reconciliation.adjust</span> permission.
          </p>
        ) : (
          <form onSubmit={handleRequestSubmit} className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <label className="block">
              <span className="text-slate-700 font-medium">Adjustment type</span>
              <select
                value={adjustmentType}
                onChange={(e) => handleTypeChange(e.target.value as ReconAdjustmentTypeDto)}
                className="mt-1 w-full px-2.5 py-2 border border-slate-300 rounded-md bg-white"
              >
                {RECONCILIATION_ADJUSTMENT_TYPES.map((t) => (
                  <option key={t} value={t}>
                    {labelize(t)}
                  </option>
                ))}
              </select>
            </label>

            <label className="block">
              <span className="text-slate-700 font-medium">Direction</span>
              <select
                value={direction}
                disabled={Boolean(requiredDir)}
                onChange={(e) => setDirection(e.target.value as ReconAdjustmentDirectionDto)}
                className="mt-1 w-full px-2.5 py-2 border border-slate-300 rounded-md bg-white disabled:bg-slate-50"
              >
                <option value="outflow">Outflow (reduces account balance)</option>
                <option value="inflow">Inflow (increases account balance)</option>
              </select>
            </label>

            <label className="block">
              <span className="text-slate-700 font-medium">Amount ({session.currencyCode})</span>
              <input
                type="text"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="0.00"
                className="mt-1 w-full px-2.5 py-2 font-mono tabular-nums border border-slate-300 rounded-md"
              />
            </label>

            <label className="block md:col-span-2">
              <span className="text-slate-700 font-medium">Counterpart ledger account</span>
              <select
                required
                value={counterpartLedgerAccountId}
                onChange={(e) => setCounterpartLedgerAccountId(e.target.value)}
                className="mt-1 w-full px-2.5 py-2 border border-slate-300 rounded-md bg-white"
              >
                <option value="">Select eligible ledger account...</option>
                {eligibleAccounts.map((acc) => (
                  <option key={acc.id} value={acc.id}>
                    {acc.code} — {acc.name} ({labelize(acc.accountType)})
                  </option>
                ))}
              </select>
              {adjustmentType === 'bank_charge' && (
                <span className="text-[11px] text-slate-500 mt-0.5 block">
                  Bank/MFS charges must post to a dedicated expense account (5800 Reconciliation Variance is blocked).
                </span>
              )}
              {adjustmentType === 'interest_income' && (
                <span className="text-[11px] text-slate-500 mt-0.5 block">
                  Interest income must post to a revenue account (5800 Reconciliation Variance is blocked).
                </span>
              )}
            </label>

            <label className="block">
              <span className="text-slate-700 font-medium">Adjustment date</span>
              <input
                type="date"
                required
                value={adjustmentDate}
                onChange={(e) => setAdjustmentDate(e.target.value)}
                className="mt-1 w-full px-2.5 py-2 border border-slate-300 rounded-md bg-white"
              />
            </label>

            <label className="block md:col-span-3">
              <span className="text-slate-700 font-medium">Linked statement item (optional)</span>
              <select
                value={statementItemId}
                onChange={(e) => setStatementItemId(e.target.value)}
                className="mt-1 w-full px-2.5 py-2 border border-slate-300 rounded-md bg-white"
              >
                <option value="">Not linked to a specific statement line</option>
                {unmatchedStatementItems.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.statementDate} · {i.description} · {formatReconAmountWithSign(i.signedAmount, money)}
                  </option>
                ))}
              </select>
            </label>

            <label className="block md:col-span-3">
              <span className="text-slate-700 font-medium">Reason & audit description</span>
              <textarea
                required
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Explain the adjustment (e.g. Monthly account maintenance charge per bank statement)"
                className="mt-1 w-full px-2.5 py-2 border border-slate-300 rounded-md"
              />
            </label>

            <div className="md:col-span-3 flex justify-end">
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-2 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-md"
              >
                Review & request adjustment
              </button>
            </div>
          </form>
        )}
      </section>

      {confirmOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="recon-adj-confirm-title"
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
        >
          <div className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-md space-y-4">
            <h4 id="recon-adj-confirm-title" className="text-base font-semibold text-slate-900">
              Submit adjustment for approval
            </h4>
            <dl className="text-xs space-y-1.5 border border-slate-200 rounded-md p-3 bg-slate-50">
              <div className="flex justify-between">
                <dt className="text-slate-500">Type / Direction</dt>
                <dd className="font-medium text-slate-900">
                  {labelize(adjustmentType)} · {labelize(direction)}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Amount</dt>
                <dd className="font-mono font-semibold text-slate-900 tabular-nums">
                  {money(amount.trim())}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Counterpart</dt>
                <dd className="font-mono text-slate-900">
                  {selectedCounterpart ? `${selectedCounterpart.code} ${selectedCounterpart.name}` : '—'}
                </dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Date</dt>
                <dd className="font-mono text-slate-900">{adjustmentDate}</dd>
              </div>
            </dl>
            <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md p-2.5">
              This request will NOT change account balances until a second authorized checker approves it.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setConfirmOpen(false)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleConfirmPropose()}
                className="px-4 py-1.5 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-md"
              >
                {submitting ? 'Submitting...' : 'Submit request'}
              </button>
            </div>
          </div>
        </div>
      )}

      {deciding && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="recon-adj-decide-title"
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
        >
          <form
            onSubmit={(e) => void handleConfirmDecision(e)}
            className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-md space-y-4"
          >
            <h4 id="recon-adj-decide-title" className="text-base font-semibold text-slate-900">
              {deciding.action === 'approve' ? 'Approve & post adjustment' : 'Reject adjustment request'}
            </h4>
            <p className="text-xs text-slate-600">
              {labelize(deciding.adj.adjustmentType)} · {formatReconAmountWithSign(deciding.adj.signedAmount, money)} ·{' '}
              {deciding.adj.counterpartCode} ({deciding.adj.counterpartName})
            </p>
            <label className="block text-xs">
              <span className="font-medium text-slate-700">
                {deciding.action === 'reject' ? 'Rejection reason (required)' : 'Decision note (optional)'}
              </span>
              <textarea
                required={deciding.action === 'reject'}
                rows={3}
                value={decisionReason}
                onChange={(e) => setDecisionReason(e.target.value)}
                className="mt-1 w-full px-3 py-2 border border-slate-300 rounded-md"
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={submitting}
                onClick={() => setDeciding(null)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className={`px-4 py-1.5 text-xs font-medium text-white rounded-md disabled:opacity-50 ${
                  deciding.action === 'approve'
                    ? 'bg-emerald-700 hover:bg-emerald-800'
                    : 'bg-rose-700 hover:bg-rose-800'
                }`}
              >
                {submitting
                  ? 'Saving...'
                  : deciding.action === 'approve'
                    ? 'Approve & post'
                    : 'Confirm reject'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
