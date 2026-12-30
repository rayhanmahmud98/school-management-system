import crypto from 'node:crypto';
import type { PoolClient } from 'pg';
import type {
  AccountType,
  ApprovalRequestType,
  ApprovalStatus,
  FinancialAccountStatus,
  FinancialAccountType,
  FiscalPeriodStatus,
  JournalSourceType,
} from '../../shared/schemas/finance.ts';
import { query, withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import {
  DEFAULT_FISCAL_TIMEZONE,
  PARENT_CONTROL_ACCOUNT_BY_TYPE,
  assertFiscalPeriodPostable,
  buildReversalLines,
  buildSequenceKey,
  computeCanonicalPayloadHash,
  evaluateApprovalDecision,
  generateFiscalYearPeriods,
  maskAccountNumber,
  normalizeNormalBalance,
  signedAccountTransactionAmount,
  validateJournalLines,
  type JournalLineCandidate,
  type LedgerAccountPolicy,
} from '../lib/financeAccounting.ts';
import { fromMinorUnits, toMinorUnits } from '../lib/money.ts';
import {
  computeNaturalBalanceMinor,
  computeTrialBalanceReport,
  type NaturalBalanceSide,
} from '../lib/financeReports.ts';
import type { FinanceMeta } from './financeRepository.ts';
import { writeAuditLog } from './userRepository.ts';

function dateStr(v: Date | string | null | undefined): string {
  if (!v) return '';
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

export async function nextAccountingSequence(
  client: PoolClient,
  prefix: 'JV' | 'APR' | 'TRF' | 'EXP' | 'REC',
  isoDate: string,
): Promise<string> {
  const { key, year } = buildSequenceKey(prefix, isoDate);
  await client.query(
    `INSERT INTO finance_sequences (seq_key, last_value) VALUES ($1, 0) ON CONFLICT (seq_key) DO NOTHING`,
    [key],
  );
  const res = await client.query<{ last_value: string }>(
    `UPDATE finance_sequences SET last_value = last_value + 1 WHERE seq_key = $1 RETURNING last_value`,
    [key],
  );
  const seq = Number(res.rows[0]!.last_value);
  return `${prefix}-${year}-${String(seq).padStart(6, '0')}`;
}

function defaultRequiredPermissionForApproval(requestType: ApprovalRequestType): string {
  switch (requestType) {
    case 'fiscal_period_reopen':
      return 'finance.periods.manage';
    case 'account_transfer':
      return 'finance.transfers.approve';
    case 'transfer_reversal':
      return 'finance.transfers.reverse';
    case 'expense_payment':
      return 'finance.expenses.approve';
    case 'expense_reversal':
      return 'finance.expenses.reverse';
    case 'reconciliation_adjustment':
    case 'reconciliation_completion':
      return 'finance.reconciliation.approve';
    case 'reconciliation_reopen':
      return 'finance.reconciliation.reopen';
    case 'legacy_cutover':
    case 'cutover_opening_balance':
      return 'finance.cutover.approve';
    default:
      return 'finance.approvals.decide';
  }
}

export interface ActorAuthContext {
  userId: string;
  role: string;
  permissions: ReadonlyArray<string>;
}

// =============================================================================
// 1. CHART OF ACCOUNTS
// =============================================================================

export async function listLedgerAccounts(filters: { type?: AccountType; active?: boolean } = {}) {
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filters.type) {
    params.push(filters.type);
    clauses.push(`la.account_type = $${params.length}`);
  }
  if (filters.active !== undefined) {
    params.push(filters.active);
    clauses.push(`la.is_active = $${params.length}`);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const res = await query<{
    id: string;
    code: string;
    name: string;
    account_type: AccountType;
    normal_balance: string;
    parent_id: string | null;
    parent_code: string | null;
    parent_name: string | null;
    is_system: boolean;
    is_control_account: boolean;
    is_active: boolean;
    description: string | null;
    created_at: Date;
  }>(
    `SELECT la.id, la.code, la.name, la.account_type, la.normal_balance,
            la.parent_id, p.code AS parent_code, p.name AS parent_name,
            la.is_system, la.is_control_account, la.is_active, la.description, la.created_at
     FROM ledger_accounts la
     LEFT JOIN ledger_accounts p ON p.id = la.parent_id
     ${whereSql}
     ORDER BY la.code ASC`,
    params,
  );

  return res.rows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    accountType: r.account_type,
    normalBalance: r.normal_balance,
    parentId: r.parent_id,
    parentCode: r.parent_code,
    parentName: r.parent_name,
    isSystem: r.is_system,
    isControlAccount: r.is_control_account,
    isActive: r.is_active,
    description: r.description,
    createdAt: r.created_at.toISOString(),
  }));
}

export async function createLedgerAccount(
  input: {
    code: string;
    name: string;
    accountType: AccountType;
    parentId?: string | null;
    description: string | null;
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const parentId = input.parentId ?? null;
    if (parentId) {
      const parentRes = await client.query<{ id: string; account_type: AccountType; is_active: boolean }>(
        `SELECT id, account_type, is_active FROM ledger_accounts WHERE id = $1`,
        [parentId],
      );
      const parent = parentRes.rows[0];
      if (!parent) {
        throw new AppError(400, 'PARENT_ACCOUNT_NOT_FOUND', 'Parent ledger account does not exist.');
      }
      if (parent.account_type !== input.accountType) {
        throw new AppError(
          400,
          'PARENT_TYPE_MISMATCH',
          'Child ledger account must have the same account type as its parent.',
        );
      }
    }

    const normalBalance = normalizeNormalBalance(input.accountType);
    const ins = await client.query<{ id: string }>(
      `INSERT INTO ledger_accounts (
         code, name, account_type, normal_balance, parent_id, is_system, is_control_account, description, created_by
       ) VALUES ($1, $2, $3, $4, $5, FALSE, FALSE, $6, $7)
       RETURNING id`,
      [input.code.trim(), input.name, input.accountType, normalBalance, parentId, input.description, meta.actorUserId],
    );
    const id = ins.rows[0]!.id;

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'ledger_account_created',
      targetType: 'ledger_account',
      targetId: id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { code: input.code, name: input.name, accountType: input.accountType, parentId },
    });

    return id;
  });
}

export async function updateLedgerAccount(
  id: string,
  input: { name?: string; description?: string | null; isActive?: boolean },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const existingRes = await client.query<{ id: string; code: string; is_system: boolean }>(
      `SELECT id, code, is_system FROM ledger_accounts WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new AppError(404, 'LEDGER_ACCOUNT_NOT_FOUND', 'Ledger account not found.');
    }
    if (existing.is_system && input.isActive === false) {
      throw new AppError(409, 'SYSTEM_ACCOUNT_PROTECTED', 'System ledger accounts cannot be deactivated.');
    }

    const sets: string[] = [];
    const params: unknown[] = [id];
    const add = (col: string, val: unknown) => {
      params.push(val);
      sets.push(`${col} = $${params.length}`);
    };
    if (input.name !== undefined) add('name', input.name);
    if (input.description !== undefined) add('description', input.description);
    if (input.isActive !== undefined) add('is_active', input.isActive);
    sets.push('updated_at = NOW()');

    await client.query(`UPDATE ledger_accounts SET ${sets.join(', ')} WHERE id = $1`, params);

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'ledger_account_updated',
      targetType: 'ledger_account',
      targetId: id,
      severity: input.isActive === false ? 'warning' : 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { code: existing.code, changes: input },
    });
  });
}

// =============================================================================
// 2. FISCAL PERIODS (1 July - 30 June, Asia/Dhaka default)
// =============================================================================

export async function listFiscalPeriods() {
  const res = await query<{
    id: string;
    code: string;
    name: string;
    fiscal_year_label: string;
    fiscal_year_start_year: number;
    period_number: number;
    start_date: Date | string;
    end_date: Date | string;
    timezone: string;
    status: FiscalPeriodStatus;
    closed_at: Date | null;
    closed_by_name: string | null;
    reopened_at: Date | null;
    reopened_by_name: string | null;
    reopen_reason: string | null;
    notes: string | null;
  }>(
    `SELECT fp.id, fp.code, fp.name, fp.fiscal_year_label, fp.fiscal_year_start_year,
            fp.period_number, fp.start_date, fp.end_date, fp.timezone, fp.status,
            fp.closed_at, uc.full_name AS closed_by_name,
            fp.reopened_at, ur.full_name AS reopened_by_name,
            fp.reopen_reason, fp.notes
     FROM fiscal_periods fp
     LEFT JOIN users uc ON uc.id = fp.closed_by
     LEFT JOIN users ur ON ur.id = fp.reopened_by
     ORDER BY fp.start_date DESC`,
  );

  return res.rows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    fiscalYearLabel: r.fiscal_year_label,
    fiscalYearStartYear: r.fiscal_year_start_year,
    periodNumber: r.period_number,
    startDate: dateStr(r.start_date),
    endDate: dateStr(r.end_date),
    timezone: r.timezone,
    status: r.status,
    closedAt: r.closed_at ? r.closed_at.toISOString() : null,
    closedByName: r.closed_by_name,
    reopenedAt: r.reopened_at ? r.reopened_at.toISOString() : null,
    reopenedByName: r.reopened_by_name,
    reopenReason: r.reopen_reason,
    notes: r.notes,
  }));
}

export async function generateFiscalYear(
  input: { startYear: number; timezone?: string },
  meta: FinanceMeta,
) {
  const generated = generateFiscalYearPeriods(input.startYear, input.timezone ?? DEFAULT_FISCAL_TIMEZONE);
  return withTransaction(async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('school_monitor_fiscal_periods'))`);

    const createdCodes: string[] = [];
    const skippedCodes: string[] = [];

    for (const p of generated) {
      const existing = await client.query<{ id: string }>(
        `SELECT id FROM fiscal_periods WHERE LOWER(code) = LOWER($1)`,
        [p.code],
      );
      if (existing.rows.length > 0) {
        skippedCodes.push(p.code);
        continue;
      }

      await client.query(
        `INSERT INTO fiscal_periods (
           code, name, fiscal_year_label, fiscal_year_start_year, period_number,
           start_date, end_date, timezone, status, created_by
         ) VALUES ($1, $2, $3, $4, $5, $6::date, $7::date, $8, 'open', $9)`,
        [
          p.code,
          p.name,
          p.fiscalYearLabel,
          p.fiscalYearStartYear,
          p.periodNumber,
          p.startDate,
          p.endDate,
          p.timezone,
          meta.actorUserId,
        ],
      );
      createdCodes.push(p.code);
    }

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'fiscal_year_generated',
      targetType: 'fiscal_period',
      targetId: null,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        startYear: input.startYear,
        timezone: input.timezone ?? DEFAULT_FISCAL_TIMEZONE,
        createdCount: createdCodes.length,
        skippedCount: skippedCodes.length,
      },
    });

    return { createdCodes, skippedCodes, fiscalYearLabel: generated[0]!.fiscalYearLabel };
  });
}

export async function createFiscalPeriod(
  input: {
    code: string;
    name: string;
    fiscalYearLabel: string;
    fiscalYearStartYear: number;
    periodNumber: number;
    startDate: string;
    endDate: string;
    timezone: string;
    notes: string | null;
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('school_monitor_fiscal_periods'))`);
    const ins = await client.query<{ id: string }>(
      `INSERT INTO fiscal_periods (
         code, name, fiscal_year_label, fiscal_year_start_year, period_number,
         start_date, end_date, timezone, status, notes, created_by
       ) VALUES ($1, $2, $3, $4, $5, $6::date, $7::date, $8, 'open', $9, $10)
       RETURNING id`,
      [
        input.code,
        input.name,
        input.fiscalYearLabel,
        input.fiscalYearStartYear,
        input.periodNumber,
        input.startDate,
        input.endDate,
        input.timezone || DEFAULT_FISCAL_TIMEZONE,
        input.notes,
        meta.actorUserId,
      ],
    );
    const id = ins.rows[0]!.id;
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'fiscal_period_created',
      targetType: 'fiscal_period',
      targetId: id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { code: input.code, startDate: input.startDate, endDate: input.endDate },
    });
    return id;
  });
}

export async function updateFiscalPeriodStatus(
  id: string,
  input: { status: FiscalPeriodStatus; reason: string | null },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const res = await client.query<{ id: string; code: string; status: FiscalPeriodStatus }>(
      `SELECT id, code, status FROM fiscal_periods WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const period = res.rows[0];
    if (!period) {
      throw new AppError(404, 'FISCAL_PERIOD_NOT_FOUND', 'Fiscal period not found.');
    }
    if (period.status === input.status) {
      return { id: period.id, status: period.status, approvalRequestId: null };
    }

    // Reopening a closed fiscal period requires independent maker/checker approval.
    if (period.status === 'closed' && input.status !== 'closed') {
      const reason = input.reason?.trim() ?? '';
      if (reason.length < 3) {
        throw new AppError(
          400,
          'REOPEN_REASON_REQUIRED',
          'Provide a reason (at least 3 characters) to request reopening a closed fiscal period.',
        );
      }
      const approval = await createApprovalRequestTx(
        client,
        {
          requestType: 'fiscal_period_reopen',
          targetType: 'fiscal_period',
          targetId: period.id,
          amount: null,
          reason,
          payload: {
            periodId: period.id,
            periodCode: period.code,
            targetStatus: input.status,
          },
          supersedesRequestId: null,
        },
        meta,
      );
      return {
        id: period.id,
        status: period.status,
        approvalRequired: true,
        approvalRequestId: approval.id,
        approvalRequestNumber: approval.requestNumber,
      };
    }

    if (input.status === 'closed') {
      await client.query(
        `UPDATE fiscal_periods SET status = 'closed', closed_at = NOW(), closed_by = $2, updated_at = NOW() WHERE id = $1`,
        [id, meta.actorUserId],
      );
    } else {
      await client.query(
        `UPDATE fiscal_periods SET status = $2, updated_at = NOW() WHERE id = $1`,
        [id, input.status],
      );
    }

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: `fiscal_period_${input.status}`,
      targetType: 'fiscal_period',
      targetId: id,
      severity: input.status === 'closed' ? 'warning' : 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { code: period.code, fromStatus: period.status, toStatus: input.status, reason: input.reason },
    });

    return { id: period.id, status: input.status, approvalRequired: false, approvalRequestId: null };
  });
}

// =============================================================================
// 3. DOUBLE-ENTRY GENERAL LEDGER ENGINE
// =============================================================================

export async function resolveFiscalPeriodForDate(
  client: PoolClient,
  entryDate: string,
  allowSoftClosedOverride: boolean,
): Promise<{ id: string; code: string; status: FiscalPeriodStatus }> {
  const res = await client.query<{ id: string; code: string; status: FiscalPeriodStatus }>(
    `SELECT id, code, status
     FROM fiscal_periods
     WHERE $1::date BETWEEN start_date AND end_date
     ORDER BY start_date DESC
     LIMIT 1`,
    [entryDate],
  );
  const period = res.rows[0];
  if (!period) {
    throw new AppError(
      400,
      'NO_FISCAL_PERIOD',
      `No fiscal period exists covering date ${entryDate}. Generate the fiscal year first.`,
    );
  }
  assertFiscalPeriodPostable(period.status, allowSoftClosedOverride, period.code);
  return period;
}

export async function postJournalEntryTx(
  client: PoolClient,
  input: {
    entryDate: string;
    sourceType: JournalSourceType;
    sourceId: string;
    description: string;
    lines: ReadonlyArray<JournalLineCandidate>;
    idempotencyKey?: string | null;
    reversalOfEntryId?: string | null;
    approvalRequestId?: string | null;
    approvedBy?: string | null;
    allowControlAccounts?: boolean;
    allowSoftClosedOverride?: boolean;
  },
  meta: FinanceMeta,
): Promise<{ id: string; entryNumber: string; alreadyExisted: boolean }> {
  if (input.idempotencyKey) {
    const existingRes = await client.query<{ id: string; entry_number: string }>(
      `SELECT id, entry_number FROM journal_entries WHERE idempotency_key = $1`,
      [input.idempotencyKey],
    );
    if (existingRes.rows[0]) {
      return {
        id: existingRes.rows[0].id,
        entryNumber: existingRes.rows[0].entry_number,
        alreadyExisted: true,
      };
    }
  }

  const period = await resolveFiscalPeriodForDate(
    client,
    input.entryDate,
    Boolean(input.allowSoftClosedOverride),
  );

  // Lock referenced ledger accounts deterministically by ID order.
  const uniqueAccountIds = Array.from(new Set(input.lines.map((l) => l.ledgerAccountId))).sort();
  const accountsRes = await client.query<{
    id: string;
    code: string;
    is_active: boolean;
    is_control_account: boolean;
  }>(
    `SELECT id, code, is_active, is_control_account
     FROM ledger_accounts
     WHERE id = ANY($1::uuid[])
     ORDER BY id ASC`,
    [uniqueAccountIds],
  );

  const accountMap = new Map<string, LedgerAccountPolicy>(
    accountsRes.rows.map((a) => [
      a.id,
      {
        id: a.id,
        code: a.code,
        isActive: a.is_active,
        isControlAccount: a.is_control_account,
      },
    ]),
  );

  const validated = validateJournalLines(input.lines, accountMap, {
    allowControlAccounts: Boolean(input.allowControlAccounts),
  });

  if (period.status === 'soft_closed' && input.allowSoftClosedOverride) {
    await client.query(`SET LOCAL school_monitor.allow_soft_closed_posting = 'true'`);
  }
  if (input.allowControlAccounts) {
    await client.query(`SET LOCAL school_monitor.allow_control_account_posting = 'true'`);
  }

  const entryNumber = await nextAccountingSequence(client, 'JV', input.entryDate);
  const headerIns = await client.query<{ id: string }>(
    `INSERT INTO journal_entries (
       entry_number, entry_date, fiscal_period_id, source_type, source_id,
       description, status, reversal_of_entry_id, approval_request_id,
       idempotency_key, created_by, approved_by
     ) VALUES ($1, $2::date, $3, $4, $5, $6, 'posted', $7, $8, $9, $10, $11)
     RETURNING id`,
    [
      entryNumber,
      input.entryDate,
      period.id,
      input.sourceType,
      input.sourceId,
      input.description,
      input.reversalOfEntryId ?? null,
      input.approvalRequestId ?? null,
      input.idempotencyKey ?? null,
      meta.actorUserId,
      input.approvedBy ?? null,
    ],
  );
  const entryId = headerIns.rows[0]!.id;

  for (const line of validated.normalizedLines) {
    await client.query(
      `INSERT INTO journal_entry_lines (
         journal_entry_id, line_number, ledger_account_id,
         debit_amount, credit_amount, student_id, financial_account_id,
         fee_category_id, expense_category_id, memo
       ) VALUES ($1, $2, $3, $4::numeric, $5::numeric, $6, $7, $8, $9, $10)`,
      [
        entryId,
        line.lineNumber,
        line.ledgerAccountId,
        line.debitAmount,
        line.creditAmount,
        line.studentId,
        line.financialAccountId,
        line.feeCategoryId,
        line.expenseCategoryId,
        line.memo,
      ],
    );
  }

  await writeAuditLog(client, {
    actorUserId: meta.actorUserId,
    eventType: 'journal_entry_posted',
    targetType: 'journal_entry',
    targetId: entryId,
    severity: input.reversalOfEntryId ? 'warning' : 'info',
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    metadata: {
      entryNumber,
      entryDate: input.entryDate,
      fiscalPeriodCode: period.code,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      totalDebit: validated.totalDebit,
      lineCount: validated.normalizedLines.length,
      reversalOfEntryId: input.reversalOfEntryId ?? null,
    },
  });

  return { id: entryId, entryNumber, alreadyExisted: false };
}

export async function createManualJournalEntry(
  input: {
    entryDate: string;
    description: string;
    idempotencyKey: string | null;
    lines: ReadonlyArray<JournalLineCandidate>;
  },
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
  const allowSoftClosedOverride =
    actor.role === 'admin' || actor.permissions.includes('finance.periods.override');
  return withTransaction(async (client) => {
    return postJournalEntryTx(
      client,
      {
        entryDate: input.entryDate,
        sourceType: 'manual_adjustment',
        sourceId: crypto.randomUUID(),
        description: input.description,
        lines: input.lines,
        idempotencyKey: input.idempotencyKey,
        // Direct manual postings are strictly forbidden on control accounts.
        allowControlAccounts: false,
        allowSoftClosedOverride,
      },
      meta,
    );
  });
}

export async function listJournalEntries(filters: {
  from?: string;
  to?: string;
  sourceType?: JournalSourceType;
  accountId?: string;
  periodId?: string;
  page: number;
  pageSize: number;
}) {
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filters.from) {
    params.push(filters.from);
    clauses.push(`je.entry_date >= $${params.length}::date`);
  }
  if (filters.to) {
    params.push(filters.to);
    clauses.push(`je.entry_date <= $${params.length}::date`);
  }
  if (filters.sourceType) {
    params.push(filters.sourceType);
    clauses.push(`je.source_type = $${params.length}`);
  }
  if (filters.periodId) {
    params.push(filters.periodId);
    clauses.push(`je.fiscal_period_id = $${params.length}`);
  }
  if (filters.accountId) {
    params.push(filters.accountId);
    clauses.push(
      `EXISTS (SELECT 1 FROM journal_entry_lines jl WHERE jl.journal_entry_id = je.id AND jl.ledger_account_id = $${params.length})`,
    );
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const countRes = await query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM journal_entries je ${whereSql}`,
    params,
  );
  const total = countRes.rows[0]?.total ?? 0;

  const limitParam = params.length + 1;
  const offsetParam = params.length + 2;
  const rowsRes = await query<{
    id: string;
    entry_number: string;
    entry_date: Date | string;
    fiscal_period_code: string;
    source_type: string;
    source_id: string;
    description: string;
    status: string;
    reversal_of_entry_id: string | null;
    reversed_by_entry_id: string | null;
    total_debit: string;
    total_credit: string;
    line_count: number;
    created_by_name: string | null;
    created_at: Date;
  }>(
    `SELECT je.id, je.entry_number, je.entry_date, fp.code AS fiscal_period_code,
            je.source_type, je.source_id, je.description, je.status,
            je.reversal_of_entry_id,
            rev.id AS reversed_by_entry_id,
            COALESCE(SUM(jl.debit_amount), 0)::text AS total_debit,
            COALESCE(SUM(jl.credit_amount), 0)::text AS total_credit,
            COUNT(jl.id)::int AS line_count,
            u.full_name AS created_by_name,
            je.created_at
     FROM journal_entries je
     INNER JOIN fiscal_periods fp ON fp.id = je.fiscal_period_id
     LEFT JOIN journal_entries rev ON rev.reversal_of_entry_id = je.id
     LEFT JOIN journal_entry_lines jl ON jl.journal_entry_id = je.id
     LEFT JOIN users u ON u.id = je.created_by
     ${whereSql}
     GROUP BY je.id, fp.code, rev.id, u.full_name
     ORDER BY je.entry_date DESC, je.created_at DESC
     LIMIT $${limitParam} OFFSET $${offsetParam}`,
    [...params, filters.pageSize, (filters.page - 1) * filters.pageSize],
  );

  return {
    total,
    page: filters.page,
    pageSize: filters.pageSize,
    items: rowsRes.rows.map((r) => ({
      id: r.id,
      entryNumber: r.entry_number,
      entryDate: dateStr(r.entry_date),
      fiscalPeriodCode: r.fiscal_period_code,
      sourceType: r.source_type,
      sourceId: r.source_id,
      description: r.description,
      status: r.status,
      reversalOfEntryId: r.reversal_of_entry_id,
      reversedByEntryId: r.reversed_by_entry_id,
      totalDebit: r.total_debit,
      totalCredit: r.total_credit,
      lineCount: r.line_count,
      createdByName: r.created_by_name,
      createdAt: r.created_at.toISOString(),
    })),
  };
}

export async function getJournalEntryDetail(id: string) {
  const headerRes = await query<{
    id: string;
    entry_number: string;
    entry_date: Date | string;
    fiscal_period_code: string;
    source_type: string;
    source_id: string;
    description: string;
    status: string;
    reversal_of_entry_id: string | null;
    reversed_by_entry_id: string | null;
    approval_request_id: string | null;
    created_by_name: string | null;
    approved_by_name: string | null;
    created_at: Date;
  }>(
    `SELECT je.id, je.entry_number, je.entry_date, fp.code AS fiscal_period_code,
            je.source_type, je.source_id, je.description, je.status,
            je.reversal_of_entry_id, rev.id AS reversed_by_entry_id,
            je.approval_request_id,
            uc.full_name AS created_by_name,
            ua.full_name AS approved_by_name,
            je.created_at
     FROM journal_entries je
     INNER JOIN fiscal_periods fp ON fp.id = je.fiscal_period_id
     LEFT JOIN journal_entries rev ON rev.reversal_of_entry_id = je.id
     LEFT JOIN users uc ON uc.id = je.created_by
     LEFT JOIN users ua ON ua.id = je.approved_by
     WHERE je.id = $1`,
    [id],
  );
  const header = headerRes.rows[0];
  if (!header) {
    throw new AppError(404, 'JOURNAL_NOT_FOUND', 'Journal entry not found.');
  }

  const linesRes = await query<{
    id: string;
    line_number: number;
    ledger_account_id: string;
    account_code: string;
    account_name: string;
    debit_amount: string;
    credit_amount: string;
    student_id: string | null;
    financial_account_id: string | null;
    fee_category_id: string | null;
    expense_category_id: string | null;
    memo: string | null;
  }>(
    `SELECT jl.id, jl.line_number, jl.ledger_account_id,
            la.code AS account_code, la.name AS account_name,
            jl.debit_amount::text, jl.credit_amount::text,
            jl.student_id, jl.financial_account_id, jl.fee_category_id,
            jl.expense_category_id, jl.memo
     FROM journal_entry_lines jl
     INNER JOIN ledger_accounts la ON la.id = jl.ledger_account_id
     WHERE jl.journal_entry_id = $1
     ORDER BY jl.line_number ASC`,
    [id],
  );

  return {
    id: header.id,
    entryNumber: header.entry_number,
    entryDate: dateStr(header.entry_date),
    fiscalPeriodCode: header.fiscal_period_code,
    sourceType: header.source_type,
    sourceId: header.source_id,
    description: header.description,
    status: header.status,
    reversalOfEntryId: header.reversal_of_entry_id,
    reversedByEntryId: header.reversed_by_entry_id,
    approvalRequestId: header.approval_request_id,
    createdByName: header.created_by_name,
    approvedByName: header.approved_by_name,
    createdAt: header.created_at.toISOString(),
    lines: linesRes.rows.map((l) => ({
      id: l.id,
      lineNumber: l.line_number,
      ledgerAccountId: l.ledger_account_id,
      accountCode: l.account_code,
      accountName: l.account_name,
      debitAmount: l.debit_amount,
      creditAmount: l.credit_amount,
      studentId: l.student_id,
      financialAccountId: l.financial_account_id,
      feeCategoryId: l.fee_category_id,
      expenseCategoryId: l.expense_category_id,
      memo: l.memo,
    })),
  };
}

export async function requestJournalReversal(
  journalEntryId: string,
  input: { reason: string; reversalDate?: string },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const entryRes = await client.query<{
      id: string;
      entry_number: string;
      entry_date: Date | string;
      source_type: string;
      reversal_of_entry_id: string | null;
      total_debit: string;
    }>(
      `SELECT je.id, je.entry_number, je.entry_date, je.source_type, je.reversal_of_entry_id,
              COALESCE(SUM(jl.debit_amount), 0)::text AS total_debit
       FROM journal_entries je
       LEFT JOIN journal_entry_lines jl ON jl.journal_entry_id = je.id
       WHERE je.id = $1
       GROUP BY je.id`,
      [journalEntryId],
    );
    const entry = entryRes.rows[0];
    if (!entry) {
      throw new AppError(404, 'JOURNAL_NOT_FOUND', 'Journal entry not found.');
    }
    if (entry.reversal_of_entry_id) {
      throw new AppError(409, 'CANNOT_REVERSE_REVERSAL', 'A reversing journal entry cannot itself be reversed.');
    }
    if (entry.source_type === 'opening_balance') {
      throw new AppError(
        409,
        'OPENING_BALANCE_REVERSAL_UNSUPPORTED',
        'Opening balance journals cannot be reversed through generic journal reversal. Use an approved reconciliation adjustment in Stage 6E.',
      );
    }
    if (
      entry.source_type === 'transfer' ||
      entry.source_type === 'expense' ||
      entry.source_type === 'reconciliation_adj'
    ) {
      const label =
        entry.source_type === 'transfer'
          ? 'Account transfer'
          : entry.source_type === 'expense'
            ? 'Expense voucher'
            : 'Reconciliation adjustment';
      throw new AppError(
        409,
        'GENERIC_REVERSAL_FORBIDDEN',
        `${label} journals must be reversed through their dedicated reversal workflow so financial account balances and source statuses stay synchronized.`,
      );
    }
    const existingRev = await client.query<{ id: string }>(
      `SELECT id FROM journal_entries WHERE reversal_of_entry_id = $1`,
      [journalEntryId],
    );
    if (existingRev.rows[0]) {
      throw new AppError(409, 'JOURNAL_ALREADY_REVERSED', 'This journal entry has already been reversed.');
    }

    const reversalDate = input.reversalDate ?? new Date().toISOString().slice(0, 10);
    return createApprovalRequestTx(
      client,
      {
        requestType: 'journal_reversal',
        targetType: 'journal_entry',
        targetId: entry.id,
        amount: entry.total_debit,
        reason: input.reason,
        payload: {
          journalEntryId: entry.id,
          entryNumber: entry.entry_number,
          reversalDate,
        },
        supersedesRequestId: null,
      },
      meta,
    );
  });
}

export async function getTrialBalance(filters: {
  from?: string;
  asOf?: string;
  periodId?: string;
}) {
  let effectiveFrom = filters.from ?? null;
  let effectiveTo = filters.asOf ?? null;
  let periodCode: string | null = null;
  let periodName: string | null = null;

  if (filters.periodId) {
    const pRes = await query<{
      code: string;
      name: string;
      start_date: Date | string;
      end_date: Date | string;
    }>(`SELECT code, name, start_date, end_date FROM fiscal_periods WHERE id = $1`, [
      filters.periodId,
    ]);
    const period = pRes.rows[0];
    if (!period) {
      throw new AppError(404, 'FISCAL_PERIOD_NOT_FOUND', 'Fiscal period not found.');
    }
    periodCode = period.code;
    periodName = period.name;
    effectiveFrom = effectiveFrom ?? dateStr(period.start_date);
    effectiveTo = effectiveTo ?? dateStr(period.end_date);
  }

  const params: unknown[] = [];
  let openFilterSql = 'FALSE';
  let periodFilterSql = 'TRUE';

  if (effectiveFrom && effectiveTo) {
    params.push(effectiveFrom, effectiveTo);
    openFilterSql = `je.entry_date < $1::date`;
    periodFilterSql = `je.entry_date >= $1::date AND je.entry_date <= $2::date`;
  } else if (effectiveFrom) {
    params.push(effectiveFrom);
    openFilterSql = `je.entry_date < $1::date`;
    periodFilterSql = `je.entry_date >= $1::date`;
  } else if (effectiveTo) {
    params.push(effectiveTo);
    openFilterSql = 'FALSE';
    periodFilterSql = `je.entry_date <= $1::date`;
  }

  const exactRes = await query<{
    id: string;
    code: string;
    name: string;
    account_type: AccountType;
    normal_balance: NaturalBalanceSide;
    opening_debit: string;
    opening_credit: string;
    period_debit: string;
    period_credit: string;
  }>(
    `SELECT la.id, la.code, la.name, la.account_type, la.normal_balance,
            COALESCE(SUM(jl.debit_amount) FILTER (WHERE je.status = 'posted' AND ${openFilterSql}), 0)::NUMERIC(14,2)::text AS opening_debit,
            COALESCE(SUM(jl.credit_amount) FILTER (WHERE je.status = 'posted' AND ${openFilterSql}), 0)::NUMERIC(14,2)::text AS opening_credit,
            COALESCE(SUM(jl.debit_amount) FILTER (WHERE je.status = 'posted' AND ${periodFilterSql}), 0)::NUMERIC(14,2)::text AS period_debit,
            COALESCE(SUM(jl.credit_amount) FILTER (WHERE je.status = 'posted' AND ${periodFilterSql}), 0)::NUMERIC(14,2)::text AS period_credit
     FROM ledger_accounts la
     LEFT JOIN journal_entry_lines jl ON jl.ledger_account_id = la.id
     LEFT JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
     GROUP BY la.id, la.code, la.name, la.account_type, la.normal_balance
     HAVING COALESCE(SUM(jl.debit_amount) FILTER (WHERE je.status = 'posted' AND (${openFilterSql} OR ${periodFilterSql})), 0) <> 0
         OR COALESCE(SUM(jl.credit_amount) FILTER (WHERE je.status = 'posted' AND (${openFilterSql} OR ${periodFilterSql})), 0) <> 0
     ORDER BY la.code ASC`,
    params,
  );

  const computed = computeTrialBalanceReport(
    exactRes.rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      accountType: r.account_type,
      normalBalance: r.normal_balance,
      openingDebit: r.opening_debit,
      openingCredit: r.opening_credit,
      periodDebit: r.period_debit,
      periodCredit: r.period_credit,
    })),
  );

  return {
    accountingBasis: 'posted_gl' as const,
    from: effectiveFrom,
    asOf: effectiveTo,
    periodId: filters.periodId ?? null,
    periodCode,
    periodName,
    ...computed,
  };
}

// =============================================================================
// 4. FINANCIAL ACCOUNTS (Authoritative balance = SUM(signed transactions))
// =============================================================================

export async function listFinancialAccounts() {
  const res = await query<{
    id: string;
    code: string;
    name: string;
    account_type: FinancialAccountType;
    ledger_account_id: string;
    ledger_account_code: string;
    provider_name: string | null;
    account_number_masked: string | null;
    branch_name: string | null;
    opening_balance: string;
    opening_balance_date: Date | string;
    current_balance: string;
    transaction_count: number;
    allow_negative_balance: boolean;
    status: FinancialAccountStatus;
    created_at: Date;
  }>(
    `SELECT fa.id, fa.code, fa.name, fa.account_type,
            fa.ledger_account_id, la.code AS ledger_account_code,
            fa.provider_name, fa.account_number_masked, fa.branch_name,
            fa.opening_balance::text, fa.opening_balance_date,
            COALESCE(SUM(t.amount), 0)::NUMERIC(14,2)::text AS current_balance,
            COUNT(t.id)::int AS transaction_count,
            fa.allow_negative_balance, fa.status, fa.created_at
     FROM financial_accounts fa
     INNER JOIN ledger_accounts la ON la.id = fa.ledger_account_id
     LEFT JOIN financial_account_transactions t ON t.financial_account_id = fa.id
     GROUP BY fa.id, la.code
     ORDER BY (fa.status = 'archived') ASC, fa.account_type ASC, fa.code ASC`,
  );

  return res.rows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    accountType: r.account_type,
    ledgerAccountId: r.ledger_account_id,
    ledgerAccountCode: r.ledger_account_code,
    providerName: r.provider_name,
    accountNumberMasked: r.account_number_masked,
    branchName: r.branch_name,
    // Historical metadata only; currentBalance is strictly SUM(signed financial_account_transactions.amount).
    openingBalanceMetadata: r.opening_balance,
    openingBalanceDate: dateStr(r.opening_balance_date),
    currentBalance: r.current_balance,
    transactionCount: r.transaction_count,
    allowNegativeBalance: r.allow_negative_balance,
    status: r.status,
    createdAt: r.created_at.toISOString(),
  }));
}

export async function createFinancialAccount(
  input: {
    code: string;
    name: string;
    accountType: FinancialAccountType;
    providerName: string | null;
    accountNumber: string | null;
    branchName: string | null;
    openingBalance: string;
    openingBalanceDate: string;
    allowNegativeBalance: boolean;
  },
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
  const openingMinor = toMinorUnits(input.openingBalance);
  const openingFormatted = fromMinorUnits(openingMinor);
  const maskedNumber = maskAccountNumber(input.accountNumber);

  return withTransaction(async (client) => {
    const parentCode = PARENT_CONTROL_ACCOUNT_BY_TYPE[input.accountType];
    const parentRes = await client.query<{ id: string }>(
      `SELECT id FROM ledger_accounts WHERE LOWER(code) = LOWER($1) LIMIT 1`,
      [parentCode],
    );
    const parentId = parentRes.rows[0]?.id;
    if (!parentId) {
      throw new AppError(
        503,
        'SCHEMA_NOT_READY',
        `Parent control account ${parentCode} is missing. Run database migrations.`,
      );
    }

    const equityRes = await client.query<{ id: string }>(
      `SELECT id FROM ledger_accounts WHERE LOWER(code) = '3000' LIMIT 1`,
    );
    const openingEquityId = equityRes.rows[0]?.id;
    if (!openingEquityId) {
      throw new AppError(
        503,
        'SCHEMA_NOT_READY',
        'Institutional Opening Equity account (3000) is missing. Run database migrations.',
      );
    }

    const ledgerCode = `${parentCode}.${input.code.trim().toUpperCase()}`;
    const ledgerIns = await client.query<{ id: string }>(
      `INSERT INTO ledger_accounts (
         code, name, account_type, normal_balance, parent_id, is_system, is_control_account, description, created_by
       ) VALUES ($1, $2, 'asset', 'debit', $3, FALSE, TRUE, $4, $5)
       RETURNING id`,
      [
        ledgerCode,
        `${input.name} (${input.accountType.toUpperCase()})`,
        parentId,
        `Dedicated GL control sub-account for financial account ${input.code}`,
        meta.actorUserId,
      ],
    );
    const ledgerAccountId = ledgerIns.rows[0]!.id;

    const accIns = await client.query<{ id: string }>(
      `INSERT INTO financial_accounts (
         code, name, account_type, ledger_account_id, provider_name,
         account_number_masked, branch_name, opening_balance, opening_balance_date,
         allow_negative_balance, status, created_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::numeric, $9::date, $10, 'active', $11)
       RETURNING id`,
      [
        input.code.trim(),
        input.name,
        input.accountType,
        ledgerAccountId,
        input.providerName,
        maskedNumber,
        input.branchName,
        openingFormatted,
        input.openingBalanceDate,
        input.allowNegativeBalance,
        meta.actorUserId,
      ],
    );
    const accountId = accIns.rows[0]!.id;

    let openingJournalId: string | null = null;
    let openingEntryNumber: string | null = null;

    if (openingMinor > 0n) {
      const allowSoftClosedOverride =
        actor.role === 'admin' || actor.permissions.includes('finance.periods.override');
      const je = await postJournalEntryTx(
        client,
        {
          entryDate: input.openingBalanceDate,
          sourceType: 'opening_balance',
          sourceId: accountId,
          description: `Opening balance for ${input.name} (${input.code})`,
          idempotencyKey: `opening_balance:${accountId}`,
          allowControlAccounts: true,
          allowSoftClosedOverride,
          lines: [
            {
              ledgerAccountId,
              debitAmount: openingFormatted,
              creditAmount: '0.00',
              financialAccountId: accountId,
              memo: `Opening balance DR ${input.code}`,
            },
            {
              ledgerAccountId: openingEquityId,
              debitAmount: '0.00',
              creditAmount: openingFormatted,
              memo: `Institutional opening equity for ${input.code}`,
            },
          ],
        },
        meta,
      );
      openingJournalId = je.id;
      openingEntryNumber = je.entryNumber;

      const signedAmount = signedAccountTransactionAmount('inflow', openingFormatted);
      await client.query(
        `INSERT INTO financial_account_transactions (
           financial_account_id, journal_entry_id, transaction_date,
           direction, amount, source_type, source_id, description, recorded_by
         ) VALUES ($1, $2, $3::date, 'inflow', $4::numeric, 'opening_balance', $5, $6, $7)`,
        [
          accountId,
          je.id,
          input.openingBalanceDate,
          signedAmount,
          accountId,
          `Opening balance (${input.code})`,
          meta.actorUserId,
        ],
      );
    }

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'financial_account_created',
      targetType: 'financial_account',
      targetId: accountId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        code: input.code,
        accountType: input.accountType,
        ledgerAccountCode: ledgerCode,
        openingBalance: openingFormatted,
        openingJournalId,
      },
    });

    return { id: accountId, ledgerAccountId, openingJournalId, openingEntryNumber };
  });
}

export async function updateFinancialAccount(
  id: string,
  input: {
    name?: string;
    providerName?: string | null;
    accountNumber?: string | null;
    branchName?: string | null;
    allowNegativeBalance?: boolean;
    status?: FinancialAccountStatus;
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const existingRes = await client.query<{ id: string; code: string; status: FinancialAccountStatus }>(
      `SELECT id, code, status FROM financial_accounts WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new AppError(404, 'FINANCIAL_ACCOUNT_NOT_FOUND', 'Financial account not found.');
    }

    const sets: string[] = [];
    const params: unknown[] = [id];
    const add = (col: string, val: unknown) => {
      params.push(val);
      sets.push(`${col} = $${params.length}`);
    };
    if (input.name !== undefined) add('name', input.name);
    if (input.providerName !== undefined) add('provider_name', input.providerName);
    if (input.accountNumber !== undefined) add('account_number_masked', maskAccountNumber(input.accountNumber));
    if (input.branchName !== undefined) add('branch_name', input.branchName);
    if (input.allowNegativeBalance !== undefined) add('allow_negative_balance', input.allowNegativeBalance);
    if (input.status !== undefined) add('status', input.status);
    sets.push('updated_at = NOW()');

    await client.query(`UPDATE financial_accounts SET ${sets.join(', ')} WHERE id = $1`, params);

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'financial_account_updated',
      targetType: 'financial_account',
      targetId: id,
      severity: input.status === 'archived' ? 'warning' : 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        code: existing.code,
        status: input.status ?? existing.status,
        maskedUpdated: input.accountNumber !== undefined,
      },
    });
  });
}

export async function getFinancialAccountStatement(
  accountId: string,
  filters: { from?: string; to?: string; page: number; pageSize: number },
) {
  const accRes = await query<{
    id: string;
    code: string;
    name: string;
    account_type: FinancialAccountType;
    account_number_masked: string | null;
    opening_balance: string;
    opening_balance_date: Date | string;
    current_balance: string;
    status: FinancialAccountStatus;
  }>(
    `SELECT fa.id, fa.code, fa.name, fa.account_type, fa.account_number_masked,
            fa.opening_balance::text, fa.opening_balance_date,
            COALESCE(SUM(t.amount), 0)::NUMERIC(14,2)::text AS current_balance,
            fa.status
     FROM financial_accounts fa
     LEFT JOIN financial_account_transactions t ON t.financial_account_id = fa.id
     WHERE fa.id = $1
     GROUP BY fa.id`,
    [accountId],
  );
  const acc = accRes.rows[0];
  if (!acc) {
    throw new AppError(404, 'FINANCIAL_ACCOUNT_NOT_FOUND', 'Financial account not found.');
  }

  const clauses: string[] = [`t.financial_account_id = $1`];
  const params: unknown[] = [accountId];
  if (filters.from) {
    params.push(filters.from);
    clauses.push(`t.transaction_date >= $${params.length}::date`);
  }
  if (filters.to) {
    params.push(filters.to);
    clauses.push(`t.transaction_date <= $${params.length}::date`);
  }

  const whereSql = `WHERE ${clauses.join(' AND ')}`;
  const [countRes, openingRes, closingRes] = await Promise.all([
    query<{ total: number }>(
      `SELECT COUNT(*)::int AS total FROM financial_account_transactions t ${whereSql}`,
      params,
    ),
    filters.from
      ? query<{ opening_balance: string }>(
          `SELECT COALESCE(SUM(t.amount), 0)::NUMERIC(14,2)::text AS opening_balance
           FROM financial_account_transactions t
           WHERE t.financial_account_id = $1 AND t.transaction_date < $2::date`,
          [accountId, filters.from],
        )
      : Promise.resolve({ rows: [{ opening_balance: '0.00' }] }),
    filters.to
      ? query<{ closing_balance: string }>(
          `SELECT COALESCE(SUM(t.amount), 0)::NUMERIC(14,2)::text AS closing_balance
           FROM financial_account_transactions t
           WHERE t.financial_account_id = $1 AND t.transaction_date <= $2::date`,
          [accountId, filters.to],
        )
      : Promise.resolve({ rows: [{ closing_balance: acc.current_balance }] }),
  ]);
  const total = countRes.rows[0]?.total ?? 0;
  const periodOpeningBalance = openingRes.rows[0]?.opening_balance ?? '0.00';
  const periodClosingBalance = closingRes.rows[0]?.closing_balance ?? acc.current_balance;
  const periodMovement = fromMinorUnits(
    toMinorUnits(periodClosingBalance) - toMinorUnits(periodOpeningBalance),
  );

  const limitParam = params.length + 1;
  const offsetParam = params.length + 2;
  const txRes = await query<{
    id: string;
    journal_entry_id: string;
    entry_number: string;
    transaction_date: Date | string;
    direction: 'inflow' | 'outflow';
    amount: string;
    running_balance: string;
    source_type: string;
    source_id: string;
    external_reference: string | null;
    description: string;
    recorded_by_name: string | null;
    created_at: Date;
  }>(
    `SELECT t.id, t.journal_entry_id, je.entry_number, t.transaction_date,
            t.direction, t.amount::text,
            SUM(t.amount) OVER (
              PARTITION BY t.financial_account_id
              ORDER BY t.transaction_date ASC, t.created_at ASC, t.id ASC
            )::NUMERIC(14,2)::text AS running_balance,
            t.source_type, t.source_id, t.external_reference, t.description,
            u.full_name AS recorded_by_name, t.created_at
     FROM financial_account_transactions t
     INNER JOIN journal_entries je ON je.id = t.journal_entry_id
     LEFT JOIN users u ON u.id = t.recorded_by
     ${whereSql}
     ORDER BY t.transaction_date DESC, t.created_at DESC, t.id DESC
     LIMIT $${limitParam} OFFSET $${offsetParam}`,
    [...params, filters.pageSize, (filters.page - 1) * filters.pageSize],
  );

  return {
    account: {
      id: acc.id,
      code: acc.code,
      name: acc.name,
      accountType: acc.account_type,
      accountNumberMasked: acc.account_number_masked,
      openingBalanceMetadata: acc.opening_balance,
      openingBalanceDate: dateStr(acc.opening_balance_date),
      currentBalance: acc.current_balance,
      status: acc.status,
    },
    statementPeriod: {
      from: filters.from ?? null,
      to: filters.to ?? null,
      openingBalance: periodOpeningBalance,
      periodMovement,
      closingBalance: periodClosingBalance,
      note: 'Derived strictly from SUM(financial_account_transactions.amount); openingBalanceMetadata is not added twice.',
    },
    total,
    page: filters.page,
    pageSize: filters.pageSize,
    items: txRes.rows.map((r) => {
      const minor = toMinorUnits(r.amount);
      return {
        id: r.id,
        journalEntryId: r.journal_entry_id,
        journalEntryNumber: r.entry_number,
        transactionDate: dateStr(r.transaction_date),
        direction: r.direction,
        amount: r.amount,
        inflowAmount: minor > 0n ? fromMinorUnits(minor) : '0.00',
        outflowAmount: minor < 0n ? fromMinorUnits(-minor) : '0.00',
        runningBalance: r.running_balance,
        sourceType: r.source_type,
        sourceId: r.source_id,
        externalReference: r.external_reference,
        description: r.description,
        recordedByName: r.recorded_by_name,
        createdAt: r.created_at.toISOString(),
      };
    }),
  };
}

// =============================================================================
// 5. UNIFIED MAKER/CHECKER APPROVAL ENGINE
// =============================================================================

export async function createApprovalRequestTx(
  client: PoolClient,
  input: {
    requestType: ApprovalRequestType;
    targetType: string;
    targetId: string | null;
    amount: string | null;
    reason: string;
    payload: Record<string, unknown>;
    supersedesRequestId: string | null;
  },
  meta: FinanceMeta,
) {
  const today = new Date().toISOString().slice(0, 10);
  const requestNumber = await nextAccountingSequence(client, 'APR', today);
  const payloadHash = computeCanonicalPayloadHash(input.payload);
  const requiredPermission = defaultRequiredPermissionForApproval(input.requestType);

  const ins = await client.query<{ id: string }>(
    `INSERT INTO finance_approval_requests (
       request_number, request_type, target_type, target_id, amount,
       reason, payload_json, payload_hash, status, requested_by,
       required_permission, supersedes_request_id
     ) VALUES ($1, $2, $3, $4, $5::numeric, $6, $7::jsonb, $8, 'pending', $9, $10, $11)
     RETURNING id`,
    [
      requestNumber,
      input.requestType,
      input.targetType,
      input.targetId,
      input.amount,
      input.reason,
      JSON.stringify(input.payload),
      payloadHash,
      meta.actorUserId,
      requiredPermission,
      input.supersedesRequestId,
    ],
  );
  const id = ins.rows[0]!.id;

  await writeAuditLog(client, {
    actorUserId: meta.actorUserId,
    eventType: 'finance_approval_requested',
    targetType: 'finance_approval_request',
    targetId: id,
    severity: 'warning',
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    metadata: {
      requestNumber,
      requestType: input.requestType,
      targetType: input.targetType,
      targetId: input.targetId,
      amount: input.amount,
      supersedesRequestId: input.supersedesRequestId,
    },
  });

  return { id, requestNumber, status: 'pending' as const, payloadHash };
}

export async function createApprovalRequest(
  input: {
    requestType: ApprovalRequestType;
    targetType: string;
    targetId?: string | null;
    amount?: string | null;
    reason: string;
    payload: Record<string, unknown>;
    supersedesRequestId?: string | null;
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    if (input.supersedesRequestId) {
      const priorRes = await client.query<{ id: string; status: string }>(
        `SELECT id, status FROM finance_approval_requests WHERE id = $1`,
        [input.supersedesRequestId],
      );
      if (!priorRes.rows[0]) {
        throw new AppError(400, 'PRIOR_REQUEST_NOT_FOUND', 'Superseded approval request does not exist.');
      }
      if (priorRes.rows[0].status !== 'rejected' && priorRes.rows[0].status !== 'cancelled') {
        throw new AppError(
          409,
          'PRIOR_REQUEST_NOT_FINAL',
          'Only rejected or cancelled requests can be superseded by a re-submission.',
        );
      }
    }

    return createApprovalRequestTx(
      client,
      {
        requestType: input.requestType,
        targetType: input.targetType,
        targetId: input.targetId ?? null,
        amount: input.amount ?? null,
        reason: input.reason,
        payload: input.payload,
        supersedesRequestId: input.supersedesRequestId ?? null,
      },
      meta,
    );
  });
}

export async function listApprovalRequests(filters: {
  status?: ApprovalStatus;
  requestType?: ApprovalRequestType;
  page: number;
  pageSize: number;
}) {
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (filters.status) {
    params.push(filters.status);
    clauses.push(`ar.status = $${params.length}`);
  }
  if (filters.requestType) {
    params.push(filters.requestType);
    clauses.push(`ar.request_type = $${params.length}`);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const countRes = await query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM finance_approval_requests ar ${whereSql}`,
    params,
  );
  const total = countRes.rows[0]?.total ?? 0;

  const limitParam = params.length + 1;
  const offsetParam = params.length + 2;
  const rowsRes = await query<{
    id: string;
    request_number: string;
    request_type: ApprovalRequestType;
    target_type: string;
    target_id: string | null;
    amount: string | null;
    reason: string;
    payload_json: Record<string, unknown>;
    status: ApprovalStatus;
    required_permission: string;
    requested_by: string;
    requested_by_name: string | null;
    requested_at: Date;
    decided_by: string | null;
    decided_by_name: string | null;
    decided_at: Date | null;
    decision_reason: string | null;
    executed_at: Date | null;
    supersedes_request_id: string | null;
  }>(
    `SELECT ar.id, ar.request_number, ar.request_type, ar.target_type, ar.target_id,
            ar.amount::text, ar.reason, ar.payload_json, ar.status, ar.required_permission,
            ar.requested_by, ur.full_name AS requested_by_name, ar.requested_at,
            ar.decided_by, ud.full_name AS decided_by_name, ar.decided_at,
            ar.decision_reason, ar.executed_at, ar.supersedes_request_id
     FROM finance_approval_requests ar
     LEFT JOIN users ur ON ur.id = ar.requested_by
     LEFT JOIN users ud ON ud.id = ar.decided_by
     ${whereSql}
     ORDER BY (ar.status = 'pending') DESC, ar.requested_at DESC
     LIMIT $${limitParam} OFFSET $${offsetParam}`,
    [...params, filters.pageSize, (filters.page - 1) * filters.pageSize],
  );

  return {
    total,
    page: filters.page,
    pageSize: filters.pageSize,
    items: rowsRes.rows.map((r) => ({
      id: r.id,
      requestNumber: r.request_number,
      requestType: r.request_type,
      targetType: r.target_type,
      targetId: r.target_id,
      amount: r.amount,
      reason: r.reason,
      payload: r.payload_json,
      status: r.status,
      requiredPermission: r.required_permission,
      requestedBy: r.requested_by,
      requestedByName: r.requested_by_name,
      requestedAt: r.requested_at.toISOString(),
      decidedBy: r.decided_by,
      decidedByName: r.decided_by_name,
      decidedAt: r.decided_at ? r.decided_at.toISOString() : null,
      decisionReason: r.decision_reason,
      executedAt: r.executed_at ? r.executed_at.toISOString() : null,
      supersedesRequestId: r.supersedes_request_id,
    })),
  };
}

export async function getApprovalRequestDetail(id: string) {
  const res = await query<{
    id: string;
    request_number: string;
    request_type: ApprovalRequestType;
    target_type: string;
    target_id: string | null;
    amount: string | null;
    reason: string;
    payload_json: Record<string, unknown>;
    payload_hash: string;
    status: ApprovalStatus;
    required_permission: string;
    requested_by: string;
    requested_by_name: string | null;
    requested_at: Date;
    decided_by: string | null;
    decided_by_name: string | null;
    decided_at: Date | null;
    decision_reason: string | null;
    executed_at: Date | null;
    execution_result_json: Record<string, unknown> | null;
    supersedes_request_id: string | null;
  }>(
    `SELECT ar.*, ur.full_name AS requested_by_name, ud.full_name AS decided_by_name
     FROM finance_approval_requests ar
     LEFT JOIN users ur ON ur.id = ar.requested_by
     LEFT JOIN users ud ON ud.id = ar.decided_by
     WHERE ar.id = $1`,
    [id],
  );
  const r = res.rows[0];
  if (!r) {
    throw new AppError(404, 'APPROVAL_REQUEST_NOT_FOUND', 'Approval request not found.');
  }
  return {
    id: r.id,
    requestNumber: r.request_number,
    requestType: r.request_type,
    targetType: r.target_type,
    targetId: r.target_id,
    amount: r.amount,
    reason: r.reason,
    payload: r.payload_json,
    payloadHash: r.payload_hash,
    status: r.status,
    requiredPermission: r.required_permission,
    requestedBy: r.requested_by,
    requestedByName: r.requested_by_name,
    requestedAt: r.requested_at.toISOString(),
    decidedBy: r.decided_by,
    decidedByName: r.decided_by_name,
    decidedAt: r.decided_at ? r.decided_at.toISOString() : null,
    decisionReason: r.decision_reason,
    executedAt: r.executed_at ? r.executed_at.toISOString() : null,
    executionResult: r.execution_result_json,
    supersedesRequestId: r.supersedes_request_id,
  };
}

export async function decideApprovalRequest(
  id: string,
  input: { action: 'approve' | 'reject'; reason: string | null },
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const res = await client.query<{
      id: string;
      request_number: string;
      request_type: ApprovalRequestType;
      target_type: string;
      target_id: string | null;
      amount: string | null;
      reason: string;
      payload_json: Record<string, unknown>;
      payload_hash: string;
      status: ApprovalStatus;
      requested_by: string;
      required_permission: string;
    }>(
      `SELECT id, request_number, request_type, target_type, target_id, amount::text,
              reason, payload_json, payload_hash, status, requested_by, required_permission
       FROM finance_approval_requests
       WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const reqRow = res.rows[0];
    if (!reqRow) {
      throw new AppError(404, 'APPROVAL_REQUEST_NOT_FOUND', 'Approval request not found.');
    }

    evaluateApprovalDecision({
      status: reqRow.status,
      requestedBy: reqRow.requested_by,
      actorUserId: actor.userId,
      actorRole: actor.role,
      actorPermissions: actor.permissions,
      requiredPermission: reqRow.required_permission,
      action: input.action,
      reason: input.reason,
    });

    // Verify submitted payload integrity has not been tampered with.
    const currentHash = computeCanonicalPayloadHash(reqRow.payload_json);
    if (currentHash !== reqRow.payload_hash) {
      throw new AppError(
        409,
        'APPROVAL_PAYLOAD_TAMPERED',
        'Approval request payload integrity verification failed.',
      );
    }

    const nextStatus: ApprovalStatus = input.action === 'approve' ? 'approved' : 'rejected';
    await client.query(
      `UPDATE finance_approval_requests
       SET status = $2, decided_by = $3, decided_at = NOW(), decision_reason = $4, updated_at = NOW()
       WHERE id = $1`,
      [id, nextStatus, actor.userId, input.reason],
    );

    let executionResult: Record<string, unknown> | null = null;
    let finalStatus: ApprovalStatus = nextStatus;

    // Atomically execute Stage 6B-native approved operations.
    if (nextStatus === 'approved' && reqRow.request_type === 'journal_reversal' && reqRow.target_id) {
      const origRes = await client.query<{ id: string; entry_number: string; source_type: string }>(
        `SELECT id, entry_number, source_type FROM journal_entries WHERE id = $1`,
        [reqRow.target_id],
      );
      const orig = origRes.rows[0];
      if (!orig) {
        throw new AppError(404, 'JOURNAL_NOT_FOUND', 'Original journal entry no longer exists.');
      }
      if (orig.source_type === 'opening_balance') {
        throw new AppError(
          409,
          'OPENING_BALANCE_REVERSAL_UNSUPPORTED',
          'Opening balance journals cannot be reversed via generic reversal.',
        );
      }
      if (
        orig.source_type === 'transfer' ||
        orig.source_type === 'expense' ||
        orig.source_type === 'reconciliation_adj'
      ) {
        const label =
          orig.source_type === 'transfer'
            ? 'Account transfer'
            : orig.source_type === 'expense'
              ? 'Expense voucher'
              : 'Reconciliation adjustment';
        throw new AppError(
          409,
          'GENERIC_REVERSAL_FORBIDDEN',
          `${label} journals cannot be reversed via generic journal reversal.`,
        );
      }
      const origLines = await client.query<{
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
        [orig.id],
      );
      const revDateRaw = typeof reqRow.payload_json.reversalDate === 'string'
        ? reqRow.payload_json.reversalDate
        : new Date().toISOString().slice(0, 10);

      const allowSoftClosedOverride =
        actor.role === 'admin' || actor.permissions.includes('finance.periods.override');

      const revJe = await postJournalEntryTx(
        client,
        {
          entryDate: revDateRaw,
          sourceType: 'manual_reversal',
          sourceId: orig.id,
          description: `Approved reversal of ${orig.entry_number}: ${reqRow.reason}`.slice(0, 400),
          reversalOfEntryId: orig.id,
          approvalRequestId: reqRow.id,
          approvedBy: actor.userId,
          allowControlAccounts: true,
          allowSoftClosedOverride,
          idempotencyKey: `journal_reversal:${orig.id}`,
          lines: buildReversalLines(
            origLines.rows.map((l) => ({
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

      executionResult = { reversalJournalId: revJe.id, reversalEntryNumber: revJe.entryNumber };
      finalStatus = 'executed';
      await client.query(
        `UPDATE finance_approval_requests
         SET status = 'executed', executed_at = NOW(), executed_by = $2, execution_result_json = $3::jsonb
         WHERE id = $1`,
        [id, actor.userId, JSON.stringify(executionResult)],
      );
    } else if (nextStatus === 'approved' && reqRow.request_type === 'fiscal_period_reopen' && reqRow.target_id) {
      const targetStatus =
        reqRow.payload_json.targetStatus === 'soft_closed' ? 'soft_closed' : 'open';
      await client.query(
        `UPDATE fiscal_periods
         SET status = $2, reopened_at = NOW(), reopened_by = $3, reopen_reason = $4, updated_at = NOW()
         WHERE id = $1`,
        [reqRow.target_id, targetStatus, actor.userId, reqRow.reason],
      );
      executionResult = { fiscalPeriodId: reqRow.target_id, newStatus: targetStatus };
      finalStatus = 'executed';
      await client.query(
        `UPDATE finance_approval_requests
         SET status = 'executed', executed_at = NOW(), executed_by = $2, execution_result_json = $3::jsonb
         WHERE id = $1`,
        [id, actor.userId, JSON.stringify(executionResult)],
      );
    } else if (
      nextStatus === 'approved' &&
      (reqRow.request_type === 'refund' ||
        reqRow.request_type === 'payment_reversal' ||
        reqRow.request_type === 'allocation_reversal' ||
        reqRow.request_type === 'wallet_adjustment' ||
        reqRow.request_type === 'waiver')
    ) {
      const { executeApprovedPart5RequestTx } = await import(
        '../services/financeApprovalExecutionService.ts'
      );
      const outcome = await executeApprovedPart5RequestTx(client, reqRow, actor, meta);
      if (outcome) {
        executionResult = outcome.executionResult;
        if (outcome.markExecuted) {
          finalStatus = 'executed';
          await client.query(
            `UPDATE finance_approval_requests
             SET status = 'executed', executed_at = NOW(), executed_by = $2, execution_result_json = $3::jsonb
             WHERE id = $1`,
            [id, actor.userId, JSON.stringify(executionResult)],
          );
        } else {
          // E.g. refunds remain 'approved' until separate payout execution transitions them to 'executed'.
          await client.query(
            `UPDATE finance_approval_requests
             SET execution_result_json = $2::jsonb
             WHERE id = $1`,
            [id, JSON.stringify(executionResult)],
          );
        }
      }
    } else if (nextStatus === 'rejected' && reqRow.request_type === 'refund') {
      const { handleRejectedPart5RequestTx } = await import(
        '../services/financeApprovalExecutionService.ts'
      );
      await handleRejectedPart5RequestTx(client, reqRow, input.reason, meta);
    } else if (nextStatus === 'approved' && reqRow.request_type === 'account_transfer') {
      const { executeAccountTransferApprovalTx } = await import(
        '../services/financeTransferService.ts'
      );
      executionResult = await executeAccountTransferApprovalTx(client, reqRow, actor, meta);
      finalStatus = 'executed';
      await client.query(
        `UPDATE finance_approval_requests
         SET status = 'executed', executed_at = NOW(), executed_by = $2, execution_result_json = $3::jsonb
         WHERE id = $1`,
        [id, actor.userId, JSON.stringify(executionResult)],
      );
    } else if (nextStatus === 'approved' && reqRow.request_type === 'transfer_reversal') {
      const { executeTransferReversalApprovalTx } = await import(
        '../services/financeTransferService.ts'
      );
      executionResult = await executeTransferReversalApprovalTx(client, reqRow, actor, meta);
      finalStatus = 'executed';
      await client.query(
        `UPDATE finance_approval_requests
         SET status = 'executed', executed_at = NOW(), executed_by = $2, execution_result_json = $3::jsonb
         WHERE id = $1`,
        [id, actor.userId, JSON.stringify(executionResult)],
      );
    } else if (nextStatus === 'approved' && reqRow.request_type === 'expense_payment') {
      const { approveExpenseVoucherApprovalTx } = await import(
        '../services/financeExpenseService.ts'
      );
      executionResult = await approveExpenseVoucherApprovalTx(client, reqRow, actor, meta);
      // Keep approval status as 'approved' until separate payExpenseVoucher executes and marks it 'executed'.
      await client.query(
        `UPDATE finance_approval_requests
         SET execution_result_json = $2::jsonb
         WHERE id = $1`,
        [id, JSON.stringify(executionResult)],
      );
    } else if (nextStatus === 'approved' && reqRow.request_type === 'expense_reversal') {
      const { executeExpenseReversalApprovalTx } = await import(
        '../services/financeExpenseService.ts'
      );
      executionResult = await executeExpenseReversalApprovalTx(client, reqRow, actor, meta);
      finalStatus = 'executed';
      await client.query(
        `UPDATE finance_approval_requests
         SET status = 'executed', executed_at = NOW(), executed_by = $2, execution_result_json = $3::jsonb
         WHERE id = $1`,
        [id, actor.userId, JSON.stringify(executionResult)],
      );
    } else if (nextStatus === 'rejected' && reqRow.request_type === 'account_transfer') {
      const { rejectAccountTransferApprovalTx } = await import(
        '../services/financeTransferService.ts'
      );
      await rejectAccountTransferApprovalTx(client, reqRow, input.reason, meta);
    } else if (nextStatus === 'rejected' && reqRow.request_type === 'expense_payment') {
      const { rejectExpenseVoucherApprovalTx } = await import(
        '../services/financeExpenseService.ts'
      );
      await rejectExpenseVoucherApprovalTx(client, reqRow, input.reason, meta);
    } else if (nextStatus === 'approved' && reqRow.request_type === 'reconciliation_adjustment') {
      const { executeReconciliationAdjustmentApprovalTx } = await import(
        '../services/financeReconciliationService.ts'
      );
      executionResult = await executeReconciliationAdjustmentApprovalTx(client, reqRow, actor, meta);
      finalStatus = 'executed';
      await client.query(
        `UPDATE finance_approval_requests
         SET status = 'executed', executed_at = NOW(), executed_by = $2, execution_result_json = $3::jsonb
         WHERE id = $1`,
        [id, actor.userId, JSON.stringify(executionResult)],
      );
    } else if (nextStatus === 'rejected' && reqRow.request_type === 'reconciliation_adjustment') {
      const { rejectReconciliationAdjustmentApprovalTx } = await import(
        '../services/financeReconciliationService.ts'
      );
      await rejectReconciliationAdjustmentApprovalTx(client, reqRow, input.reason, meta);
    } else if (nextStatus === 'approved' && reqRow.request_type === 'reconciliation_completion') {
      const { approveReconciliationCompletionTx } = await import(
        '../services/financeReconciliationService.ts'
      );
      executionResult = await approveReconciliationCompletionTx(client, reqRow, actor, meta);
      finalStatus = 'executed';
      await client.query(
        `UPDATE finance_approval_requests
         SET status = 'executed', executed_at = NOW(), executed_by = $2, execution_result_json = $3::jsonb
         WHERE id = $1`,
        [id, actor.userId, JSON.stringify(executionResult)],
      );
    } else if (nextStatus === 'rejected' && reqRow.request_type === 'reconciliation_completion') {
      const { rejectReconciliationCompletionTx } = await import(
        '../services/financeReconciliationService.ts'
      );
      await rejectReconciliationCompletionTx(client, reqRow, input.reason, meta);
    } else if (nextStatus === 'approved' && reqRow.request_type === 'reconciliation_reopen') {
      const { executeReconciliationReopenApprovalTx } = await import(
        '../services/financeReconciliationService.ts'
      );
      executionResult = await executeReconciliationReopenApprovalTx(client, reqRow, actor, meta);
      finalStatus = 'executed';
      await client.query(
        `UPDATE finance_approval_requests
         SET status = 'executed', executed_at = NOW(), executed_by = $2, execution_result_json = $3::jsonb
         WHERE id = $1`,
        [id, actor.userId, JSON.stringify(executionResult)],
      );
    } else if (nextStatus === 'rejected' && reqRow.request_type === 'reconciliation_reopen') {
      const { rejectReconciliationReopenApprovalTx } = await import(
        '../services/financeReconciliationService.ts'
      );
      await rejectReconciliationReopenApprovalTx(client, reqRow, input.reason, meta);
    } else if (nextStatus === 'approved' && reqRow.request_type === 'legacy_cutover') {
      const { approveLegacyCutoverApprovalTx } = await import(
        '../services/financeLegacyCutoverService.ts'
      );
      executionResult = await approveLegacyCutoverApprovalTx(client, reqRow, actor, meta);
      // Keep approval status as 'approved' until a future authorized cutover execution runs.
      await client.query(
        `UPDATE finance_approval_requests
         SET execution_result_json = $2::jsonb
         WHERE id = $1`,
        [id, JSON.stringify(executionResult)],
      );
    } else if (nextStatus === 'rejected' && reqRow.request_type === 'legacy_cutover') {
      const { rejectLegacyCutoverApprovalTx } = await import(
        '../services/financeLegacyCutoverService.ts'
      );
      await rejectLegacyCutoverApprovalTx(client, reqRow, input.reason, meta);
    }

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: `finance_approval_${finalStatus}`,
      targetType: 'finance_approval_request',
      targetId: id,
      severity: input.action === 'approve' ? 'warning' : 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        requestNumber: reqRow.request_number,
        requestType: reqRow.request_type,
        action: input.action,
        reason: input.reason,
        executionResult,
      },
    });

    return { id, status: finalStatus, executionResult };
  });
}

export async function cancelApprovalRequest(
  id: string,
  reason: string | null,
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const res = await client.query<{
      id: string;
      request_number: string;
      status: ApprovalStatus;
      requested_by: string;
    }>(
      `SELECT id, request_number, status, requested_by
       FROM finance_approval_requests
       WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const reqRow = res.rows[0];
    if (!reqRow) {
      throw new AppError(404, 'APPROVAL_REQUEST_NOT_FOUND', 'Approval request not found.');
    }
    if (reqRow.status !== 'pending') {
      throw new AppError(409, 'APPROVAL_NOT_PENDING', 'Only pending requests can be cancelled.');
    }
    if (reqRow.requested_by !== actor.userId && actor.role !== 'admin') {
      throw new AppError(403, 'FORBIDDEN', 'Only the requester or an administrator can cancel a pending request.');
    }

    await client.query(
      `UPDATE finance_approval_requests
       SET status = 'cancelled', decision_reason = COALESCE($2, decision_reason), updated_at = NOW()
       WHERE id = $1`,
      [id, reason],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'finance_approval_cancelled',
      targetType: 'finance_approval_request',
      targetId: id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { requestNumber: reqRow.request_number, reason },
    });
  });
}

// =============================================================================
// 6. STAGE 6B FINANCE OVERVIEW (Explicit Legacy vs New GL Separation)
// =============================================================================

export async function getAccountingOverview() {
  const [
    legacyRes,
    glPostedInvoicesRes,
    accountsRes,
    accountTypesRes,
    glRes,
    glControlRes,
    periodsRes,
    approvalsRes,
    unallocRes,
    walletRes,
    refundsRes,
    reversalsRes,
  ] = await Promise.all([
    // Strictly legacy_unposted invoices — GL-posted invoices MUST NOT be double-counted here.
    query<{
      invoice_count: number;
      net_billed: string;
      collected: string;
      outstanding: string;
      overdue_count: number;
    }>(
      `SELECT
         COUNT(*)::int AS invoice_count,
         COALESCE(SUM(net_amount), 0)::NUMERIC(14,2)::text AS net_billed,
         COALESCE(SUM(paid_amount), 0)::NUMERIC(14,2)::text AS collected,
         COALESCE(SUM(balance_amount), 0)::NUMERIC(14,2)::text AS outstanding,
         COUNT(*) FILTER (WHERE balance_amount > 0 AND due_date < CURRENT_DATE)::int AS overdue_count
       FROM student_fee_invoices
       WHERE status <> 'cancelled'
         AND accounting_status = 'legacy_unposted'`,
    ),
    // Separately report GL-posted invoices (operational invoice sub-ledger matching GL 1100 recognition).
    query<{
      invoice_count: number;
      net_billed: string;
      collected: string;
      outstanding: string;
      overdue_count: number;
    }>(
      `SELECT
         COUNT(*)::int AS invoice_count,
         COALESCE(SUM(net_amount), 0)::NUMERIC(14,2)::text AS net_billed,
         COALESCE(SUM(paid_amount), 0)::NUMERIC(14,2)::text AS collected,
         COALESCE(SUM(balance_amount), 0)::NUMERIC(14,2)::text AS outstanding,
         COUNT(*) FILTER (WHERE balance_amount > 0 AND due_date < CURRENT_DATE)::int AS overdue_count
       FROM student_fee_invoices
       WHERE status <> 'cancelled'
         AND accounting_status = 'gl_posted'`,
    ),
    query<{
      active_accounts: number;
      total_liquid_balance: string;
    }>(
      `SELECT
         COUNT(DISTINCT fa.id) FILTER (WHERE fa.status = 'active')::int AS active_accounts,
         COALESCE(SUM(t.amount), 0)::NUMERIC(14,2)::text AS total_liquid_balance
       FROM financial_accounts fa
       LEFT JOIN financial_account_transactions t ON t.financial_account_id = fa.id`,
    ),
    query<{
      account_type: 'cash' | 'bank' | 'mfs';
      active_count: number;
      total_balance: string;
    }>(
      `SELECT
         fa.account_type,
         COUNT(DISTINCT fa.id)::int AS active_count,
         COALESCE(SUM(t.amount), 0)::NUMERIC(14,2)::text AS total_balance
       FROM financial_accounts fa
       LEFT JOIN financial_account_transactions t ON t.financial_account_id = fa.id
       WHERE fa.status = 'active'
       GROUP BY fa.account_type
       ORDER BY fa.account_type ASC`,
    ),
    query<{
      journal_count: number;
      total_debit: string;
      total_credit: string;
    }>(
      `SELECT
         COUNT(DISTINCT je.id)::int AS journal_count,
         COALESCE(SUM(jl.debit_amount), 0)::NUMERIC(14,2)::text AS total_debit,
         COALESCE(SUM(jl.credit_amount), 0)::NUMERIC(14,2)::text AS total_credit
       FROM journal_entries je
       LEFT JOIN journal_entry_lines jl ON jl.journal_entry_id = je.id
       WHERE je.status = 'posted'`,
    ),
    // Authoritative posted GL balances for core chart-of-accounts codes (1100, 2100, 2200, 2300, 4000*, 5000*, 5800).
    query<{
      code: string;
      name: string;
      account_type: AccountType;
      normal_balance: NaturalBalanceSide;
      total_debit: string;
      total_credit: string;
    }>(
      `SELECT la.code, la.name, la.account_type, la.normal_balance,
              COALESCE(SUM(jl.debit_amount) FILTER (WHERE je.status = 'posted'), 0)::NUMERIC(14,2)::text AS total_debit,
              COALESCE(SUM(jl.credit_amount) FILTER (WHERE je.status = 'posted'), 0)::NUMERIC(14,2)::text AS total_credit
       FROM ledger_accounts la
       LEFT JOIN journal_entry_lines jl ON jl.ledger_account_id = la.id
       LEFT JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
       WHERE la.code IN ('1100', '2100', '2200', '2300', '4000', '5000', '5800')
          OR la.account_type IN ('revenue', 'expense')
       GROUP BY la.id, la.code, la.name, la.account_type, la.normal_balance
       ORDER BY la.code ASC`,
    ),
    query<{
      open_count: number;
      soft_closed_count: number;
      closed_count: number;
      current_period_code: string | null;
      current_period_status: string | null;
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE status = 'open')::int AS open_count,
         COUNT(*) FILTER (WHERE status = 'soft_closed')::int AS soft_closed_count,
         COUNT(*) FILTER (WHERE status = 'closed')::int AS closed_count,
         (SELECT code FROM fiscal_periods WHERE CURRENT_DATE BETWEEN start_date AND end_date LIMIT 1) AS current_period_code,
         (SELECT status FROM fiscal_periods WHERE CURRENT_DATE BETWEEN start_date AND end_date LIMIT 1) AS current_period_status
       FROM fiscal_periods`,
    ),
    query<{ pending_count: number }>(
      `SELECT COUNT(*)::int AS pending_count FROM finance_approval_requests WHERE status = 'pending'`,
    ),
    query<{
      unallocated_amount: string;
      gl_collected_amount: string;
      gl_payment_count: number;
    }>(
      `SELECT
         COALESCE(SUM(unallocated_amount) FILTER (WHERE status IN ('completed', 'partially_refunded')), 0)::NUMERIC(14,2)::text AS unallocated_amount,
         COALESCE(SUM(amount) FILTER (WHERE status <> 'reversed'), 0)::NUMERIC(14,2)::text AS gl_collected_amount,
         COUNT(*) FILTER (WHERE status <> 'reversed')::int AS gl_payment_count
       FROM fee_payments
       WHERE accounting_status = 'gl_posted'`,
    ),
    query<{ wallet_liability: string; wallet_count: number }>(
      `SELECT
         COALESCE(SUM(amount), 0)::NUMERIC(14,2)::text AS wallet_liability,
         COUNT(DISTINCT wallet_id)::int AS wallet_count
       FROM credit_wallet_transactions`,
    ),
    query<{
      pending_approval_count: number;
      pending_approval_amount: string;
      approved_payable_count: number;
      approved_payable_amount: string;
      paid_count: number;
      paid_amount: string;
    }>(
      `SELECT
         COUNT(*) FILTER (WHERE refund_status = 'pending_approval')::int AS pending_approval_count,
         COALESCE(SUM(refund_amount) FILTER (WHERE refund_status = 'pending_approval'), 0)::NUMERIC(14,2)::text AS pending_approval_amount,
         COUNT(*) FILTER (WHERE refund_status = 'approved')::int AS approved_payable_count,
         COALESCE(SUM(refund_amount) FILTER (WHERE refund_status = 'approved'), 0)::NUMERIC(14,2)::text AS approved_payable_amount,
         COUNT(*) FILTER (WHERE refund_status = 'paid')::int AS paid_count,
         COALESCE(SUM(refund_amount) FILTER (WHERE refund_status = 'paid'), 0)::NUMERIC(14,2)::text AS paid_amount
       FROM finance_refunds`,
    ),
    query<{ reversed_count: number; reversed_amount: string }>(
      `SELECT
         COUNT(*)::int AS reversed_count,
         COALESCE(SUM(amount), 0)::NUMERIC(14,2)::text AS reversed_amount
       FROM fee_payments
       WHERE status = 'reversed'`,
    ),
  ]);

  const legacy = legacyRes.rows[0]!;
  const glInv = glPostedInvoicesRes.rows[0]!;
  const acct = accountsRes.rows[0]!;
  const gl = glRes.rows[0]!;
  const per = periodsRes.rows[0]!;
  const apr = approvalsRes.rows[0]!;
  const unalloc = unallocRes.rows[0]!;
  const wallet = walletRes.rows[0]!;
  const refunds = refundsRes.rows[0]!;
  const rev = reversalsRes.rows[0]!;

  // Compute exact BigInt natural balances from actual posted journal lines.
  const balanceByCode = new Map<string, bigint>();
  let totalFeeRevenueMinor = 0n;
  let totalOperatingExpensesMinor = 0n;

  for (const row of glControlRes.rows) {
    const dr = toMinorUnits(row.total_debit);
    const cr = toMinorUnits(row.total_credit);
    const nat = computeNaturalBalanceMinor(row.normal_balance, dr, cr);
    balanceByCode.set(row.code, nat);
    if (row.account_type === 'revenue') {
      totalFeeRevenueMinor += cr - dr;
    } else if (row.account_type === 'expense' && row.code !== '5800') {
      totalOperatingExpensesMinor += dr - cr;
    }
  }

  return {
    cutoverStatus: 'segregated_legacy_and_gl' as const,
    fiscalCalendar: {
      rule: 'July 1 – June 30 (Monthly)',
      timezone: DEFAULT_FISCAL_TIMEZONE,
    },
    legacySubLedger: {
      accountingBasis: 'legacy_unposted' as const,
      invoiceCount: legacy.invoice_count,
      netBilled: legacy.net_billed,
      collected: legacy.collected,
      outstanding: legacy.outstanding,
      overdueCount: legacy.overdue_count,
    },
    glPostedInvoices: {
      accountingBasis: 'gl_posted' as const,
      invoiceCount: glInv.invoice_count,
      netBilled: glInv.net_billed,
      collected: glInv.collected,
      outstanding: glInv.outstanding,
      overdueCount: glInv.overdue_count,
    },
    glControlBalances: {
      source: 'journal_entry_lines' as const,
      accountsReceivable1100: fromMinorUnits(balanceByCode.get('1100') ?? 0n),
      unallocatedReceipts2100: fromMinorUnits(balanceByCode.get('2100') ?? 0n),
      studentCreditWallet2200: fromMinorUnits(balanceByCode.get('2200') ?? 0n),
      refundsPayable2300: fromMinorUnits(balanceByCode.get('2300') ?? 0n),
      feeRevenue4000Total: fromMinorUnits(totalFeeRevenueMinor),
      operatingExpenses5000Total: fromMinorUnits(totalOperatingExpensesMinor),
      reconciliationVariance5800: fromMinorUnits(balanceByCode.get('5800') ?? 0n),
    },
    generalLedger: {
      activeFinancialAccounts: acct.active_accounts,
      totalLiquidBalance: acct.total_liquid_balance,
      journalEntryCount: gl.journal_count,
      totalDebits: gl.total_debit,
      totalCredits: gl.total_credit,
      isBalanced: toMinorUnits(gl.total_debit) === toMinorUnits(gl.total_credit),
    },
    // Operational sub-ledger totals retained for backwards compatibility — explicitly NOT GL balances.
    stage6c: {
      dataSource: 'operational_sub_ledger' as const,
      glPaymentCount: unalloc.gl_payment_count,
      glCollectedAmount: unalloc.gl_collected_amount,
      unallocatedReceiptsAmount: unalloc.unallocated_amount,
      walletLiabilityBalance: wallet.wallet_liability,
      walletCount: wallet.wallet_count,
      refundsPendingCount: refunds.pending_approval_count + refunds.approved_payable_count,
      refundsPendingAmount: fromMinorUnits(
        toMinorUnits(refunds.pending_approval_amount) + toMinorUnits(refunds.approved_payable_amount),
      ),
      refundsPendingApprovalCount: refunds.pending_approval_count,
      refundsPendingApprovalAmount: refunds.pending_approval_amount,
      refundsApprovedPayableCount: refunds.approved_payable_count,
      refundsApprovedPayableAmount: refunds.approved_payable_amount,
      refundsPaidCount: refunds.paid_count,
      refundsPaidAmount: refunds.paid_amount,
      paymentReversalsCount: rev.reversed_count,
      paymentReversalsAmount: rev.reversed_amount,
      accountTypeSummaries: accountTypesRes.rows.map((row) => ({
        accountType: row.account_type,
        activeCount: row.active_count,
        totalBalance: row.total_balance,
      })),
    },
    fiscalPeriods: {
      openCount: per.open_count,
      softClosedCount: per.soft_closed_count,
      closedCount: per.closed_count,
      currentPeriodCode: per.current_period_code,
      currentPeriodStatus: per.current_period_status,
    },
    approvals: {
      pendingCount: apr.pending_count,
    },
  };
}
