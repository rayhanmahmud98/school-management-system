import { useCallback, useEffect, useState } from 'react';
import {
  FINANCIAL_ACCOUNT_STATUSES,
  FINANCIAL_ACCOUNT_TYPES,
  type FinancialAccountStatus,
  type FinancialAccountType,
} from '../../../shared/schemas/finance.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import {
  labelize,
  type AccountTransactionItem,
  type FinancialAccountItem,
} from './types.ts';

interface FinancialAccountsPanelProps {
  canManage: boolean;
  today: string;
  money: (val: number | string) => string;
}

export function FinancialAccountsPanel({ canManage, today, money }: FinancialAccountsPanelProps) {
  const [accounts, setAccounts] = useState<FinancialAccountItem[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Create form
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [accountType, setAccountType] = useState<FinancialAccountType>('bank');
  const [providerName, setProviderName] = useState('');
  const [accountNumber, setAccountNumber] = useState('');
  const [branchName, setBranchName] = useState('');
  const [openingBalance, setOpeningBalance] = useState('0.00');
  const [openingBalanceDate, setOpeningBalanceDate] = useState(today);
  const [allowNegative, setAllowNegative] = useState(false);

  // Statement modal/section
  const [selectedAccount, setSelectedAccount] = useState<FinancialAccountItem | null>(null);
  const [transactions, setTransactions] = useState<AccountTransactionItem[]>([]);
  const [txTotal, setTxTotal] = useState(0);

  // Edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editStatus, setEditStatus] = useState<FinancialAccountStatus>('active');

  const loadAccounts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiRequest<{ items: FinancialAccountItem[] }>('/api/finance/accounts');
      setAccounts(res.items);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load financial accounts.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAccounts();
  }, [loadAccounts]);

  async function openStatement(account: FinancialAccountItem) {
    setError(null);
    try {
      const res = await apiRequest<{
        account: FinancialAccountItem;
        total: number;
        items: AccountTransactionItem[];
      }>(`/api/finance/accounts/${account.id}/transactions`);
      setSelectedAccount(res.account);
      setTransactions(res.items);
      setTxTotal(res.total);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load account statement.');
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{
        id: string;
        openingEntryNumber: string | null;
      }>('/api/finance/accounts', {
        method: 'POST',
        body: JSON.stringify({
          code,
          name,
          accountType,
          providerName: providerName.trim() || null,
          accountNumber: accountNumber.trim() || null,
          branchName: branchName.trim() || null,
          openingBalance,
          openingBalanceDate,
          allowNegativeBalance: allowNegative,
        }),
      });
      setNotice(
        res.openingEntryNumber
          ? `Financial account created with opening balance journal ${res.openingEntryNumber}.`
          : 'Financial account created with zero opening balance.',
      );
      setCode('');
      setName('');
      setProviderName('');
      setAccountNumber('');
      setBranchName('');
      setOpeningBalance('0.00');
      setAllowNegative(false);
      await loadAccounts();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create financial account.');
    }
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingId) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/finance/accounts/${editingId}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editName.trim(),
          status: editStatus,
        }),
      });
      setNotice('Financial account updated.');
      setEditingId(null);
      await loadAccounts();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to update financial account.');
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

      <div className="p-3 text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-md">
        Balances shown below are computed strictly from the sum of signed transactions in the append-only account ledger. Account opening balances are posted once (DR cash/bank/MFS, CR 3000 Institutional Opening Equity) and are never added twice. Account identifiers are masked at rest.
      </div>

      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between">
          <h2 className="text-sm font-semibold text-slate-900">Institutional financial accounts</h2>
          <span className="text-xs font-mono text-slate-500">{accounts.length} account(s)</span>
        </div>
        {loading ? (
          <p className="p-6 text-sm text-slate-500">Loading accounts...</p>
        ) : accounts.length === 0 ? (
          <p className="p-6 text-sm text-slate-500">No cash, bank, or MFS accounts configured yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs text-left">
              <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                <tr>
                  <th className="px-5 py-2.5">Code / GL</th>
                  <th className="px-5 py-2.5">Account</th>
                  <th className="px-5 py-2.5">Type</th>
                  <th className="px-5 py-2.5">Masked #</th>
                  <th className="px-5 py-2.5 text-right">Opening (Meta)</th>
                  <th className="px-5 py-2.5 text-right">Current Balance</th>
                  <th className="px-5 py-2.5">Status</th>
                  <th className="px-5 py-2.5 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {accounts.map((acc) => (
                  <tr key={acc.id} className="hover:bg-slate-50">
                    <td className="px-5 py-3 font-mono">
                      <span className="font-medium text-slate-900">{acc.code}</span>
                      <span className="block text-slate-400">{acc.ledgerAccountCode}</span>
                    </td>
                    <td className="px-5 py-3">
                      <span className="font-medium text-slate-900">{acc.name}</span>
                      {acc.providerName && (
                        <span className="block text-slate-500">
                          {acc.providerName}
                          {acc.branchName ? ` · ${acc.branchName}` : ''}
                        </span>
                      )}
                    </td>
                    <td className="px-5 py-3 text-slate-700">{labelize(acc.accountType)}</td>
                    <td className="px-5 py-3 font-mono text-slate-600">
                      {acc.accountNumberMasked ?? '—'}
                    </td>
                    <td className="px-5 py-3 text-right font-mono tabular-nums text-slate-500">
                      {money(acc.openingBalanceMetadata)}
                      <span className="block text-[11px]">{acc.openingBalanceDate}</span>
                    </td>
                    <td className="px-5 py-3 text-right font-mono font-semibold tabular-nums text-slate-900">
                      {money(acc.currentBalance)}
                    </td>
                    <td className="px-5 py-3 text-slate-700">{labelize(acc.status)}</td>
                    <td className="px-5 py-3 text-right space-x-3 whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => void openStatement(acc)}
                        className="text-blue-700 hover:underline font-medium"
                      >
                        Statement
                      </button>
                      {canManage && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(acc.id);
                            setEditName(acc.name);
                            setEditStatus(acc.status);
                          }}
                          className="text-slate-600 hover:text-slate-900 hover:underline"
                        >
                          Edit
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

      {editingId && canManage && (
        <form
          onSubmit={(e) => void handleSaveEdit(e)}
          className="bg-white border border-slate-200 rounded-lg p-5 space-y-3"
        >
          <h3 className="text-sm font-semibold text-slate-900">Edit financial account</h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <input
              required
              aria-label="Edit account name"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              className="px-2.5 py-2 text-xs border border-slate-300 rounded-md"
            />
            <select
              aria-label="Edit account status"
              value={editStatus}
              onChange={(e) => setEditStatus(e.target.value as FinancialAccountStatus)}
              className="px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
            >
              {FINANCIAL_ACCOUNT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {labelize(s)}
                </option>
              ))}
            </select>
            <div className="flex gap-2">
              <button
                type="submit"
                className="px-3 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
              >
                Save changes
              </button>
              <button
                type="button"
                onClick={() => setEditingId(null)}
                className="px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-md"
              >
                Cancel
              </button>
            </div>
          </div>
        </form>
      )}

      {selectedAccount && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900">
                Statement: {selectedAccount.name} ({selectedAccount.code})
              </h3>
              <p className="text-xs text-slate-500">
                Authoritative balance: <span className="font-mono font-semibold text-slate-900">{money(selectedAccount.currentBalance)}</span> · {txTotal} transaction(s)
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSelectedAccount(null)}
              className="text-xs text-slate-600 hover:text-slate-900"
            >
              Close statement
            </button>
          </div>
          {transactions.length === 0 ? (
            <p className="p-6 text-sm text-slate-500">No transactions recorded on this account yet.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-5 py-2.5">Date</th>
                    <th className="px-5 py-2.5">Journal</th>
                    <th className="px-5 py-2.5">Source</th>
                    <th className="px-5 py-2.5">Description</th>
                    <th className="px-5 py-2.5 text-right">Signed Amount</th>
                    <th className="px-5 py-2.5 text-right">Running Balance</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {transactions.map((tx) => (
                    <tr key={tx.id}>
                      <td className="px-5 py-2.5 font-mono tabular-nums text-slate-500">
                        {tx.transactionDate}
                      </td>
                      <td className="px-5 py-2.5 font-mono text-slate-700">
                        {tx.journalEntryNumber}
                      </td>
                      <td className="px-5 py-2.5 text-slate-600">{labelize(tx.sourceType)}</td>
                      <td className="px-5 py-2.5 text-slate-700">{tx.description}</td>
                      <td
                        className={`px-5 py-2.5 text-right font-mono tabular-nums font-medium ${
                          tx.direction === 'inflow' ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        {tx.direction === 'inflow' ? `+${money(tx.amount)}` : money(tx.amount)}
                      </td>
                      <td className="px-5 py-2.5 text-right font-mono tabular-nums text-slate-900">
                        {money(tx.runningBalance)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {canManage && (
        <form
          onSubmit={(e) => void handleCreate(e)}
          className="bg-white border border-slate-200 rounded-lg p-5 space-y-3"
        >
          <h3 className="text-sm font-semibold text-slate-900">Add financial account</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            <input
              required
              aria-label="Financial account code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="Code (e.g. MAIN_BANK)"
              className="px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-md"
            />
            <input
              required
              aria-label="Financial account name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Account name"
              className="px-2.5 py-2 text-xs border border-slate-300 rounded-md"
            />
            <select
              aria-label="Financial account type"
              value={accountType}
              onChange={(e) => setAccountType(e.target.value as FinancialAccountType)}
              className="px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
            >
              {FINANCIAL_ACCOUNT_TYPES.map((t) => (
                <option key={t} value={t}>
                  {labelize(t)}
                </option>
              ))}
            </select>
            <input
              aria-label="Provider or bank name"
              value={providerName}
              onChange={(e) => setProviderName(e.target.value)}
              placeholder="Bank / MFS provider"
              className="px-2.5 py-2 text-xs border border-slate-300 rounded-md"
            />
            <input
              aria-label="Account number (masked on save)"
              value={accountNumber}
              onChange={(e) => setAccountNumber(e.target.value)}
              placeholder="Account # (stored masked)"
              className="px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-md"
            />
            <input
              aria-label="Branch name"
              value={branchName}
              onChange={(e) => setBranchName(e.target.value)}
              placeholder="Branch (optional)"
              className="px-2.5 py-2 text-xs border border-slate-300 rounded-md"
            />
            <input
              type="number"
              step="0.01"
              min="0"
              required
              aria-label="Opening balance"
              value={openingBalance}
              onChange={(e) => setOpeningBalance(e.target.value)}
              placeholder="Opening balance"
              className="px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-md"
            />
            <input
              type="date"
              required
              aria-label="Opening balance date"
              value={openingBalanceDate}
              onChange={(e) => setOpeningBalanceDate(e.target.value)}
              className="px-2.5 py-2 text-xs border border-slate-300 rounded-md"
            />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <label className="inline-flex items-center gap-2 text-xs text-slate-700">
              <input
                type="checkbox"
                checked={allowNegative}
                onChange={(e) => setAllowNegative(e.target.checked)}
              />
              Allow negative balance (e.g. bank overdraft)
            </label>
            <button
              type="submit"
              className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
            >
              Create account
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
