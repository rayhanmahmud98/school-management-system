import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import type { AccountTransferStatus } from '../../shared/schemas/finance.ts';
import { query, withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import { buildReversalLines, signedAccountTransactionAmount } from '../lib/financeAccounting.ts';
import {
  assertAccountCanOutflow,
  assertTransferStatusTransition,
  buildAccountTransferJournalLines,
  sortAccountIdsForLocking,
  validateTransferInput,
} from '../lib/financeTransfersExpenses.ts';
import { fromMinorUnits, toMinorUnits } from '../lib/money.ts';
import {
  createApprovalRequestTx,
  nextAccountingSequence,
  postJournalEntryTx,
  type ActorAuthContext,
} from '../repositories/accountingRepository.ts';
import type { FinanceMeta } from '../repositories/financeRepository.ts';
import { writeAuditLog } from '../repositories/userRepository.ts';

function dateStr(v: Date | string | null | undefined): string {
  if (!v) return '';
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

function canOverrideSoftClosed(actor: ActorAuthContext): boolean {
  return actor.role === 'admin' || actor.permissions.includes('finance.periods.override');
}

async function lockFinancialAccountsOrderedTx(client: PoolClient, firstId: string, secondId: string) {
  const [idA, idB] = sortAccountIdsForLocking(firstId, secondId);
  const res = await client.query<{
    id: string;
    code: string;
    name: string;
    account_type: string;
    ledger_account_id: string;
    allow_negative_balance: boolean;
    status: string;
  }>(
    `SELECT id, code, name, account_type, ledger_account_id, allow_negative_balance, status
     FROM financial_accounts
     WHERE id IN ($1, $2)
     ORDER BY id ASC
     FOR UPDATE`,
    [idA, idB],
  );
  const map = new Map(res.rows.map((r) => [r.id, r]));
  return map;
}

async function getDerivedAccountBalanceTx(client: PoolClient, accountId: string): Promise<string> {
  const res = await client.query<{ current_balance: string }>(
    `SELECT COALESCE(SUM(amount), 0)::NUMERIC(14,2)::text AS current_balance
     FROM financial_account_transactions
     WHERE financial_account_id = $1`,
    [accountId],
  );
  return res.rows[0]?.current_balance ?? '0.00';
}

export async function listAccountTransfers(filters: {
  status?: AccountTransferStatus;
  accountId?: string;
  from?: string;
  to?: string;
  search?: string;
  page: number;
  pageSize: number;
}) {
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filters.status) {
    params.push(filters.status);
    clauses.push(`t.status = $${params.length}`);
  }
  if (filters.accountId) {
    params.push(filters.accountId);
    clauses.push(`(t.source_account_id = $${params.length} OR t.destination_account_id = $${params.length})`);
  }
  if (filters.from) {
    params.push(filters.from);
    clauses.push(`t.transfer_date >= $${params.length}::date`);
  }
  if (filters.to) {
    params.push(filters.to);
    clauses.push(`t.transfer_date <= $${params.length}::date`);
  }
  if (filters.search) {
    params.push(`%${filters.search}%`);
    clauses.push(
      `(t.transfer_number ILIKE $${params.length} OR t.reason ILIKE $${params.length} OR COALESCE(t.reference_number, '') ILIKE $${params.length})`,
    );
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const countRes = await query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM account_transfers t ${whereSql}`,
    params,
  );
  const total = countRes.rows[0]?.total ?? 0;

  const limitParam = params.length + 1;
  const offsetParam = params.length + 2;
  const res = await query<{
    id: string;
    transfer_number: string;
    source_account_id: string;
    source_code: string;
    source_name: string;
    source_type: string;
    destination_account_id: string;
    destination_code: string;
    destination_name: string;
    destination_type: string;
    amount: string;
    transfer_date: Date | string;
    reference_number: string | null;
    reason: string;
    status: AccountTransferStatus;
    approval_request_id: string;
    approval_request_number: string | null;
    journal_entry_id: string | null;
    journal_entry_number: string | null;
    reversal_approval_request_id: string | null;
    reversal_journal_entry_id: string | null;
    reversal_reason: string | null;
    requested_by: string;
    requested_by_name: string | null;
    approved_by_name: string | null;
    executed_by_name: string | null;
    reversed_by_name: string | null;
    requested_at: Date;
    approved_at: Date | null;
    executed_at: Date | null;
    reversed_at: Date | null;
  }>(
    `SELECT t.id, t.transfer_number,
            t.source_account_id, sa.code AS source_code, sa.name AS source_name, sa.account_type AS source_type,
            t.destination_account_id, da.code AS destination_code, da.name AS destination_name, da.account_type AS destination_type,
            t.amount::text, t.transfer_date, t.reference_number, t.reason, t.status,
            t.approval_request_id, ar.request_number AS approval_request_number,
            t.journal_entry_id, je.entry_number AS journal_entry_number,
            t.reversal_approval_request_id, t.reversal_journal_entry_id, t.reversal_reason,
            t.requested_by, ur.full_name AS requested_by_name,
            ua.full_name AS approved_by_name,
            ue.full_name AS executed_by_name,
            uv.full_name AS reversed_by_name,
            t.requested_at, t.approved_at, t.executed_at, t.reversed_at
     FROM account_transfers t
     INNER JOIN financial_accounts sa ON sa.id = t.source_account_id
     INNER JOIN financial_accounts da ON da.id = t.destination_account_id
     LEFT JOIN finance_approval_requests ar ON ar.id = t.approval_request_id
     LEFT JOIN journal_entries je ON je.id = t.journal_entry_id
     LEFT JOIN users ur ON ur.id = t.requested_by
     LEFT JOIN users ua ON ua.id = t.approved_by
     LEFT JOIN users ue ON ue.id = t.executed_by
     LEFT JOIN users uv ON uv.id = t.reversed_by
     ${whereSql}
     ORDER BY t.transfer_date DESC, t.created_at DESC
     LIMIT $${limitParam} OFFSET $${offsetParam}`,
    [...params, filters.pageSize, (filters.page - 1) * filters.pageSize],
  );

  return {
    total,
    page: filters.page,
    pageSize: filters.pageSize,
    items: res.rows.map((r) => ({
      id: r.id,
      transferNumber: r.transfer_number,
      sourceAccountId: r.source_account_id,
      sourceAccountCode: r.source_code,
      sourceAccountName: r.source_name,
      sourceAccountType: r.source_type,
      destinationAccountId: r.destination_account_id,
      destinationAccountCode: r.destination_code,
      destinationAccountName: r.destination_name,
      destinationAccountType: r.destination_type,
      amount: r.amount,
      transferDate: dateStr(r.transfer_date),
      referenceNumber: r.reference_number,
      reason: r.reason,
      status: r.status,
      approvalRequestId: r.approval_request_id,
      approvalRequestNumber: r.approval_request_number,
      journalEntryId: r.journal_entry_id,
      journalEntryNumber: r.journal_entry_number,
      reversalApprovalRequestId: r.reversal_approval_request_id,
      reversalJournalEntryId: r.reversal_journal_entry_id,
      reversalReason: r.reversal_reason,
      requestedBy: r.requested_by,
      requestedByName: r.requested_by_name,
      approvedByName: r.approved_by_name,
      executedByName: r.executed_by_name,
      reversedByName: r.reversed_by_name,
      requestedAt: r.requested_at.toISOString(),
      approvedAt: r.approved_at?.toISOString() ?? null,
      executedAt: r.executed_at?.toISOString() ?? null,
      reversedAt: r.reversed_at?.toISOString() ?? null,
    })),
  };
}

export async function getAccountTransferDetail(id: string) {
  const res = await query<{
    id: string;
    transfer_number: string;
    source_account_id: string;
    source_code: string;
    source_name: string;
    source_type: string;
    source_masked: string | null;
    destination_account_id: string;
    destination_code: string;
    destination_name: string;
    destination_type: string;
    destination_masked: string | null;
    amount: string;
    transfer_date: Date | string;
    reference_number: string | null;
    reason: string;
    status: AccountTransferStatus;
    approval_request_id: string;
    approval_request_number: string | null;
    journal_entry_id: string | null;
    journal_entry_number: string | null;
    reversal_approval_request_id: string | null;
    reversal_journal_entry_id: string | null;
    reversal_journal_entry_number: string | null;
    reversal_reason: string | null;
    requested_by: string;
    requested_by_name: string | null;
    approved_by_name: string | null;
    executed_by_name: string | null;
    reversed_by_name: string | null;
    requested_at: Date;
    approved_at: Date | null;
    executed_at: Date | null;
    reversed_at: Date | null;
  }>(
    `SELECT t.id, t.transfer_number,
            t.source_account_id, sa.code AS source_code, sa.name AS source_name,
            sa.account_type AS source_type, sa.account_number_masked AS source_masked,
            t.destination_account_id, da.code AS destination_code, da.name AS destination_name,
            da.account_type AS destination_type, da.account_number_masked AS destination_masked,
            t.amount::text, t.transfer_date, t.reference_number, t.reason, t.status,
            t.approval_request_id, ar.request_number AS approval_request_number,
            t.journal_entry_id, je.entry_number AS journal_entry_number,
            t.reversal_approval_request_id,
            t.reversal_journal_entry_id, rje.entry_number AS reversal_journal_entry_number,
            t.reversal_reason,
            t.requested_by, ur.full_name AS requested_by_name,
            ua.full_name AS approved_by_name,
            ue.full_name AS executed_by_name,
            uv.full_name AS reversed_by_name,
            t.requested_at, t.approved_at, t.executed_at, t.reversed_at
     FROM account_transfers t
     INNER JOIN financial_accounts sa ON sa.id = t.source_account_id
     INNER JOIN financial_accounts da ON da.id = t.destination_account_id
     LEFT JOIN finance_approval_requests ar ON ar.id = t.approval_request_id
     LEFT JOIN journal_entries je ON je.id = t.journal_entry_id
     LEFT JOIN journal_entries rje ON rje.id = t.reversal_journal_entry_id
     LEFT JOIN users ur ON ur.id = t.requested_by
     LEFT JOIN users ua ON ua.id = t.approved_by
     LEFT JOIN users ue ON ue.id = t.executed_by
     LEFT JOIN users uv ON uv.id = t.reversed_by
     WHERE t.id = $1`,
    [id],
  );
  const r = res.rows[0];
  if (!r) {
    throw new AppError(404, 'TRANSFER_NOT_FOUND', 'Account transfer not found.');
  }

  const txRes = await query<{
    id: string;
    financial_account_id: string;
    direction: string;
    amount: string;
    source_type: string;
    transaction_date: Date | string;
    description: string;
  }>(
    `SELECT id, financial_account_id, direction, amount::text, source_type, transaction_date, description
     FROM financial_account_transactions
     WHERE source_id = $1
       AND source_type IN ('transfer_out', 'transfer_in', 'transfer_reversal')
     ORDER BY created_at ASC`,
    [id],
  );

  return {
    id: r.id,
    transferNumber: r.transfer_number,
    sourceAccountId: r.source_account_id,
    sourceAccountCode: r.source_code,
    sourceAccountName: r.source_name,
    sourceAccountType: r.source_type,
    sourceAccountMasked: r.source_masked,
    destinationAccountId: r.destination_account_id,
    destinationAccountCode: r.destination_code,
    destinationAccountName: r.destination_name,
    destinationAccountType: r.destination_type,
    destinationAccountMasked: r.destination_masked,
    amount: r.amount,
    transferDate: dateStr(r.transfer_date),
    referenceNumber: r.reference_number,
    reason: r.reason,
    status: r.status,
    approvalRequestId: r.approval_request_id,
    approvalRequestNumber: r.approval_request_number,
    journalEntryId: r.journal_entry_id,
    journalEntryNumber: r.journal_entry_number,
    reversalApprovalRequestId: r.reversal_approval_request_id,
    reversalJournalEntryId: r.reversal_journal_entry_id,
    reversalJournalEntryNumber: r.reversal_journal_entry_number,
    reversalReason: r.reversal_reason,
    requestedBy: r.requested_by,
    requestedByName: r.requested_by_name,
    approvedByName: r.approved_by_name,
    executedByName: r.executed_by_name,
    reversedByName: r.reversed_by_name,
    requestedAt: r.requested_at.toISOString(),
    approvedAt: r.approved_at?.toISOString() ?? null,
    executedAt: r.executed_at?.toISOString() ?? null,
    reversedAt: r.reversed_at?.toISOString() ?? null,
    transactions: txRes.rows.map((tx) => ({
      id: tx.id,
      financialAccountId: tx.financial_account_id,
      direction: tx.direction,
      amount: tx.amount,
      sourceType: tx.source_type,
      transactionDate: dateStr(tx.transaction_date),
      description: tx.description,
    })),
  };
}

/**
 * Creates a pending account transfer and its linked maker/checker approval request atomically.
 * Does NOT alter either financial account balance or post any GL journal entry.
 */
export async function createAccountTransfer(
  input: {
    sourceAccountId: string;
    destinationAccountId: string;
    amount: string | number;
    transferDate: string;
    referenceNumber: string | null;
    reason: string;
    idempotencyKey: string | null;
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    if (input.idempotencyKey) {
      const existing = await client.query<{
        id: string;
        transfer_number: string;
        status: AccountTransferStatus;
        approval_request_id: string;
        source_account_id: string;
        destination_account_id: string;
        amount: string;
      }>(
        `SELECT id, transfer_number, status, approval_request_id,
                source_account_id, destination_account_id, amount::text
         FROM account_transfers
         WHERE idempotency_key = $1`,
        [input.idempotencyKey],
      );
      const ex = existing.rows[0];
      if (ex) {
        if (
          ex.source_account_id !== input.sourceAccountId ||
          ex.destination_account_id !== input.destinationAccountId ||
          toMinorUnits(ex.amount) !== toMinorUnits(input.amount)
        ) {
          throw new AppError(
            409,
            'IDEMPOTENCY_CONFLICT',
            'Idempotency key was already used for a different transfer request.',
          );
        }
        return {
          id: ex.id,
          transferNumber: ex.transfer_number,
          status: ex.status,
          approvalRequestId: ex.approval_request_id,
          alreadyExisted: true,
        };
      }
    }

    if (input.sourceAccountId === input.destinationAccountId) {
      throw new AppError(
        400,
        'SAME_TRANSFER_ACCOUNTS',
        'Source and destination financial accounts must be different.',
      );
    }

    const accounts = await lockFinancialAccountsOrderedTx(
      client,
      input.sourceAccountId,
      input.destinationAccountId,
    );
    const source = accounts.get(input.sourceAccountId);
    const dest = accounts.get(input.destinationAccountId);
    if (!source) {
      throw new AppError(404, 'SOURCE_ACCOUNT_NOT_FOUND', 'Source financial account not found.');
    }
    if (!dest) {
      throw new AppError(404, 'DESTINATION_ACCOUNT_NOT_FOUND', 'Destination financial account not found.');
    }

    const { amountFormatted } = validateTransferInput({
      sourceAccountId: source.id,
      destinationAccountId: dest.id,
      sourceStatus: source.status,
      destinationStatus: dest.status,
      amount: input.amount,
      reason: input.reason,
    });

    const transferId = crypto.randomUUID();
    const transferNumber = await nextAccountingSequence(client, 'TRF', input.transferDate);
    const approval = await createApprovalRequestTx(
      client,
      {
        requestType: 'account_transfer',
        targetType: 'account_transfer',
        targetId: transferId,
        amount: amountFormatted,
        reason: input.reason,
        payload: {
          transferId,
          transferNumber,
          sourceAccountId: source.id,
          sourceAccountCode: source.code,
          destinationAccountId: dest.id,
          destinationAccountCode: dest.code,
          amount: amountFormatted,
          transferDate: input.transferDate,
          referenceNumber: input.referenceNumber,
        },
        supersedesRequestId: null,
      },
      meta,
    );

    await client.query(
      `INSERT INTO account_transfers (
         id, transfer_number, source_account_id, destination_account_id, amount,
         transfer_date, reference_number, reason, status,
         approval_request_id, requested_by, idempotency_key
       ) VALUES ($1, $2, $3, $4, $5::numeric, $6::date, $7, $8, 'pending_approval', $9, $10, $11)`,
      [
        transferId,
        transferNumber,
        source.id,
        dest.id,
        amountFormatted,
        input.transferDate,
        input.referenceNumber,
        input.reason,
        approval.id,
        meta.actorUserId,
        input.idempotencyKey,
      ],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'account_transfer_requested',
      targetType: 'account_transfer',
      targetId: transferId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        transferNumber,
        sourceAccountCode: source.code,
        destinationAccountCode: dest.code,
        amount: amountFormatted,
        transferDate: input.transferDate,
        approvalRequestId: approval.id,
        approvalRequestNumber: approval.requestNumber,
      },
    });

    return {
      id: transferId,
      transferNumber,
      status: 'pending_approval' as const,
      approvalRequestId: approval.id,
      approvalRequestNumber: approval.requestNumber,
      alreadyExisted: false,
    };
  });
}

/**
 * Executes an approved account transfer atomically inside the caller's transaction:
 * locks transfer + both accounts in deterministic UUID order, checks source balance policy,
 * posts balanced DR destination / CR source GL journal, inserts transfer_out & transfer_in.
 */
export async function executeAccountTransferApprovalTx(
  client: PoolClient,
  reqRow: { id: string; target_id: string | null; reason: string; payload_json: Record<string, unknown> },
  actor: ActorAuthContext,
  meta: FinanceMeta,
): Promise<Record<string, unknown>> {
  const trfRes = await client.query<{
    id: string;
    transfer_number: string;
    source_account_id: string;
    destination_account_id: string;
    amount: string;
    transfer_date: Date | string;
    reference_number: string | null;
    reason: string;
    status: AccountTransferStatus;
    requested_by: string;
  }>(
    `SELECT id, transfer_number, source_account_id, destination_account_id,
            amount::text, transfer_date, reference_number, reason, status, requested_by
     FROM account_transfers
     WHERE approval_request_id = $1
     FOR UPDATE`,
    [reqRow.id],
  );
  const trf = trfRes.rows[0];
  if (!trf) {
    throw new AppError(404, 'TRANSFER_NOT_FOUND', 'Linked account transfer record not found.');
  }
  if (trf.requested_by === actor.userId) {
    throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'Requester cannot approve their own transfer.');
  }
  assertTransferStatusTransition(trf.status, 'executed');

  const accounts = await lockFinancialAccountsOrderedTx(
    client,
    trf.source_account_id,
    trf.destination_account_id,
  );
  const source = accounts.get(trf.source_account_id);
  const dest = accounts.get(trf.destination_account_id);
  if (!source || !dest) {
    throw new AppError(404, 'FINANCIAL_ACCOUNT_NOT_FOUND', 'One or both transfer accounts no longer exist.');
  }

  validateTransferInput({
    sourceAccountId: source.id,
    destinationAccountId: dest.id,
    sourceStatus: source.status,
    destinationStatus: dest.status,
    amount: trf.amount,
    reason: trf.reason,
  });

  const sourceBalance = await getDerivedAccountBalanceTx(client, source.id);
  const outflowCheck = assertAccountCanOutflow({
    accountCode: source.code,
    accountStatus: source.status,
    currentBalance: sourceBalance,
    outflowAmount: trf.amount,
    allowNegativeBalance: source.allow_negative_balance,
    actionLabel: `transfer ${trf.transfer_number}`,
  });

  const transferDate = dateStr(trf.transfer_date);
  const { lines, amountFormatted } = buildAccountTransferJournalLines({
    transferNumber: trf.transfer_number,
    sourceAccountId: source.id,
    sourceAccountCode: source.code,
    sourceLedgerAccountId: source.ledger_account_id,
    destinationAccountId: dest.id,
    destinationAccountCode: dest.code,
    destinationLedgerAccountId: dest.ledger_account_id,
    amount: trf.amount,
  });

  const je = await postJournalEntryTx(
    client,
    {
      entryDate: transferDate,
      sourceType: 'transfer',
      sourceId: trf.id,
      description: `Account transfer ${trf.transfer_number}: ${source.code} to ${dest.code}`.slice(0, 400),
      idempotencyKey: `transfer:${trf.id}`,
      approvalRequestId: reqRow.id,
      approvedBy: actor.userId,
      allowControlAccounts: true,
      allowSoftClosedOverride: canOverrideSoftClosed(actor),
      lines,
    },
    meta,
  );

  await client.query(
    `INSERT INTO financial_account_transactions (
       financial_account_id, journal_entry_id, transaction_date,
       direction, amount, source_type, source_id, external_reference, description, recorded_by
     ) VALUES ($1, $2, $3::date, 'outflow', $4::numeric, 'transfer_out', $5, $6, $7, $8)`,
    [
      source.id,
      je.id,
      transferDate,
      signedAccountTransactionAmount('outflow', amountFormatted),
      trf.id,
      trf.reference_number,
      `Transfer ${trf.transfer_number} to ${dest.code}`.slice(0, 300),
      actor.userId,
    ],
  );
  await client.query(
    `INSERT INTO financial_account_transactions (
       financial_account_id, journal_entry_id, transaction_date,
       direction, amount, source_type, source_id, external_reference, description, recorded_by
     ) VALUES ($1, $2, $3::date, 'inflow', $4::numeric, 'transfer_in', $5, $6, $7, $8)`,
    [
      dest.id,
      je.id,
      transferDate,
      signedAccountTransactionAmount('inflow', amountFormatted),
      trf.id,
      trf.reference_number,
      `Transfer ${trf.transfer_number} from ${source.code}`.slice(0, 300),
      actor.userId,
    ],
  );

  await client.query(
    `UPDATE account_transfers
     SET status = 'executed',
         approved_by = $2,
         approved_at = NOW(),
         executed_by = $2,
         executed_at = NOW(),
         journal_entry_id = $3,
         updated_at = NOW()
     WHERE id = $1`,
    [trf.id, actor.userId, je.id],
  );

  await writeAuditLog(client, {
    actorUserId: actor.userId,
    eventType: 'account_transfer_executed',
    targetType: 'account_transfer',
    targetId: trf.id,
    severity: outflowCheck.wentNegative ? 'warning' : 'info',
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    metadata: {
      transferNumber: trf.transfer_number,
      sourceAccountCode: source.code,
      destinationAccountCode: dest.code,
      amount: amountFormatted,
      journalEntryId: je.id,
      journalEntryNumber: je.entryNumber,
      sourceNextBalance: outflowCheck.nextBalance,
      wentNegative: outflowCheck.wentNegative,
    },
  });

  return {
    transferId: trf.id,
    transferNumber: trf.transfer_number,
    journalEntryId: je.id,
    journalEntryNumber: je.entryNumber,
    amount: amountFormatted,
    sourceAccountCode: source.code,
    destinationAccountCode: dest.code,
  };
}

export async function rejectAccountTransferApprovalTx(
  client: PoolClient,
  reqRow: { id: string },
  reason: string | null,
  meta: FinanceMeta,
) {
  const trfRes = await client.query<{ id: string; transfer_number: string; status: AccountTransferStatus }>(
    `SELECT id, transfer_number, status
     FROM account_transfers
     WHERE approval_request_id = $1
     FOR UPDATE`,
    [reqRow.id],
  );
  const trf = trfRes.rows[0];
  if (!trf || trf.status !== 'pending_approval') return;

  await client.query(
    `UPDATE account_transfers SET status = 'rejected', updated_at = NOW() WHERE id = $1`,
    [trf.id],
  );
  await writeAuditLog(client, {
    actorUserId: meta.actorUserId,
    eventType: 'account_transfer_rejected',
    targetType: 'account_transfer',
    targetId: trf.id,
    severity: 'info',
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    metadata: { transferNumber: trf.transfer_number, reason },
  });
}

export async function cancelAccountTransfer(
  id: string,
  reason: string | null,
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const res = await client.query<{
      id: string;
      transfer_number: string;
      status: AccountTransferStatus;
      requested_by: string;
      approval_request_id: string;
    }>(
      `SELECT id, transfer_number, status, requested_by, approval_request_id
       FROM account_transfers
       WHERE id = $1
       FOR UPDATE`,
      [id],
    );
    const trf = res.rows[0];
    if (!trf) {
      throw new AppError(404, 'TRANSFER_NOT_FOUND', 'Account transfer not found.');
    }
    assertTransferStatusTransition(trf.status, 'cancelled');
    if (trf.requested_by !== actor.userId && actor.role !== 'admin') {
      throw new AppError(403, 'FORBIDDEN', 'Only the requester or an administrator can cancel a pending transfer.');
    }

    await client.query(
      `UPDATE account_transfers SET status = 'cancelled', updated_at = NOW() WHERE id = $1`,
      [id],
    );
    await client.query(
      `UPDATE finance_approval_requests
       SET status = 'cancelled', decision_reason = COALESCE($2, decision_reason), updated_at = NOW()
       WHERE id = $1 AND status = 'pending'`,
      [trf.approval_request_id, reason],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'account_transfer_cancelled',
      targetType: 'account_transfer',
      targetId: id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { transferNumber: trf.transfer_number, reason },
    });
  });
}

export async function requestTransferReversal(
  id: string,
  input: { reason: string; reversalDate?: string },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const res = await client.query<{
      id: string;
      transfer_number: string;
      status: AccountTransferStatus;
      amount: string;
      journal_entry_id: string | null;
      reversal_approval_request_id: string | null;
    }>(
      `SELECT id, transfer_number, status, amount::text, journal_entry_id, reversal_approval_request_id
       FROM account_transfers
       WHERE id = $1
       FOR UPDATE`,
      [id],
    );
    const trf = res.rows[0];
    if (!trf) {
      throw new AppError(404, 'TRANSFER_NOT_FOUND', 'Account transfer not found.');
    }
    if (trf.status !== 'executed' || !trf.journal_entry_id) {
      throw new AppError(
        409,
        'TRANSFER_NOT_REVERSIBLE',
        `Only executed transfers can be reversed (current status: ${trf.status}).`,
      );
    }

    if (trf.reversal_approval_request_id) {
      const existingReq = await client.query<{ status: string }>(
        `SELECT status FROM finance_approval_requests WHERE id = $1`,
        [trf.reversal_approval_request_id],
      );
      const exStatus = existingReq.rows[0]?.status;
      if (exStatus === 'pending' || exStatus === 'approved' || exStatus === 'executed') {
        throw new AppError(
          409,
          'DUPLICATE_REVERSAL_REQUEST',
          'A reversal request for this account transfer is already pending or completed.',
        );
      }
    }

    const reversalDate = input.reversalDate ?? new Date().toISOString().slice(0, 10);
    const approval = await createApprovalRequestTx(
      client,
      {
        requestType: 'transfer_reversal',
        targetType: 'account_transfer',
        targetId: trf.id,
        amount: trf.amount,
        reason: input.reason,
        payload: {
          transferId: trf.id,
          transferNumber: trf.transfer_number,
          originalJournalEntryId: trf.journal_entry_id,
          reversalDate,
        },
        supersedesRequestId: trf.reversal_approval_request_id,
      },
      meta,
    );

    await client.query(
      `UPDATE account_transfers
       SET reversal_approval_request_id = $2,
           updated_at = NOW()
       WHERE id = $1`,
      [trf.id, approval.id],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'account_transfer_reversal_requested',
      targetType: 'account_transfer',
      targetId: trf.id,
      severity: 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        transferNumber: trf.transfer_number,
        approvalRequestId: approval.id,
        approvalRequestNumber: approval.requestNumber,
        reversalDate,
        reason: input.reason,
      },
    });

    return {
      transferId: trf.id,
      approvalRequestId: approval.id,
      approvalRequestNumber: approval.requestNumber,
      status: 'pending' as const,
    };
  });
}

export async function executeTransferReversalApprovalTx(
  client: PoolClient,
  reqRow: { id: string; target_id: string | null; reason: string; payload_json: Record<string, unknown> },
  actor: ActorAuthContext,
  meta: FinanceMeta,
): Promise<Record<string, unknown>> {
  const transferId = reqRow.target_id ?? String(reqRow.payload_json.transferId ?? '');
  const trfRes = await client.query<{
    id: string;
    transfer_number: string;
    source_account_id: string;
    destination_account_id: string;
    amount: string;
    reference_number: string | null;
    status: AccountTransferStatus;
    journal_entry_id: string | null;
  }>(
    `SELECT id, transfer_number, source_account_id, destination_account_id,
            amount::text, reference_number, status, journal_entry_id
     FROM account_transfers
     WHERE id = $1
     FOR UPDATE`,
    [transferId],
  );
  const trf = trfRes.rows[0];
  if (!trf || !trf.journal_entry_id) {
    throw new AppError(404, 'TRANSFER_NOT_FOUND', 'Original executed transfer not found.');
  }
  assertTransferStatusTransition(trf.status, 'reversed');

  const accounts = await lockFinancialAccountsOrderedTx(
    client,
    trf.source_account_id,
    trf.destination_account_id,
  );
  const source = accounts.get(trf.source_account_id);
  const dest = accounts.get(trf.destination_account_id);
  if (!source || !dest) {
    throw new AppError(404, 'FINANCIAL_ACCOUNT_NOT_FOUND', 'One or both transfer accounts no longer exist.');
  }

  // Reversing moves funds back from destination -> source, so check destination outflow policy.
  const destBalance = await getDerivedAccountBalanceTx(client, dest.id);
  const destCheck = assertAccountCanOutflow({
    accountCode: dest.code,
    accountStatus: dest.status,
    currentBalance: destBalance,
    outflowAmount: trf.amount,
    allowNegativeBalance: dest.allow_negative_balance,
    actionLabel: `reversal of transfer ${trf.transfer_number}`,
  });

  const origLinesRes = await client.query<{
    ledger_account_id: string;
    debit_amount: string;
    credit_amount: string;
    student_id: string | null;
    financial_account_id: string | null;
    fee_category_id: string | null;
    expense_category_id: string | null;
    memo: string | null;
  }>(
    `SELECT ledger_account_id, debit_amount::text, credit_amount::text,
            student_id, financial_account_id, fee_category_id, expense_category_id, memo
     FROM journal_entry_lines
     WHERE journal_entry_id = $1
     ORDER BY line_number ASC`,
    [trf.journal_entry_id],
  );

  const reversalDate =
    typeof reqRow.payload_json.reversalDate === 'string'
      ? reqRow.payload_json.reversalDate
      : new Date().toISOString().slice(0, 10);

  const revJe = await postJournalEntryTx(
    client,
    {
      entryDate: reversalDate,
      sourceType: 'manual_reversal',
      sourceId: trf.id,
      description: `Approved transfer reversal ${trf.transfer_number}: ${reqRow.reason}`.slice(0, 400),
      reversalOfEntryId: trf.journal_entry_id,
      approvalRequestId: reqRow.id,
      approvedBy: actor.userId,
      allowControlAccounts: true,
      allowSoftClosedOverride: canOverrideSoftClosed(actor),
      idempotencyKey: `transfer_rev:${trf.id}`,
      lines: buildReversalLines(
        origLinesRes.rows.map((l) => ({
          ledgerAccountId: l.ledger_account_id,
          debitAmount: l.debit_amount,
          creditAmount: l.credit_amount,
          studentId: l.student_id,
          financialAccountId: l.financial_account_id,
          feeCategoryId: l.fee_category_id,
          expenseCategoryId: l.expense_category_id,
          memo: l.memo,
        })),
        reqRow.reason,
      ),
    },
    meta,
  );

  const amountFormatted = fromMinorUnits(toMinorUnits(trf.amount));
  await client.query(
    `INSERT INTO financial_account_transactions (
       financial_account_id, journal_entry_id, transaction_date,
       direction, amount, source_type, source_id, external_reference, description, recorded_by
     ) VALUES ($1, $2, $3::date, 'inflow', $4::numeric, 'transfer_reversal', $5, $6, $7, $8)`,
    [
      source.id,
      revJe.id,
      reversalDate,
      signedAccountTransactionAmount('inflow', amountFormatted),
      trf.id,
      trf.reference_number,
      `Reversal of transfer ${trf.transfer_number} from ${dest.code}`.slice(0, 300),
      actor.userId,
    ],
  );
  await client.query(
    `INSERT INTO financial_account_transactions (
       financial_account_id, journal_entry_id, transaction_date,
       direction, amount, source_type, source_id, external_reference, description, recorded_by
     ) VALUES ($1, $2, $3::date, 'outflow', $4::numeric, 'transfer_reversal', $5, $6, $7, $8)`,
    [
      dest.id,
      revJe.id,
      reversalDate,
      signedAccountTransactionAmount('outflow', amountFormatted),
      trf.id,
      trf.reference_number,
      `Reversal of transfer ${trf.transfer_number} to ${source.code}`.slice(0, 300),
      actor.userId,
    ],
  );

  await client.query(
    `UPDATE account_transfers
     SET status = 'reversed',
         reversal_journal_entry_id = $2,
         reversal_reason = $3,
         reversed_by = $4,
         reversed_at = NOW(),
         updated_at = NOW()
     WHERE id = $1`,
    [trf.id, revJe.id, reqRow.reason, actor.userId],
  );

  await writeAuditLog(client, {
    actorUserId: actor.userId,
    eventType: 'account_transfer_reversed',
    targetType: 'account_transfer',
    targetId: trf.id,
    severity: 'warning',
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    metadata: {
      transferNumber: trf.transfer_number,
      reversalJournalEntryId: revJe.id,
      reversalJournalEntryNumber: revJe.entryNumber,
      amount: amountFormatted,
      destWentNegative: destCheck.wentNegative,
      reason: reqRow.reason,
    },
  });

  return {
    transferId: trf.id,
    transferNumber: trf.transfer_number,
    reversalJournalEntryId: revJe.id,
    reversalJournalEntryNumber: revJe.entryNumber,
    amount: amountFormatted,
  };
}
