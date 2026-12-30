import type { PoolClient } from 'pg';
import type {
  AccountType,
  ReconciliationAdjustmentDirection,
  ReconciliationAdjustmentStatus,
  ReconciliationAdjustmentType,
  ReconciliationMatchMethod,
  ReconciliationSessionStatus,
  ReconciliationStatementItemStatus,
  ReconciliationStatementSource,
} from '../../shared/schemas/finance.ts';
import { query, withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import {
  assertCanMatchStatementToBookTx,
  assertReconciliationSessionEditable,
  assertReconciliationSessionTransition,
  buildFingerprintBaseKey,
  buildReconciliationAdjustmentJournalLines,
  calculateReconciliationSummary,
  computeReconSha256Hex,
  computeStatementItemFingerprint,
  parseBankStatementCsv,
  scoreMatchCandidate,
  validateAdjustmentAccountingTreatment,
  validateReconciliationAttachment,
  type CsvColumnMapping,
  type ReconciliationSummaryResult,
} from '../lib/financeReconciliation.ts';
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

function isoTs(v: Date | string | null | undefined): string | null {
  if (!v) return null;
  return v instanceof Date ? v.toISOString() : String(v);
}

interface SessionRow {
  id: string;
  session_number: string;
  financial_account_id: string;
  account_code: string;
  account_name: string;
  account_type: string;
  account_ledger_account_id: string;
  allow_negative_balance: boolean;
  period_start_date: Date | string;
  period_end_date: Date | string;
  currency_code: string;
  statement_opening_balance: string;
  statement_closing_balance: string;
  book_opening_balance: string;
  book_closing_balance: string;
  adjusted_statement_balance: string | null;
  adjusted_book_balance: string | null;
  variance_amount: string;
  statement_source: ReconciliationStatementSource;
  statement_reference: string | null;
  statement_import_sha256: string | null;
  status: ReconciliationSessionStatus;
  version: number;
  notes: string | null;
  exception_reason: string | null;
  approval_request_id: string | null;
  reopen_approval_request_id: string | null;
  reopen_reason: string | null;
  created_by: string;
  submitted_by: string | null;
  approved_by: string | null;
  completed_by: string | null;
  reopened_by: string | null;
  submitted_at: Date | null;
  approved_at: Date | null;
  completed_at: Date | null;
  reopened_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

interface ApprovalRequestTxRow {
  id: string;
  request_number: string;
  request_type: string;
  target_type: string;
  target_id: string | null;
  amount: string | null;
  reason: string;
  payload_json: Record<string, unknown>;
  requested_by: string;
}

async function lockSessionRowTx(client: PoolClient, sessionId: string): Promise<SessionRow> {
  const res = await client.query<SessionRow>(
    `SELECT rs.id, rs.session_number, rs.financial_account_id,
            fa.code AS account_code, fa.name AS account_name, fa.account_type,
            fa.ledger_account_id AS account_ledger_account_id, fa.allow_negative_balance,
            rs.period_start_date, rs.period_end_date, rs.currency_code,
            rs.statement_opening_balance::text, rs.statement_closing_balance::text,
            rs.book_opening_balance::text, rs.book_closing_balance::text,
            rs.adjusted_statement_balance::text, rs.adjusted_book_balance::text,
            rs.variance_amount::text, rs.statement_source, rs.statement_reference,
            rs.statement_import_sha256, rs.status, rs.version, rs.notes, rs.exception_reason,
            rs.approval_request_id, rs.reopen_approval_request_id, rs.reopen_reason,
            rs.created_by, rs.submitted_by, rs.approved_by, rs.completed_by, rs.reopened_by,
            rs.submitted_at, rs.approved_at, rs.completed_at, rs.reopened_at,
            rs.created_at, rs.updated_at
     FROM reconciliation_sessions rs
     INNER JOIN financial_accounts fa ON fa.id = rs.financial_account_id
     WHERE rs.id = $1
     FOR UPDATE OF rs`,
    [sessionId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError(404, 'RECON_SESSION_NOT_FOUND', 'Reconciliation session not found.');
  }
  return row;
}

function mapSessionRow(r: SessionRow) {
  return {
    id: r.id,
    sessionNumber: r.session_number,
    financialAccountId: r.financial_account_id,
    accountCode: r.account_code,
    accountName: r.account_name,
    accountType: r.account_type,
    periodStartDate: dateStr(r.period_start_date),
    periodEndDate: dateStr(r.period_end_date),
    currencyCode: r.currency_code,
    statementOpeningBalance: r.statement_opening_balance,
    statementClosingBalance: r.statement_closing_balance,
    bookOpeningBalance: r.book_opening_balance,
    bookClosingBalance: r.book_closing_balance,
    adjustedStatementBalance: r.adjusted_statement_balance,
    adjustedBookBalance: r.adjusted_book_balance,
    varianceAmount: r.variance_amount,
    statementSource: r.statement_source,
    statementReference: r.statement_reference,
    statementImportSha256: r.statement_import_sha256,
    status: r.status,
    version: r.version,
    notes: r.notes,
    exceptionReason: r.exception_reason,
    approvalRequestId: r.approval_request_id,
    reopenApprovalRequestId: r.reopen_approval_request_id,
    reopenReason: r.reopen_reason,
    createdBy: r.created_by,
    submittedBy: r.submitted_by,
    approvedBy: r.approved_by,
    completedBy: r.completed_by,
    reopenedBy: r.reopened_by,
    submittedAt: isoTs(r.submitted_at),
    approvedAt: isoTs(r.approved_at),
    completedAt: isoTs(r.completed_at),
    reopenedAt: isoTs(r.reopened_at),
    createdAt: isoTs(r.created_at),
    updatedAt: isoTs(r.updated_at),
  };
}

/**
 * Computes authoritative book balances purely from SUM(financial_account_transactions.amount).
 * Never double-counts financial_accounts.opening_balance metadata (already recorded in 014).
 */
async function computeBookBalancesTx(
  client: PoolClient,
  financialAccountId: string,
  periodStartDate: string,
  periodEndDate: string,
): Promise<{ bookOpeningBalance: string; bookClosingBalance: string }> {
  const res = await client.query<{ opening_bal: string; closing_bal: string }>(
    `SELECT
       COALESCE(SUM(CASE WHEN transaction_date < $2::date THEN amount ELSE 0 END), 0)::NUMERIC(14,2)::text AS opening_bal,
       COALESCE(SUM(CASE WHEN transaction_date <= $3::date THEN amount ELSE 0 END), 0)::NUMERIC(14,2)::text AS closing_bal
     FROM financial_account_transactions
     WHERE financial_account_id = $1`,
    [financialAccountId, periodStartDate, periodEndDate],
  );
  return {
    bookOpeningBalance: res.rows[0]?.opening_bal ?? '0.00',
    bookClosingBalance: res.rows[0]?.closing_bal ?? '0.00',
  };
}

async function computeAuthoritativeSummaryTx(
  client: PoolClient,
  session: SessionRow,
): Promise<ReconciliationSummaryResult> {
  const startDate = dateStr(session.period_start_date);
  const endDate = dateStr(session.period_end_date);

  const { bookOpeningBalance, bookClosingBalance } = await computeBookBalancesTx(
    client,
    session.financial_account_id,
    startDate,
    endDate,
  );

  const stmtItemsRes = await client.query<{
    signed_amount: string;
    match_status: ReconciliationStatementItemStatus;
    has_active_match: boolean;
  }>(
    `SELECT si.signed_amount::text, si.match_status,
            EXISTS (
              SELECT 1 FROM reconciliation_matches rm
              WHERE rm.statement_item_id = si.id AND rm.status = 'active'
            ) AS has_active_match
     FROM reconciliation_statement_items si
     WHERE si.session_id = $1`,
    [session.id],
  );

  const bookTxRes = await client.query<{
    amount: string;
    source_type: string;
    has_active_match: boolean;
  }>(
    `SELECT ft.amount::text, ft.source_type,
            EXISTS (
              SELECT 1 FROM reconciliation_matches rm
              WHERE rm.account_transaction_id = ft.id AND rm.status = 'active'
            ) AS has_active_match
     FROM financial_account_transactions ft
     WHERE ft.financial_account_id = $1
       AND ft.transaction_date >= $2::date
       AND ft.transaction_date <= $3::date`,
    [session.financial_account_id, startDate, endDate],
  );

  const adjRes = await client.query<{ signed_amount: string; status: ReconciliationAdjustmentStatus }>(
    `SELECT signed_amount::text, status
     FROM reconciliation_adjustments
     WHERE session_id = $1`,
    [session.id],
  );

  return calculateReconciliationSummary({
    statementOpeningBalance: session.statement_opening_balance,
    statementClosingBalance: session.statement_closing_balance,
    bookOpeningBalance,
    bookClosingBalance,
    statementItems: stmtItemsRes.rows.map((r) => ({
      signedAmount: r.signed_amount,
      matchStatus: r.match_status,
      hasActiveMatch: r.has_active_match,
    })),
    bookTransactionsInPeriod: bookTxRes.rows.map((r) => ({
      amount: r.amount,
      sourceType: r.source_type,
      hasActiveMatch: r.has_active_match,
    })),
    adjustments: adjRes.rows.map((r) => ({
      signedAmount: r.signed_amount,
      status: r.status,
    })),
  });
}

async function persistCalculatedBalancesTx(
  client: PoolClient,
  session: SessionRow,
  summary: ReconciliationSummaryResult,
): Promise<void> {
  if (session.status !== 'draft' && session.status !== 'reopened') {
    return;
  }
  await client.query(
    `UPDATE reconciliation_sessions
     SET book_opening_balance = $2::numeric,
         book_closing_balance = $3::numeric,
         adjusted_statement_balance = $4::numeric,
         adjusted_book_balance = $5::numeric
     WHERE id = $1`,
    [
      session.id,
      summary.bookOpeningBalance,
      summary.bookClosingBalance,
      summary.adjustedStatementBalance,
      summary.adjustedBookBalance,
    ],
  );
}

// =============================================================================
// 1. SESSIONS
// =============================================================================

export async function listReconciliationSessions(filters: {
  financialAccountId?: string;
  status?: ReconciliationSessionStatus;
  from?: string;
  to?: string;
  page: number;
  pageSize: number;
}) {
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filters.financialAccountId) {
    params.push(filters.financialAccountId);
    clauses.push(`rs.financial_account_id = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    clauses.push(`rs.status = $${params.length}`);
  }
  if (filters.from) {
    params.push(filters.from);
    clauses.push(`rs.period_end_date >= $${params.length}::date`);
  }
  if (filters.to) {
    params.push(filters.to);
    clauses.push(`rs.period_start_date <= $${params.length}::date`);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const countRes = await query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM reconciliation_sessions rs ${whereSql}`,
    params,
  );
  const total = countRes.rows[0]?.total ?? 0;

  const limitParam = params.length + 1;
  const offsetParam = params.length + 2;
  const rowsRes = await query<SessionRow>(
    `SELECT rs.id, rs.session_number, rs.financial_account_id,
            fa.code AS account_code, fa.name AS account_name, fa.account_type,
            fa.ledger_account_id AS account_ledger_account_id, fa.allow_negative_balance,
            rs.period_start_date, rs.period_end_date, rs.currency_code,
            rs.statement_opening_balance::text, rs.statement_closing_balance::text,
            rs.book_opening_balance::text, rs.book_closing_balance::text,
            rs.adjusted_statement_balance::text, rs.adjusted_book_balance::text,
            rs.variance_amount::text, rs.statement_source, rs.statement_reference,
            rs.statement_import_sha256, rs.status, rs.version, rs.notes, rs.exception_reason,
            rs.approval_request_id, rs.reopen_approval_request_id, rs.reopen_reason,
            rs.created_by, rs.submitted_by, rs.approved_by, rs.completed_by, rs.reopened_by,
            rs.submitted_at, rs.approved_at, rs.completed_at, rs.reopened_at,
            rs.created_at, rs.updated_at
     FROM reconciliation_sessions rs
     INNER JOIN financial_accounts fa ON fa.id = rs.financial_account_id
     ${whereSql}
     ORDER BY rs.period_end_date DESC, rs.created_at DESC
     LIMIT $${limitParam} OFFSET $${offsetParam}`,
    [...params, filters.pageSize, (filters.page - 1) * filters.pageSize],
  );

  return {
    total,
    page: filters.page,
    pageSize: filters.pageSize,
    items: rowsRes.rows.map(mapSessionRow),
  };
}

export async function createReconciliationSession(
  input: {
    financialAccountId: string;
    periodStartDate: string;
    periodEndDate: string;
    statementOpeningBalance: string;
    statementClosingBalance: string;
    statementSource: ReconciliationStatementSource;
    statementReference: string | null;
    notes: string | null;
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const acctRes = await client.query<{
      id: string;
      code: string;
      name: string;
      status: string;
      currency_code: string;
    }>(
      `SELECT id, code, name, status, currency_code
       FROM financial_accounts
       WHERE id = $1
       FOR UPDATE`,
      [input.financialAccountId],
    );
    const acct = acctRes.rows[0];
    if (!acct) {
      throw new AppError(404, 'FINANCIAL_ACCOUNT_NOT_FOUND', 'Financial account not found.');
    }
    if (acct.status !== 'active') {
      throw new AppError(
        409,
        'FINANCIAL_ACCOUNT_INACTIVE',
        `Financial account ${acct.code} is not active and cannot start a reconciliation session.`,
      );
    }

    // Serialize active overlap checks per financial account (matches migration 017 trigger lock key).
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('school_monitor_recon:' || $1::text))`, [
      input.financialAccountId,
    ]);

    const overlapRes = await client.query<{ id: string; session_number: string }>(
      `SELECT id, session_number
       FROM reconciliation_sessions
       WHERE financial_account_id = $1
         AND status IN ('draft', 'in_review', 'approved', 'reopened')
         AND period_start_date <= $3::date
         AND period_end_date >= $2::date
       LIMIT 1`,
      [input.financialAccountId, input.periodStartDate, input.periodEndDate],
    );
    if (overlapRes.rows[0]) {
      throw new AppError(
        409,
        'RECON_PERIOD_OVERLAP',
        `Active reconciliation session ${overlapRes.rows[0].session_number} already overlaps this period for account ${acct.code}.`,
      );
    }

    const { bookOpeningBalance, bookClosingBalance } = await computeBookBalancesTx(
      client,
      input.financialAccountId,
      input.periodStartDate,
      input.periodEndDate,
    );

    const sessionNumber = await nextAccountingSequence(client, 'REC', input.periodEndDate);
    const ins = await client.query<{ id: string }>(
      `INSERT INTO reconciliation_sessions (
         session_number, financial_account_id, period_start_date, period_end_date,
         currency_code, statement_opening_balance, statement_closing_balance,
         book_opening_balance, book_closing_balance, statement_source,
         statement_reference, notes, status, created_by
       ) VALUES ($1, $2, $3::date, $4::date, $5, $6::numeric, $7::numeric, $8::numeric, $9::numeric, $10, $11, $12, 'draft', $13)
       RETURNING id`,
      [
        sessionNumber,
        input.financialAccountId,
        input.periodStartDate,
        input.periodEndDate,
        acct.currency_code || 'BDT',
        fromMinorUnits(toMinorUnits(input.statementOpeningBalance)),
        fromMinorUnits(toMinorUnits(input.statementClosingBalance)),
        bookOpeningBalance,
        bookClosingBalance,
        input.statementSource,
        input.statementReference,
        input.notes,
        meta.actorUserId,
      ],
    );
    const sessionId = ins.rows[0]!.id;

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'reconciliation_session_created',
      targetType: 'reconciliation_session',
      targetId: sessionId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        sessionNumber,
        financialAccountId: input.financialAccountId,
        accountCode: acct.code,
        periodStartDate: input.periodStartDate,
        periodEndDate: input.periodEndDate,
        statementOpeningBalance: input.statementOpeningBalance,
        statementClosingBalance: input.statementClosingBalance,
        bookOpeningBalance,
        bookClosingBalance,
      },
    });

    return { id: sessionId, sessionNumber, status: 'draft' as const };
  });
}

export async function getReconciliationSessionDetail(sessionId: string) {
  return withTransaction(async (client) => {
    const res = await client.query<SessionRow>(
      `SELECT rs.id, rs.session_number, rs.financial_account_id,
              fa.code AS account_code, fa.name AS account_name, fa.account_type,
              fa.ledger_account_id AS account_ledger_account_id, fa.allow_negative_balance,
              rs.period_start_date, rs.period_end_date, rs.currency_code,
              rs.statement_opening_balance::text, rs.statement_closing_balance::text,
              rs.book_opening_balance::text, rs.book_closing_balance::text,
              rs.adjusted_statement_balance::text, rs.adjusted_book_balance::text,
              rs.variance_amount::text, rs.statement_source, rs.statement_reference,
              rs.statement_import_sha256, rs.status, rs.version, rs.notes, rs.exception_reason,
              rs.approval_request_id, rs.reopen_approval_request_id, rs.reopen_reason,
              rs.created_by, rs.submitted_by, rs.approved_by, rs.completed_by, rs.reopened_by,
              rs.submitted_at, rs.approved_at, rs.completed_at, rs.reopened_at,
              rs.created_at, rs.updated_at
       FROM reconciliation_sessions rs
       INNER JOIN financial_accounts fa ON fa.id = rs.financial_account_id
       WHERE rs.id = $1`,
      [sessionId],
    );
    const session = res.rows[0];
    if (!session) {
      throw new AppError(404, 'RECON_SESSION_NOT_FOUND', 'Reconciliation session not found.');
    }

    const summary = await computeAuthoritativeSummaryTx(client, session);

    // Explicitly omit binary content_bytes from normal session detail responses.
    const attachmentsRes = await client.query<{
      id: string;
      original_filename: string;
      mime_type: string;
      file_size_bytes: number;
      checksum_sha256: string;
      description: string | null;
      uploaded_by: string;
      archived_at: Date | null;
      created_at: Date;
    }>(
      `SELECT id, original_filename, mime_type, file_size_bytes, checksum_sha256,
              description, uploaded_by, archived_at, created_at
       FROM reconciliation_statement_attachments
       WHERE session_id = $1 AND archived_at IS NULL
       ORDER BY created_at DESC`,
      [sessionId],
    );

    const itemsRes = await client.query<{
      id: string;
      statement_date: Date | string;
      description: string;
      external_reference: string | null;
      signed_amount: string;
      running_balance: string | null;
      import_row_number: number | null;
      entry_source: string;
      attachment_id: string | null;
      occurrence_index: number;
      duplicate_fingerprint: string;
      match_status: ReconciliationStatementItemStatus;
      notes: string | null;
      active_match_id: string | null;
      matched_tx_id: string | null;
      created_at: Date;
    }>(
      `SELECT si.id, si.statement_date, si.description, si.external_reference,
              si.signed_amount::text, si.running_balance::text, si.import_row_number,
              si.entry_source, si.attachment_id, si.occurrence_index,
              si.duplicate_fingerprint, si.match_status, si.notes,
              rm.id AS active_match_id, rm.account_transaction_id AS matched_tx_id,
              si.created_at
       FROM reconciliation_statement_items si
       LEFT JOIN reconciliation_matches rm
         ON rm.statement_item_id = si.id AND rm.status = 'active'
       WHERE si.session_id = $1
       ORDER BY si.statement_date ASC, si.import_row_number ASC NULLS LAST, si.created_at ASC`,
      [sessionId],
    );

    const adjustmentsRes = await client.query<{
      id: string;
      statement_item_id: string | null;
      adjustment_type: ReconciliationAdjustmentType;
      direction: ReconciliationAdjustmentDirection;
      amount: string;
      signed_amount: string;
      counterpart_ledger_account_id: string;
      counterpart_code: string;
      counterpart_name: string;
      adjustment_date: Date | string;
      description: string;
      status: ReconciliationAdjustmentStatus;
      approval_request_id: string;
      journal_entry_id: string | null;
      account_transaction_id: string | null;
      requested_by: string;
      approved_by: string | null;
      requested_at: Date;
      approved_at: Date | null;
      posted_at: Date | null;
    }>(
      `SELECT ra.id, ra.statement_item_id, ra.adjustment_type, ra.direction,
              ra.amount::text, ra.signed_amount::text, ra.counterpart_ledger_account_id,
              la.code AS counterpart_code, la.name AS counterpart_name,
              ra.adjustment_date, ra.description, ra.status, ra.approval_request_id,
              ra.journal_entry_id, ra.account_transaction_id,
              ra.requested_by, ra.approved_by, ra.requested_at, ra.approved_at, ra.posted_at
       FROM reconciliation_adjustments ra
       INNER JOIN ledger_accounts la ON la.id = ra.counterpart_ledger_account_id
       WHERE ra.session_id = $1
       ORDER BY ra.created_at DESC`,
      [sessionId],
    );

    return {
      session: mapSessionRow(session),
      summary,
      attachments: attachmentsRes.rows.map((a) => ({
        id: a.id,
        originalFilename: a.original_filename,
        mimeType: a.mime_type,
        fileSizeBytes: a.file_size_bytes,
        checksumSha256: a.checksum_sha256,
        description: a.description,
        uploadedBy: a.uploaded_by,
        createdAt: isoTs(a.created_at),
      })),
      statementItems: itemsRes.rows.map((i) => ({
        id: i.id,
        statementDate: dateStr(i.statement_date),
        description: i.description,
        externalReference: i.external_reference,
        signedAmount: i.signed_amount,
        runningBalance: i.running_balance,
        importRowNumber: i.import_row_number,
        entrySource: i.entry_source,
        attachmentId: i.attachment_id,
        occurrenceIndex: i.occurrence_index,
        duplicateFingerprint: i.duplicate_fingerprint,
        matchStatus: i.match_status,
        notes: i.notes,
        activeMatchId: i.active_match_id,
        matchedAccountTransactionId: i.matched_tx_id,
        createdAt: isoTs(i.created_at),
      })),
      adjustments: adjustmentsRes.rows.map((a) => ({
        id: a.id,
        statementItemId: a.statement_item_id,
        adjustmentType: a.adjustment_type,
        direction: a.direction,
        amount: a.amount,
        signedAmount: a.signed_amount,
        counterpartLedgerAccountId: a.counterpart_ledger_account_id,
        counterpartCode: a.counterpart_code,
        counterpartName: a.counterpart_name,
        adjustmentDate: dateStr(a.adjustment_date),
        description: a.description,
        status: a.status,
        approvalRequestId: a.approval_request_id,
        journalEntryId: a.journal_entry_id,
        accountTransactionId: a.account_transaction_id,
        requestedBy: a.requested_by,
        approvedBy: a.approved_by,
        requestedAt: isoTs(a.requested_at),
        approvedAt: isoTs(a.approved_at),
        postedAt: isoTs(a.posted_at),
      })),
    };
  });
}

export async function updateReconciliationSession(
  sessionId: string,
  input: {
    statementOpeningBalance?: string;
    statementClosingBalance?: string;
    statementReference?: string | null;
    notes?: string | null;
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const session = await lockSessionRowTx(client, sessionId);
    assertReconciliationSessionEditable(session.status, 'update statement balances');

    const sets: string[] = [];
    const params: unknown[] = [sessionId];

    if (input.statementOpeningBalance !== undefined) {
      params.push(fromMinorUnits(toMinorUnits(input.statementOpeningBalance)));
      sets.push(`statement_opening_balance = $${params.length}::numeric`);
    }
    if (input.statementClosingBalance !== undefined) {
      params.push(fromMinorUnits(toMinorUnits(input.statementClosingBalance)));
      sets.push(`statement_closing_balance = $${params.length}::numeric`);
    }
    if (input.statementReference !== undefined) {
      params.push(input.statementReference);
      sets.push(`statement_reference = $${params.length}`);
    }
    if (input.notes !== undefined) {
      params.push(input.notes);
      sets.push(`notes = $${params.length}`);
    }

    if (sets.length > 0) {
      await client.query(`UPDATE reconciliation_sessions SET ${sets.join(', ')} WHERE id = $1`, params);
    }

    const updated = await lockSessionRowTx(client, sessionId);
    const summary = await computeAuthoritativeSummaryTx(client, updated);
    await persistCalculatedBalancesTx(client, updated, summary);

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'reconciliation_session_updated',
      targetType: 'reconciliation_session',
      targetId: sessionId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { updatedFields: Object.keys(input) },
    });

    return { id: sessionId, summary };
  });
}

export async function cancelReconciliationSession(
  sessionId: string,
  reason: string,
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const session = await lockSessionRowTx(client, sessionId);
    assertReconciliationSessionTransition(session.status, 'cancelled');

    const postedAdjRes = await client.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM reconciliation_adjustments WHERE session_id = $1 AND status = 'posted'`,
      [sessionId],
    );
    if ((postedAdjRes.rows[0]?.cnt ?? 0) > 0) {
      throw new AppError(
        409,
        'RECON_HAS_POSTED_ADJUSTMENTS',
        'Cannot cancel a reconciliation session that already has posted adjustments.',
      );
    }

    await client.query(
      `UPDATE reconciliation_sessions
       SET status = 'cancelled', notes = CASE WHEN notes IS NULL THEN $2 ELSE notes || E'\n[Cancelled] ' || $2 END
       WHERE id = $1`,
      [sessionId, reason],
    );

    // Cancel any pending adjustments and approval requests belonging strictly to this session.
    await client.query(
      `UPDATE reconciliation_adjustments SET status = 'cancelled' WHERE session_id = $1 AND status = 'pending_approval'`,
      [sessionId],
    );
    await client.query(
      `UPDATE finance_approval_requests
       SET status = 'cancelled', decision_reason = COALESCE(decision_reason, $2), updated_at = NOW()
       WHERE target_type IN ('reconciliation_session', 'reconciliation_adjustment')
         AND status = 'pending'
         AND (
           target_id = $1
           OR target_id IN (SELECT id FROM reconciliation_adjustments WHERE session_id = $1)
         )`,
      [sessionId, reason],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'reconciliation_session_cancelled',
      targetType: 'reconciliation_session',
      targetId: sessionId,
      severity: 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { sessionNumber: session.session_number, reason },
    });
  });
}

// =============================================================================
// 2. STATEMENT ATTACHMENTS (MAX 8 MB, NO content_bytes IN LIST/DETAIL)
// =============================================================================

export async function uploadReconciliationAttachment(
  sessionId: string,
  input: {
    originalFilename: string;
    mimeType: string;
    contentBase64: string;
    description: string | null;
  },
  meta: FinanceMeta,
) {
  const validated = validateReconciliationAttachment({
    contentBase64: input.contentBase64,
    declaredMimeType: input.mimeType,
    originalFilename: input.originalFilename,
  });

  return withTransaction(async (client) => {
    const session = await lockSessionRowTx(client, sessionId);
    assertReconciliationSessionEditable(session.status, 'upload statement evidence');

    const ins = await client.query<{ id: string }>(
      `INSERT INTO reconciliation_statement_attachments (
         session_id, original_filename, mime_type, file_size_bytes,
         content_bytes, checksum_sha256, description, uploaded_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id`,
      [
        sessionId,
        validated.safeFilename,
        validated.mimeType,
        validated.bytes.length,
        validated.bytes,
        validated.checksumSha256,
        input.description,
        meta.actorUserId,
      ],
    );
    const attachmentId = ins.rows[0]!.id;

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'reconciliation_attachment_uploaded',
      targetType: 'reconciliation_statement_attachment',
      targetId: attachmentId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        sessionId,
        originalFilename: validated.safeFilename,
        mimeType: validated.mimeType,
        fileSizeBytes: validated.bytes.length,
        checksumSha256: validated.checksumSha256,
      },
    });

    return {
      id: attachmentId,
      sessionId,
      originalFilename: validated.safeFilename,
      mimeType: validated.mimeType,
      fileSizeBytes: validated.bytes.length,
      checksumSha256: validated.checksumSha256,
    };
  });
}

export async function downloadReconciliationAttachment(
  sessionId: string,
  attachmentId: string,
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const res = await client.query<{
      id: string;
      original_filename: string;
      mime_type: string;
      file_size_bytes: number;
      content_bytes: Buffer;
      checksum_sha256: string;
    }>(
      `SELECT id, original_filename, mime_type, file_size_bytes, content_bytes, checksum_sha256
       FROM reconciliation_statement_attachments
       WHERE id = $2 AND session_id = $1 AND archived_at IS NULL`,
      [sessionId, attachmentId],
    );
    const row = res.rows[0];
    if (!row) {
      throw new AppError(404, 'RECON_ATTACHMENT_NOT_FOUND', 'Statement attachment not found.');
    }

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'reconciliation_attachment_downloaded',
      targetType: 'reconciliation_statement_attachment',
      targetId: attachmentId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        sessionId,
        originalFilename: row.original_filename,
        checksumSha256: row.checksum_sha256,
      },
    });

    return {
      originalFilename: row.original_filename,
      mimeType: row.mime_type,
      fileSizeBytes: row.file_size_bytes,
      contentBytes: row.content_bytes,
    };
  });
}

export async function archiveReconciliationAttachment(
  sessionId: string,
  attachmentId: string,
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const session = await lockSessionRowTx(client, sessionId);
    assertReconciliationSessionEditable(session.status, 'archive statement evidence');

    const res = await client.query<{ id: string }>(
      `UPDATE reconciliation_statement_attachments
       SET archived_at = NOW()
       WHERE id = $2 AND session_id = $1 AND archived_at IS NULL
       RETURNING id`,
      [sessionId, attachmentId],
    );
    if (!res.rows[0]) {
      throw new AppError(404, 'RECON_ATTACHMENT_NOT_FOUND', 'Statement attachment not found or already archived.');
    }

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'reconciliation_attachment_archived',
      targetType: 'reconciliation_statement_attachment',
      targetId: attachmentId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { sessionId },
    });
  });
}

// =============================================================================
// 3. STATEMENT ITEMS (MANUAL ENTRY & CSV DRY-RUN PREVIEW / ALL-OR-NOTHING IMPORT)
// =============================================================================

export async function addManualStatementItem(
  sessionId: string,
  input: {
    statementDate: string;
    description: string;
    externalReference: string | null;
    signedAmount: string;
    runningBalance: string | null;
    notes: string | null;
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const session = await lockSessionRowTx(client, sessionId);
    assertReconciliationSessionEditable(session.status, 'add statement items');

    const startDate = dateStr(session.period_start_date);
    const endDate = dateStr(session.period_end_date);
    if (input.statementDate < startDate || input.statementDate > endDate) {
      throw new AppError(
        400,
        'STATEMENT_DATE_OUT_OF_PERIOD',
        `Statement item date (${input.statementDate}) must fall within session period ${startDate} to ${endDate}.`,
      );
    }

    const formattedAmount = fromMinorUnits(toMinorUnits(input.signedAmount));
    const formattedRunning =
      input.runningBalance !== null ? fromMinorUnits(toMinorUnits(input.runningBalance)) : null;

    // Count existing items with matching base key so genuine repeated entries get occurrence_index + 1.
    const existingRes = await client.query<{
      statement_date: Date | string;
      signed_amount: string;
      description: string;
      external_reference: string | null;
      occurrence_index: number;
    }>(
      `SELECT statement_date, signed_amount::text, description, external_reference, occurrence_index
       FROM reconciliation_statement_items
       WHERE session_id = $1 AND statement_date = $2::date AND signed_amount = $3::numeric`,
      [sessionId, input.statementDate, formattedAmount],
    );

    const targetKey = buildFingerprintBaseKey({
      statementDate: input.statementDate,
      signedAmount: formattedAmount,
      description: input.description,
      externalReference: input.externalReference,
    });

    let maxOcc = 0;
    for (const r of existingRes.rows) {
      const k = buildFingerprintBaseKey({
        statementDate: dateStr(r.statement_date),
        signedAmount: r.signed_amount,
        description: r.description,
        externalReference: r.external_reference,
      });
      if (k === targetKey && r.occurrence_index > maxOcc) {
        maxOcc = r.occurrence_index;
      }
    }
    const occurrenceIndex = maxOcc + 1;
    const fingerprint = computeStatementItemFingerprint({
      sessionId,
      statementDate: input.statementDate,
      signedAmount: formattedAmount,
      description: input.description,
      externalReference: input.externalReference,
      occurrenceIndex,
    });

    const ins = await client.query<{ id: string }>(
      `INSERT INTO reconciliation_statement_items (
         session_id, statement_date, description, external_reference,
         signed_amount, running_balance, entry_source, occurrence_index,
         duplicate_fingerprint, raw_source_json, match_status, notes, created_by
       ) VALUES ($1, $2::date, $3, $4, $5::numeric, $6::numeric, 'manual', $7, $8, '{}'::jsonb, 'unmatched', $9, $10)
       RETURNING id`,
      [
        sessionId,
        input.statementDate,
        input.description,
        input.externalReference,
        formattedAmount,
        formattedRunning,
        occurrenceIndex,
        fingerprint,
        input.notes,
        meta.actorUserId,
      ],
    );

    const nextSource: ReconciliationStatementSource =
      session.statement_source === 'csv_import' ? 'mixed' : session.statement_source;
    if (nextSource !== session.statement_source) {
      await client.query(`UPDATE reconciliation_sessions SET statement_source = $2 WHERE id = $1`, [
        sessionId,
        nextSource,
      ]);
    }

    const itemId = ins.rows[0]!.id;
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'reconciliation_statement_item_added',
      targetType: 'reconciliation_statement_item',
      targetId: itemId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        sessionId,
        statementDate: input.statementDate,
        signedAmount: formattedAmount,
        occurrenceIndex,
      },
    });

    return { id: itemId, occurrenceIndex, duplicateFingerprint: fingerprint };
  });
}

async function loadExistingFingerprints(
  client: PoolClient,
  sessionId: string,
): Promise<Set<string>> {
  const res = await client.query<{ duplicate_fingerprint: string }>(
    `SELECT duplicate_fingerprint FROM reconciliation_statement_items WHERE session_id = $1`,
    [sessionId],
  );
  return new Set(res.rows.map((r) => r.duplicate_fingerprint));
}

export async function previewStatementCsv(
  sessionId: string,
  input: {
    csvContent: string;
    originalFilename: string | null;
    columnMapping?: CsvColumnMapping;
  },
) {
  return withTransaction(async (client) => {
    const session = await lockSessionRowTx(client, sessionId);
    const parsed = parseBankStatementCsv({
      csvContent: input.csvContent,
      sessionId,
      periodStartDate: dateStr(session.period_start_date),
      periodEndDate: dateStr(session.period_end_date),
      columnMapping: input.columnMapping,
    });

    const existingFingerprints = await loadExistingFingerprints(client, sessionId);
    const duplicateRows = parsed.validRows
      .filter((r) => r.duplicateFingerprint && existingFingerprints.has(r.duplicateFingerprint))
      .map((r) => ({
        rowNumber: r.rowNumber,
        statementDate: r.statementDate,
        description: r.description,
        signedAmount: r.signedAmount,
        occurrenceIndex: r.occurrenceIndex,
      }));

    const isSameFileAsPrevious =
      Boolean(session.statement_import_sha256) &&
      session.statement_import_sha256 === parsed.csvSha256;

    return {
      sessionId,
      csvSha256: parsed.csvSha256,
      isSameFileAsPrevious,
      headers: parsed.headers,
      resolvedMapping: parsed.resolvedMapping,
      totalDataRows: parsed.totalDataRows,
      validRowCount: parsed.validRows.length,
      errorCount: parsed.rowErrors.length,
      duplicateRowCount: duplicateRows.length,
      canImport: parsed.rowErrors.length === 0 && parsed.validRows.length > 0,
      rowErrors: parsed.rowErrors,
      duplicateRows,
      sampleRows: parsed.validRows.slice(0, 20).map((r) => ({
        rowNumber: r.rowNumber,
        statementDate: r.statementDate,
        description: r.description,
        externalReference: r.externalReference,
        signedAmount: r.signedAmount,
        runningBalance: r.runningBalance,
        occurrenceIndex: r.occurrenceIndex,
        isDuplicate: Boolean(r.duplicateFingerprint && existingFingerprints.has(r.duplicateFingerprint)),
      })),
    };
  });
}

export async function importStatementCsv(
  sessionId: string,
  input: {
    csvContent: string;
    originalFilename: string | null;
    attachmentId: string | null;
    columnMapping?: CsvColumnMapping;
    saveAsAttachment: boolean;
    allowDuplicateFile: boolean;
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const session = await lockSessionRowTx(client, sessionId);
    assertReconciliationSessionEditable(session.status, 'import statement CSV');

    const parsed = parseBankStatementCsv({
      csvContent: input.csvContent,
      sessionId,
      periodStartDate: dateStr(session.period_start_date),
      periodEndDate: dateStr(session.period_end_date),
      columnMapping: input.columnMapping,
    });

    if (parsed.rowErrors.length > 0) {
      throw new AppError(
        400,
        'CSV_VALIDATION_FAILED',
        `CSV import rejected: ${parsed.rowErrors.length} row(s) contain validation errors. Fix all errors and retry.`,
        {
          details: parsed.rowErrors.map((e) => ({
            field: `row:${e.rowNumber}:${e.field}`,
            message: e.message,
          })),
        },
      );
    }
    if (parsed.validRows.length === 0) {
      throw new AppError(400, 'EMPTY_CSV', 'No valid transaction rows found in CSV.');
    }

    if (
      !input.allowDuplicateFile &&
      session.statement_import_sha256 &&
      session.statement_import_sha256 === parsed.csvSha256
    ) {
      throw new AppError(
        409,
        'DUPLICATE_CSV_FILE',
        'This exact CSV statement file has already been imported into this reconciliation session.',
      );
    }

    const existingFingerprints = await loadExistingFingerprints(client, sessionId);
    const duplicateRows = parsed.validRows.filter(
      (r) => r.duplicateFingerprint && existingFingerprints.has(r.duplicateFingerprint),
    );
    if (duplicateRows.length > 0) {
      throw new AppError(
        409,
        'DUPLICATE_STATEMENT_ITEMS',
        `CSV import rejected: ${duplicateRows.length} row(s) duplicate statement lines already present in this session.`,
        {
          details: duplicateRows.map((r) => ({
            field: `row:${r.rowNumber}`,
            message: `Duplicate of existing statement item (${r.statementDate} ${r.signedAmount} occ#${r.occurrenceIndex}: ${r.description}).`,
          })),
        },
      );
    }

    let attachmentId = input.attachmentId;
    if (attachmentId) {
      const attCheck = await client.query<{ id: string }>(
        `SELECT id FROM reconciliation_statement_attachments WHERE id = $2 AND session_id = $1 AND archived_at IS NULL`,
        [sessionId, attachmentId],
      );
      if (!attCheck.rows[0]) {
        throw new AppError(
          400,
          'INVALID_ATTACHMENT_REF',
          'Referenced statement attachment does not exist in this session.',
        );
      }
    } else if (input.saveAsAttachment) {
      const csvBytes = Buffer.from(input.csvContent, 'utf8');
      const rawName = input.originalFilename?.trim() || `statement-${session.session_number}.csv`;
      const filename = rawName.toLowerCase().endsWith('.csv') ? rawName : `${rawName}.csv`;
      const attCheck = validateReconciliationAttachment({
        contentBase64: csvBytes.toString('base64'),
        declaredMimeType: 'text/csv',
        originalFilename: filename,
      });
      const attIns = await client.query<{ id: string }>(
        `INSERT INTO reconciliation_statement_attachments (
           session_id, original_filename, mime_type, file_size_bytes,
           content_bytes, checksum_sha256, description, uploaded_by
         ) VALUES ($1, $2, 'text/csv', $3, $4, $5, 'Imported CSV bank statement', $6)
         RETURNING id`,
        [
          sessionId,
          attCheck.safeFilename,
          attCheck.bytes.length,
          attCheck.bytes,
          attCheck.checksumSha256,
          meta.actorUserId,
        ],
      );
      attachmentId = attIns.rows[0]!.id;
    }

    const rowOffsetRes = await client.query<{ max_row: number }>(
      `SELECT COALESCE(MAX(import_row_number), 0)::int AS max_row
       FROM reconciliation_statement_items
       WHERE session_id = $1`,
      [sessionId],
    );
    const rowOffset = rowOffsetRes.rows[0]?.max_row ?? 0;

    // All-or-nothing insert inside the single transaction.
    for (const row of parsed.validRows) {
      await client.query(
        `INSERT INTO reconciliation_statement_items (
           session_id, statement_date, description, external_reference,
           signed_amount, running_balance, import_row_number, entry_source,
           attachment_id, occurrence_index, duplicate_fingerprint,
           raw_source_json, match_status, created_by
         ) VALUES ($1, $2::date, $3, $4, $5::numeric, $6::numeric, $7, 'csv_import', $8, $9, $10, $11::jsonb, 'unmatched', $12)`,
        [
          sessionId,
          row.statementDate,
          row.description,
          row.externalReference,
          row.signedAmount,
          row.runningBalance,
          rowOffset + row.rowNumber,
          attachmentId,
          row.occurrenceIndex,
          row.duplicateFingerprint ?? computeReconSha256Hex(`${sessionId}:${row.rowNumber}`),
          JSON.stringify(row.rawSource),
          meta.actorUserId,
        ],
      );
    }

    const manualCountRes = await client.query<{ cnt: number }>(
      `SELECT COUNT(*)::int AS cnt FROM reconciliation_statement_items WHERE session_id = $1 AND entry_source = 'manual'`,
      [sessionId],
    );
    const nextSource: ReconciliationStatementSource =
      (manualCountRes.rows[0]?.cnt ?? 0) > 0 ? 'mixed' : 'csv_import';

    await client.query(
      `UPDATE reconciliation_sessions
       SET statement_source = $2, statement_import_sha256 = $3
       WHERE id = $1`,
      [sessionId, nextSource, parsed.csvSha256],
    );

    const updatedSession = await lockSessionRowTx(client, sessionId);
    const summary = await computeAuthoritativeSummaryTx(client, updatedSession);
    await persistCalculatedBalancesTx(client, updatedSession, summary);

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'reconciliation_csv_imported',
      targetType: 'reconciliation_session',
      targetId: sessionId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        sessionNumber: session.session_number,
        importedCount: parsed.validRows.length,
        csvSha256: parsed.csvSha256,
        attachmentId,
      },
    });

    return {
      sessionId,
      importedCount: parsed.validRows.length,
      csvSha256: parsed.csvSha256,
      attachmentId,
      summary,
    };
  });
}

// =============================================================================
// 4. MATCHING CANDIDATES, STRICT 1-TO-1 MATCH & UNMATCH
// =============================================================================

export async function listReconciliationCandidates(
  sessionId: string,
  filters: {
    statementItemId?: string;
    from?: string;
    to?: string;
    search?: string;
    includeOutsidePeriod?: boolean;
    page: number;
    pageSize: number;
  },
) {
  const sessionRes = await query<SessionRow>(
    `SELECT rs.id, rs.session_number, rs.financial_account_id,
            fa.code AS account_code, fa.name AS account_name, fa.account_type,
            fa.ledger_account_id AS account_ledger_account_id, fa.allow_negative_balance,
            rs.period_start_date, rs.period_end_date, rs.currency_code,
            rs.statement_opening_balance::text, rs.statement_closing_balance::text,
            rs.book_opening_balance::text, rs.book_closing_balance::text,
            rs.adjusted_statement_balance::text, rs.adjusted_book_balance::text,
            rs.variance_amount::text, rs.statement_source, rs.statement_reference,
            rs.statement_import_sha256, rs.status, rs.version, rs.notes, rs.exception_reason,
            rs.approval_request_id, rs.reopen_approval_request_id, rs.reopen_reason,
            rs.created_by, rs.submitted_by, rs.approved_by, rs.completed_by, rs.reopened_by,
            rs.submitted_at, rs.approved_at, rs.completed_at, rs.reopened_at,
            rs.created_at, rs.updated_at
     FROM reconciliation_sessions rs
     INNER JOIN financial_accounts fa ON fa.id = rs.financial_account_id
     WHERE rs.id = $1`,
    [sessionId],
  );
  const session = sessionRes.rows[0];
  if (!session) {
    throw new AppError(404, 'RECON_SESSION_NOT_FOUND', 'Reconciliation session not found.');
  }

  let stmtItem: { statementDate: string; signedAmount: string; externalReference: string | null } | null = null;
  if (filters.statementItemId) {
    const stmtRes = await query<{
      statement_date: Date | string;
      signed_amount: string;
      external_reference: string | null;
    }>(
      `SELECT statement_date, signed_amount::text, external_reference
       FROM reconciliation_statement_items
       WHERE id = $2 AND session_id = $1`,
      [sessionId, filters.statementItemId],
    );
    if (!stmtRes.rows[0]) {
      throw new AppError(404, 'STATEMENT_ITEM_NOT_FOUND', 'Statement item not found in this session.');
    }
    stmtItem = {
      statementDate: dateStr(stmtRes.rows[0].statement_date),
      signedAmount: stmtRes.rows[0].signed_amount,
      externalReference: stmtRes.rows[0].external_reference,
    };
  }

  const clauses: string[] = [
    `ft.financial_account_id = $1`,
    `NOT EXISTS (SELECT 1 FROM reconciliation_matches rm WHERE rm.account_transaction_id = ft.id AND rm.status = 'active')`,
  ];
  const params: unknown[] = [session.financial_account_id];

  const fromDate = filters.from ?? (!filters.includeOutsidePeriod ? dateStr(session.period_start_date) : undefined);
  const toDate = filters.to ?? (!filters.includeOutsidePeriod ? dateStr(session.period_end_date) : undefined);

  if (fromDate) {
    params.push(fromDate);
    clauses.push(`ft.transaction_date >= $${params.length}::date`);
  }
  if (toDate) {
    params.push(toDate);
    clauses.push(`ft.transaction_date <= $${params.length}::date`);
  }
  if (filters.search) {
    params.push(`%${filters.search}%`);
    clauses.push(`(ft.description ILIKE $${params.length} OR COALESCE(ft.external_reference, '') ILIKE $${params.length})`);
  }

  const whereSql = `WHERE ${clauses.join(' AND ')}`;
  const countRes = await query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM financial_account_transactions ft ${whereSql}`,
    params,
  );
  const total = countRes.rows[0]?.total ?? 0;

  const limitParam = params.length + 1;
  const offsetParam = params.length + 2;
  const rowsRes = await query<{
    id: string;
    transaction_date: Date | string;
    amount: string;
    source_type: string;
    source_id: string;
    journal_entry_id: string | null;
    external_reference: string | null;
    description: string;
    created_at: Date;
  }>(
    `SELECT ft.id, ft.transaction_date, ft.amount::text, ft.source_type, ft.source_id,
            ft.journal_entry_id, ft.external_reference, ft.description, ft.created_at
     FROM financial_account_transactions ft
     ${whereSql}
     ORDER BY ft.transaction_date ASC, ft.created_at ASC
     LIMIT $${limitParam} OFFSET $${offsetParam}`,
    [...params, filters.pageSize, (filters.page - 1) * filters.pageSize],
  );

  const items = rowsRes.rows.map((r) => {
    const tx = {
      id: r.id,
      transactionDate: dateStr(r.transaction_date),
      amount: r.amount,
      sourceType: r.source_type,
      sourceId: r.source_id,
      journalEntryId: r.journal_entry_id,
      externalReference: r.external_reference,
      description: r.description,
      createdAt: isoTs(r.created_at),
    };
    return stmtItem
      ? { ...tx, suggestion: scoreMatchCandidate(stmtItem, tx) }
      : { ...tx, suggestion: null };
  });

  if (stmtItem) {
    items.sort((a, b) => (b.suggestion?.score ?? 0) - (a.suggestion?.score ?? 0));
  }

  return {
    total,
    page: filters.page,
    pageSize: filters.pageSize,
    items,
  };
}

export async function matchStatementItemToBookTx(
  sessionId: string,
  input: {
    statementItemId: string;
    accountTransactionId: string;
    matchMethod: ReconciliationMatchMethod;
    matchReason: string | null;
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const session = await lockSessionRowTx(client, sessionId);

    const stmtRes = await client.query<{
      id: string;
      session_id: string;
      signed_amount: string;
      match_status: string;
    }>(
      `SELECT id, session_id, signed_amount::text, match_status
       FROM reconciliation_statement_items
       WHERE id = $1
       FOR UPDATE`,
      [input.statementItemId],
    );
    const stmtItem = stmtRes.rows[0];
    if (!stmtItem) {
      throw new AppError(404, 'STATEMENT_ITEM_NOT_FOUND', 'Statement item not found.');
    }

    const txRes = await client.query<{
      id: string;
      financial_account_id: string;
      amount: string;
    }>(
      `SELECT id, financial_account_id, amount::text
       FROM financial_account_transactions
       WHERE id = $1
       FOR UPDATE`,
      [input.accountTransactionId],
    );
    const bookTx = txRes.rows[0];
    if (!bookTx) {
      throw new AppError(404, 'ACCOUNT_TRANSACTION_NOT_FOUND', 'Financial account transaction not found.');
    }

    const activeStmtRes = await client.query<{ id: string }>(
      `SELECT id FROM reconciliation_matches WHERE statement_item_id = $1 AND status = 'active' LIMIT 1`,
      [stmtItem.id],
    );
    const activeTxRes = await client.query<{ id: string }>(
      `SELECT id FROM reconciliation_matches WHERE account_transaction_id = $1 AND status = 'active' LIMIT 1`,
      [bookTx.id],
    );

    assertCanMatchStatementToBookTx({
      sessionId,
      sessionStatus: session.status,
      sessionFinancialAccountId: session.financial_account_id,
      statementItemSessionId: stmtItem.session_id,
      statementItemSignedAmount: stmtItem.signed_amount,
      statementItemMatchStatus: stmtItem.match_status,
      bookTxFinancialAccountId: bookTx.financial_account_id,
      bookTxSignedAmount: bookTx.amount,
      statementHasActiveMatch: Boolean(activeStmtRes.rows[0]),
      bookTxHasActiveMatch: Boolean(activeTxRes.rows[0]),
    });

    const ins = await client.query<{ id: string }>(
      `INSERT INTO reconciliation_matches (
         session_id, statement_item_id, financial_account_id,
         account_transaction_id, match_method, status, match_reason, matched_by
       ) VALUES ($1, $2, $3, $4, $5, 'active', $6, $7)
       RETURNING id`,
      [
        sessionId,
        stmtItem.id,
        session.financial_account_id,
        bookTx.id,
        input.matchMethod,
        input.matchReason,
        meta.actorUserId,
      ],
    );
    const matchId = ins.rows[0]!.id;

    await client.query(
      `UPDATE reconciliation_statement_items SET match_status = 'matched' WHERE id = $1`,
      [stmtItem.id],
    );

    const summary = await computeAuthoritativeSummaryTx(client, session);
    await persistCalculatedBalancesTx(client, session, summary);

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'reconciliation_item_matched',
      targetType: 'reconciliation_match',
      targetId: matchId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        sessionId,
        statementItemId: stmtItem.id,
        accountTransactionId: bookTx.id,
        matchMethod: input.matchMethod,
        amount: stmtItem.signed_amount,
      },
    });

    return { id: matchId, status: 'active' as const, summary };
  });
}

export async function unmatchReconciliationMatch(
  sessionId: string,
  matchId: string,
  reason: string,
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const session = await lockSessionRowTx(client, sessionId);
    assertReconciliationSessionEditable(session.status, 'unmatch items');

    const matchRes = await client.query<{
      id: string;
      session_id: string;
      statement_item_id: string;
      account_transaction_id: string;
      status: string;
    }>(
      `SELECT id, session_id, statement_item_id, account_transaction_id, status
       FROM reconciliation_matches
       WHERE id = $2 AND session_id = $1
       FOR UPDATE`,
      [sessionId, matchId],
    );
    const match = matchRes.rows[0];
    if (!match) {
      throw new AppError(404, 'RECON_MATCH_NOT_FOUND', 'Reconciliation match not found in this session.');
    }
    if (match.status !== 'active') {
      throw new AppError(409, 'RECON_MATCH_ALREADY_UNMATCHED', 'This match has already been unmatched.');
    }

    await client.query(
      `UPDATE reconciliation_matches
       SET status = 'unmatched', unmatched_by = $2, unmatched_at = NOW(), unmatch_reason = $3
       WHERE id = $1`,
      [matchId, meta.actorUserId, reason],
    );

    await client.query(
      `UPDATE reconciliation_statement_items
       SET match_status = 'unmatched'
       WHERE id = $1`,
      [match.statement_item_id],
    );

    const summary = await computeAuthoritativeSummaryTx(client, session);
    await persistCalculatedBalancesTx(client, session, summary);

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'reconciliation_item_unmatched',
      targetType: 'reconciliation_match',
      targetId: matchId,
      severity: 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        sessionId,
        statementItemId: match.statement_item_id,
        accountTransactionId: match.account_transaction_id,
        reason,
      },
    });

    return { id: matchId, status: 'unmatched' as const, summary };
  });
}

export async function listReconciliationMatchHistory(sessionId: string) {
  const sessionCheck = await query<{ id: string }>(
    `SELECT id FROM reconciliation_sessions WHERE id = $1`,
    [sessionId],
  );
  if (!sessionCheck.rows[0]) {
    throw new AppError(404, 'RECON_SESSION_NOT_FOUND', 'Reconciliation session not found.');
  }

  const res = await query<{
    id: string;
    statement_item_id: string;
    account_transaction_id: string;
    match_method: string;
    status: string;
    match_reason: string | null;
    matched_by: string;
    matched_at: Date;
    unmatched_by: string | null;
    unmatched_at: Date | null;
    unmatch_reason: string | null;
  }>(
    `SELECT id, statement_item_id, account_transaction_id, match_method, status,
            match_reason, matched_by, matched_at, unmatched_by, unmatched_at, unmatch_reason
     FROM reconciliation_matches
     WHERE session_id = $1
     ORDER BY matched_at DESC`,
    [sessionId],
  );

  return {
    items: res.rows.map((r) => ({
      id: r.id,
      statementItemId: r.statement_item_id,
      accountTransactionId: r.account_transaction_id,
      matchMethod: r.match_method,
      status: r.status,
      matchReason: r.match_reason,
      matchedBy: r.matched_by,
      matchedAt: isoTs(r.matched_at),
      unmatchedBy: r.unmatched_by,
      unmatchedAt: isoTs(r.unmatched_at),
      unmatchReason: r.unmatch_reason,
    })),
  };
}

// =============================================================================
// 5. AUTHORITATIVE SUMMARY & RECONCILIATION ADJUSTMENTS
// =============================================================================

export async function getReconciliationSummary(sessionId: string) {
  return withTransaction(async (client) => {
    const res = await client.query<SessionRow>(
      `SELECT rs.id, rs.session_number, rs.financial_account_id,
              fa.code AS account_code, fa.name AS account_name, fa.account_type,
              fa.ledger_account_id AS account_ledger_account_id, fa.allow_negative_balance,
              rs.period_start_date, rs.period_end_date, rs.currency_code,
              rs.statement_opening_balance::text, rs.statement_closing_balance::text,
              rs.book_opening_balance::text, rs.book_closing_balance::text,
              rs.adjusted_statement_balance::text, rs.adjusted_book_balance::text,
              rs.variance_amount::text, rs.statement_source, rs.statement_reference,
              rs.statement_import_sha256, rs.status, rs.version, rs.notes, rs.exception_reason,
              rs.approval_request_id, rs.reopen_approval_request_id, rs.reopen_reason,
              rs.created_by, rs.submitted_by, rs.approved_by, rs.completed_by, rs.reopened_by,
              rs.submitted_at, rs.approved_at, rs.completed_at, rs.reopened_at,
              rs.created_at, rs.updated_at
       FROM reconciliation_sessions rs
       INNER JOIN financial_accounts fa ON fa.id = rs.financial_account_id
       WHERE rs.id = $1`,
      [sessionId],
    );
    const session = res.rows[0];
    if (!session) {
      throw new AppError(404, 'RECON_SESSION_NOT_FOUND', 'Reconciliation session not found.');
    }
    const summary = await computeAuthoritativeSummaryTx(client, session);
    return { sessionId, status: session.status, summary };
  });
}

async function fetchCounterpartLedgerTx(
  client: PoolClient,
  ledgerAccountId: string,
): Promise<{
  id: string;
  code: string;
  name: string;
  accountType: AccountType;
  isActive: boolean;
  isControlAccount: boolean;
}> {
  const res = await client.query<{
    id: string;
    code: string;
    name: string;
    account_type: AccountType;
    is_active: boolean;
    is_control_account: boolean;
  }>(
    `SELECT id, code, name, account_type, is_active, is_control_account
     FROM ledger_accounts
     WHERE id = $1`,
    [ledgerAccountId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError(404, 'LEDGER_ACCOUNT_NOT_FOUND', 'Counterpart ledger account not found.');
  }
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    accountType: row.account_type,
    isActive: row.is_active,
    isControlAccount: row.is_control_account,
  };
}

export async function requestReconciliationAdjustment(
  sessionId: string,
  input: {
    statementItemId: string | null;
    adjustmentType: ReconciliationAdjustmentType;
    direction: ReconciliationAdjustmentDirection;
    amount: string;
    counterpartLedgerAccountId: string;
    adjustmentDate: string;
    description: string;
    idempotencyKey: string | null;
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const session = await lockSessionRowTx(client, sessionId);
    assertReconciliationSessionEditable(session.status, 'request reconciliation adjustments');

    if (input.idempotencyKey) {
      const existing = await client.query<{
        id: string;
        approval_request_id: string;
        status: string;
      }>(
        `SELECT id, approval_request_id, status
         FROM reconciliation_adjustments
         WHERE idempotency_key = $1`,
        [input.idempotencyKey],
      );
      if (existing.rows[0]) {
        return {
          id: existing.rows[0].id,
          approvalRequestId: existing.rows[0].approval_request_id,
          status: existing.rows[0].status,
          alreadyExisted: true,
        };
      }
    }

    if (input.statementItemId) {
      const stmtRes = await client.query<{ id: string; session_id: string; match_status: string }>(
        `SELECT id, session_id, match_status FROM reconciliation_statement_items WHERE id = $1`,
        [input.statementItemId],
      );
      const stmt = stmtRes.rows[0];
      if (!stmt || stmt.session_id !== sessionId) {
        throw new AppError(
          400,
          'INVALID_STATEMENT_ITEM',
          'Linked statement item does not belong to this reconciliation session.',
        );
      }
      if (stmt.match_status === 'matched' || stmt.match_status === 'adjusted') {
        throw new AppError(
          409,
          'STATEMENT_ITEM_ALREADY_RESOLVED',
          `Statement item is already '${stmt.match_status}'.`,
        );
      }
    }

    const counterpart = await fetchCounterpartLedgerTx(client, input.counterpartLedgerAccountId);
    validateAdjustmentAccountingTreatment({
      adjustmentType: input.adjustmentType,
      direction: input.direction,
      accountLedgerAccountId: session.account_ledger_account_id,
      counterpart,
    });

    const formattedAmount = fromMinorUnits(toMinorUnits(input.amount));

    // Create maker/checker approval ticket first (reuses existing finance_approval_requests engine).
    const approval = await createApprovalRequestTx(
      client,
      {
        requestType: 'reconciliation_adjustment',
        targetType: 'reconciliation_session',
        targetId: sessionId,
        amount: formattedAmount,
        reason: input.description,
        payload: {
          sessionId,
          sessionNumber: session.session_number,
          financialAccountId: session.financial_account_id,
          statementItemId: input.statementItemId,
          adjustmentType: input.adjustmentType,
          direction: input.direction,
          amount: formattedAmount,
          counterpartLedgerAccountId: input.counterpartLedgerAccountId,
          counterpartCode: counterpart.code,
          adjustmentDate: input.adjustmentDate,
          description: input.description,
        },
        supersedesRequestId: null,
      },
      meta,
    );

    const ins = await client.query<{ id: string }>(
      `INSERT INTO reconciliation_adjustments (
         session_id, statement_item_id, adjustment_type, direction,
         amount, counterpart_ledger_account_id, adjustment_date, description,
         status, approval_request_id, idempotency_key, requested_by
       ) VALUES ($1, $2, $3, $4, $5::numeric, $6, $7::date, $8, 'pending_approval', $9, $10, $11)
       RETURNING id`,
      [
        sessionId,
        input.statementItemId,
        input.adjustmentType,
        input.direction,
        formattedAmount,
        input.counterpartLedgerAccountId,
        input.adjustmentDate,
        input.description,
        approval.id,
        input.idempotencyKey,
        meta.actorUserId,
      ],
    );
    const adjustmentId = ins.rows[0]!.id;

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'reconciliation_adjustment_requested',
      targetType: 'reconciliation_adjustment',
      targetId: adjustmentId,
      severity: 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        sessionId,
        approvalRequestId: approval.id,
        adjustmentType: input.adjustmentType,
        direction: input.direction,
        amount: formattedAmount,
        counterpartCode: counterpart.code,
      },
    });

    return {
      id: adjustmentId,
      approvalRequestId: approval.id,
      requestNumber: approval.requestNumber,
      status: 'pending_approval' as const,
      alreadyExisted: false,
    };
  });
}

export async function getReconciliationAdjustmentSessionId(adjustmentId: string): Promise<{
  sessionId: string;
  approvalRequestId: string;
}> {
  const res = await query<{ session_id: string; approval_request_id: string }>(
    `SELECT session_id, approval_request_id FROM reconciliation_adjustments WHERE id = $1`,
    [adjustmentId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError(404, 'RECON_ADJUSTMENT_NOT_FOUND', 'Reconciliation adjustment not found.');
  }
  return { sessionId: row.session_id, approvalRequestId: row.approval_request_id };
}

/**
 * Atomic transaction handler executed inside accountingRepository.decideApprovalRequest
 * when a checker approves a 'reconciliation_adjustment' request.
 */
export async function executeReconciliationAdjustmentApprovalTx(
  client: PoolClient,
  reqRow: ApprovalRequestTxRow,
  actor: ActorAuthContext,
  meta: FinanceMeta,
): Promise<Record<string, unknown>> {
  const adjRes = await client.query<{
    id: string;
    session_id: string;
    statement_item_id: string | null;
    adjustment_type: ReconciliationAdjustmentType;
    direction: ReconciliationAdjustmentDirection;
    amount: string;
    counterpart_ledger_account_id: string;
    adjustment_date: Date | string;
    description: string;
    status: ReconciliationAdjustmentStatus;
    requested_by: string;
    journal_entry_id: string | null;
    account_transaction_id: string | null;
  }>(
    `SELECT id, session_id, statement_item_id, adjustment_type, direction,
            amount::text, counterpart_ledger_account_id, adjustment_date, description,
            status, requested_by, journal_entry_id, account_transaction_id
     FROM reconciliation_adjustments
     WHERE approval_request_id = $1
     FOR UPDATE`,
    [reqRow.id],
  );
  const adj = adjRes.rows[0];
  if (!adj) {
    throw new AppError(404, 'RECON_ADJUSTMENT_NOT_FOUND', 'Linked reconciliation adjustment not found.');
  }

  // Idempotent guard if approval execution is retried.
  if (adj.status === 'posted' && adj.journal_entry_id && adj.account_transaction_id) {
    return {
      adjustmentId: adj.id,
      journalEntryId: adj.journal_entry_id,
      accountTransactionId: adj.account_transaction_id,
      alreadyExecuted: true,
    };
  }
  if (adj.status !== 'pending_approval') {
    throw new AppError(
      409,
      'RECON_ADJUSTMENT_NOT_PENDING',
      `Reconciliation adjustment is in status '${adj.status}' and cannot be posted.`,
    );
  }
  if (actor.userId === adj.requested_by) {
    throw new AppError(
      403,
      'SELF_APPROVAL_FORBIDDEN',
      'You cannot approve your own reconciliation adjustment.',
    );
  }

  // Lock session -> financial account deterministically.
  const session = await lockSessionRowTx(client, adj.session_id);
  assertReconciliationSessionEditable(session.status, 'post reconciliation adjustments');

  await client.query(`SELECT id FROM financial_accounts WHERE id = $1 FOR UPDATE`, [
    session.financial_account_id,
  ]);

  const counterpart = await fetchCounterpartLedgerTx(client, adj.counterpart_ledger_account_id);
  validateAdjustmentAccountingTreatment({
    adjustmentType: adj.adjustment_type,
    direction: adj.direction,
    accountLedgerAccountId: session.account_ledger_account_id,
    counterpart,
  });

  const adjMinor = toMinorUnits(adj.amount);
  const signedMinor = adj.direction === 'inflow' ? adjMinor : -adjMinor;

  // Enforce outflow overdraft policy against authoritative SUM(financial_account_transactions.amount).
  if (signedMinor < 0n && !session.allow_negative_balance) {
    const balRes = await client.query<{ balance: string }>(
      `SELECT COALESCE(SUM(amount), 0)::NUMERIC(14,2)::text AS balance
       FROM financial_account_transactions
       WHERE financial_account_id = $1`,
      [session.financial_account_id],
    );
    const currentMinor = toMinorUnits(balRes.rows[0]?.balance ?? '0.00');
    if (currentMinor + signedMinor < 0n) {
      throw new AppError(
        409,
        'INSUFFICIENT_ACCOUNT_BALANCE',
        `Account ${session.account_code} balance (${fromMinorUnits(currentMinor)}) is insufficient for outflow adjustment of ${adj.amount}.`,
      );
    }
  }

  const adjDate = dateStr(adj.adjustment_date);
  const lines = buildReconciliationAdjustmentJournalLines({
    financialAccountId: session.financial_account_id,
    accountLedgerAccountId: session.account_ledger_account_id,
    counterpartLedgerAccountId: adj.counterpart_ledger_account_id,
    direction: adj.direction,
    amount: adj.amount,
    description: adj.description,
  });

  const allowSoftClosedOverride =
    actor.role === 'admin' || actor.permissions.includes('finance.periods.override');

  // IMPORTANT: sourceId MUST be adj.id (NOT session.id) so multiple reconciliation_adj postings
  // within the same session never collide on UNIQUE (financial_account_id, source_type, source_id).
  const je = await postJournalEntryTx(
    client,
    {
      entryDate: adjDate,
      sourceType: 'reconciliation_adj',
      sourceId: adj.id,
      description: `Reconciliation adjustment (${session.session_number}): ${adj.description}`.slice(0, 400),
      lines,
      idempotencyKey: `reconciliation_adj:${adj.id}`,
      approvalRequestId: reqRow.id,
      approvedBy: actor.userId,
      allowControlAccounts: false,
      allowSoftClosedOverride,
    },
    meta,
  );

  const txIns = await client.query<{ id: string }>(
    `INSERT INTO financial_account_transactions (
       financial_account_id, transaction_date, amount, source_type, source_id,
       journal_entry_id, external_reference, description, created_by
     ) VALUES ($1, $2::date, $3::numeric, 'reconciliation_adj', $4, $5, $6, $7, $8)
     RETURNING id`,
    [
      session.financial_account_id,
      adjDate,
      fromMinorUnits(signedMinor),
      adj.id,
      je.id,
      session.session_number,
      adj.description.slice(0, 240),
      actor.userId,
    ],
  );
  const accountTransactionId = txIns.rows[0]!.id;

  await client.query(
    `UPDATE reconciliation_adjustments
     SET status = 'posted',
         approved_by = $2,
         approved_at = NOW(),
         posted_at = NOW(),
         journal_entry_id = $3,
         account_transaction_id = $4
     WHERE id = $1`,
    [adj.id, actor.userId, je.id, accountTransactionId],
  );

  if (adj.statement_item_id) {
    await client.query(
      `UPDATE reconciliation_statement_items
       SET match_status = 'adjusted'
       WHERE id = $1 AND match_status IN ('unmatched', 'timing_difference')`,
      [adj.statement_item_id],
    );
  }

  const summary = await computeAuthoritativeSummaryTx(client, session);
  await persistCalculatedBalancesTx(client, session, summary);

  await writeAuditLog(client, {
    actorUserId: meta.actorUserId,
    eventType: 'reconciliation_adjustment_posted',
    targetType: 'reconciliation_adjustment',
    targetId: adj.id,
    severity: 'warning',
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    metadata: {
      sessionId: session.id,
      sessionNumber: session.session_number,
      journalEntryId: je.id,
      journalEntryNumber: je.entryNumber,
      accountTransactionId,
      direction: adj.direction,
      amount: adj.amount,
    },
  });

  return {
    adjustmentId: adj.id,
    journalEntryId: je.id,
    journalEntryNumber: je.entryNumber,
    accountTransactionId,
  };
}

export async function rejectReconciliationAdjustmentApprovalTx(
  client: PoolClient,
  reqRow: ApprovalRequestTxRow,
  reason: string | null,
  meta: FinanceMeta,
): Promise<void> {
  const res = await client.query<{ id: string; session_id: string }>(
    `UPDATE reconciliation_adjustments
     SET status = 'rejected'
     WHERE approval_request_id = $1 AND status = 'pending_approval'
     RETURNING id, session_id`,
    [reqRow.id],
  );
  if (res.rows[0]) {
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'reconciliation_adjustment_rejected',
      targetType: 'reconciliation_adjustment',
      targetId: res.rows[0].id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { sessionId: res.rows[0].session_id, reason },
    });
  }
}

// =============================================================================
// 6. SUBMIT, APPROVAL, COMPLETION & CONTROLLED REOPENING
// =============================================================================

export async function submitReconciliationSession(
  sessionId: string,
  input: { reason: string | null; supersedesRequestId: string | null },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const session = await lockSessionRowTx(client, sessionId);
    assertReconciliationSessionEditable(session.status, 'submit for review');

    const summary = await computeAuthoritativeSummaryTx(client, session);
    if (!summary.canComplete) {
      throw new AppError(
        409,
        'RECON_NOT_BALANCED',
        'Reconciliation session cannot be submitted until all items are resolved and difference is 0.00.',
        { details: summary.completionBlockers.map((message) => ({ field: 'reconciliation', message })) },
      );
    }

    await persistCalculatedBalancesTx(client, session, summary);

    const approval = await createApprovalRequestTx(
      client,
      {
        requestType: 'reconciliation_completion',
        targetType: 'reconciliation_session',
        targetId: sessionId,
        amount: summary.statementClosingBalance,
        reason: input.reason ?? `Submit reconciliation ${session.session_number} for checker approval.`,
        payload: {
          sessionId,
          sessionNumber: session.session_number,
          financialAccountId: session.financial_account_id,
          periodStartDate: dateStr(session.period_start_date),
          periodEndDate: dateStr(session.period_end_date),
          statementOpeningBalance: summary.statementOpeningBalance,
          statementClosingBalance: summary.statementClosingBalance,
          bookOpeningBalance: summary.bookOpeningBalance,
          bookClosingBalance: summary.bookClosingBalance,
          adjustedStatementBalance: summary.adjustedStatementBalance,
          adjustedBookBalance: summary.adjustedBookBalance,
          unexplainedDifference: summary.unexplainedDifference,
          sessionVersion: session.version,
        },
        supersedesRequestId: input.supersedesRequestId,
      },
      meta,
    );

    await client.query(
      `UPDATE reconciliation_sessions
       SET status = 'in_review',
           submitted_by = $2,
           submitted_at = NOW(),
           approval_request_id = $3
       WHERE id = $1`,
      [sessionId, meta.actorUserId, approval.id],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'reconciliation_session_submitted',
      targetType: 'reconciliation_session',
      targetId: sessionId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        sessionNumber: session.session_number,
        approvalRequestId: approval.id,
        summary,
      },
    });

    return {
      id: sessionId,
      status: 'in_review' as const,
      approvalRequestId: approval.id,
      requestNumber: approval.requestNumber,
      summary,
    };
  });
}

export async function approveReconciliationCompletionTx(
  client: PoolClient,
  reqRow: ApprovalRequestTxRow,
  actor: ActorAuthContext,
  meta: FinanceMeta,
): Promise<Record<string, unknown>> {
  const sessionId = reqRow.target_id;
  if (!sessionId) {
    throw new AppError(400, 'MISSING_SESSION_ID', 'Approval request is missing target session ID.');
  }
  const session = await lockSessionRowTx(client, sessionId);
  if (session.status !== 'in_review') {
    throw new AppError(
      409,
      'RECON_NOT_IN_REVIEW',
      `Only sessions in review can be approved (current status: ${session.status}).`,
    );
  }
  if (actor.userId === session.submitted_by) {
    throw new AppError(
      403,
      'SELF_APPROVAL_FORBIDDEN',
      'You cannot approve a reconciliation session you submitted.',
    );
  }

  // Re-verify live balances under lock so a late transaction cannot sneak past approval.
  const summary = await computeAuthoritativeSummaryTx(client, session);
  if (!summary.canComplete) {
    throw new AppError(
      409,
      'RECON_NOT_BALANCED',
      'Reconciliation session is no longer balanced; return it to draft and resolve differences.',
      { details: summary.completionBlockers.map((message) => ({ field: 'reconciliation', message })) },
    );
  }

  await client.query(
    `UPDATE reconciliation_sessions
     SET status = 'approved',
         approved_by = $2,
         approved_at = NOW(),
         book_opening_balance = $3::numeric,
         book_closing_balance = $4::numeric,
         adjusted_statement_balance = $5::numeric,
         adjusted_book_balance = $6::numeric
     WHERE id = $1`,
    [
      sessionId,
      actor.userId,
      summary.bookOpeningBalance,
      summary.bookClosingBalance,
      summary.adjustedStatementBalance,
      summary.adjustedBookBalance,
    ],
  );

  await writeAuditLog(client, {
    actorUserId: meta.actorUserId,
    eventType: 'reconciliation_session_approved',
    targetType: 'reconciliation_session',
    targetId: sessionId,
    severity: 'warning',
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    metadata: { sessionNumber: session.session_number, summary },
  });

  return { sessionId, status: 'approved', summary };
}

export async function rejectReconciliationCompletionTx(
  client: PoolClient,
  reqRow: ApprovalRequestTxRow,
  reason: string | null,
  meta: FinanceMeta,
): Promise<void> {
  const sessionId = reqRow.target_id;
  if (!sessionId) return;
  const session = await lockSessionRowTx(client, sessionId);
  if (session.status !== 'in_review') return;

  await client.query(
    `UPDATE reconciliation_sessions SET status = 'draft' WHERE id = $1`,
    [sessionId],
  );

  await writeAuditLog(client, {
    actorUserId: meta.actorUserId,
    eventType: 'reconciliation_session_rejected',
    targetType: 'reconciliation_session',
    targetId: sessionId,
    severity: 'info',
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    metadata: { sessionNumber: session.session_number, reason },
  });
}

export async function completeReconciliationSession(
  sessionId: string,
  notes: string | null,
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const session = await lockSessionRowTx(client, sessionId);
    assertReconciliationSessionTransition(session.status, 'completed');

    const summary = await computeAuthoritativeSummaryTx(client, session);
    if (!summary.canComplete) {
      throw new AppError(
        409,
        'RECON_NOT_BALANCED',
        'Reconciliation session cannot be completed because unresolved items or variance remain.',
        { details: summary.completionBlockers.map((message) => ({ field: 'reconciliation', message })) },
      );
    }

    await client.query(
      `UPDATE reconciliation_sessions
       SET status = 'completed',
           completed_by = $2,
           completed_at = NOW(),
           book_opening_balance = $3::numeric,
           book_closing_balance = $4::numeric,
           adjusted_statement_balance = $5::numeric,
           adjusted_book_balance = $6::numeric,
           notes = CASE WHEN $7::text IS NULL THEN notes
                        WHEN notes IS NULL THEN $7::text
                        ELSE notes || E'\n[Completed] ' || $7::text END
       WHERE id = $1`,
      [
        sessionId,
        meta.actorUserId,
        summary.bookOpeningBalance,
        summary.bookClosingBalance,
        summary.adjustedStatementBalance,
        summary.adjustedBookBalance,
        notes,
      ],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'reconciliation_session_completed',
      targetType: 'reconciliation_session',
      targetId: sessionId,
      severity: 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        sessionNumber: session.session_number,
        previousVersion: session.version,
        completedSnapshot: summary,
        notes,
      },
    });

    return { id: sessionId, status: 'completed' as const, summary };
  });
}

export async function requestReconciliationReopen(
  sessionId: string,
  reason: string,
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const session = await lockSessionRowTx(client, sessionId);
    if (session.status !== 'completed') {
      throw new AppError(
        409,
        'RECON_NOT_COMPLETED',
        `Only completed reconciliation sessions can be requested to reopen (current status: ${session.status}).`,
      );
    }

    // Preserve previous completed snapshot permanently in approval payload as well as audit logs.
    const approval = await createApprovalRequestTx(
      client,
      {
        requestType: 'reconciliation_reopen',
        targetType: 'reconciliation_session',
        targetId: sessionId,
        amount: session.statement_closing_balance,
        reason,
        payload: {
          sessionId,
          sessionNumber: session.session_number,
          previousVersion: session.version,
          previousCompletedBy: session.completed_by,
          previousCompletedAt: isoTs(session.completed_at),
          previousStatementOpeningBalance: session.statement_opening_balance,
          previousStatementClosingBalance: session.statement_closing_balance,
          previousBookOpeningBalance: session.book_opening_balance,
          previousBookClosingBalance: session.book_closing_balance,
          previousAdjustedStatementBalance: session.adjusted_statement_balance,
          previousAdjustedBookBalance: session.adjusted_book_balance,
          reopenReason: reason,
        },
        supersedesRequestId: null,
      },
      meta,
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'reconciliation_reopen_requested',
      targetType: 'reconciliation_session',
      targetId: sessionId,
      severity: 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        sessionNumber: session.session_number,
        approvalRequestId: approval.id,
        reason,
      },
    });

    return {
      sessionId,
      approvalRequestId: approval.id,
      requestNumber: approval.requestNumber,
      status: 'pending' as const,
    };
  });
}

export async function executeReconciliationReopenApprovalTx(
  client: PoolClient,
  reqRow: ApprovalRequestTxRow,
  actor: ActorAuthContext,
  meta: FinanceMeta,
): Promise<Record<string, unknown>> {
  const sessionId = reqRow.target_id;
  if (!sessionId) {
    throw new AppError(400, 'MISSING_SESSION_ID', 'Approval request is missing target session ID.');
  }
  const session = await lockSessionRowTx(client, sessionId);
  if (session.status !== 'completed') {
    throw new AppError(
      409,
      'RECON_NOT_COMPLETED',
      `Only completed reconciliation sessions can be reopened (current status: ${session.status}).`,
    );
  }
  if (actor.userId === reqRow.requested_by) {
    throw new AppError(
      403,
      'SELF_APPROVAL_FORBIDDEN',
      'You cannot approve a reopen request you submitted.',
    );
  }

  // Note: migration 017 trigger strictly preserves statement_*, book_*, adjusted_*,
  // completed_by, and completed_at across completed -> reopened transition.
  await client.query(
    `UPDATE reconciliation_sessions
     SET status = 'reopened',
         reopened_by = $2,
         reopened_at = NOW(),
         reopen_approval_request_id = $3,
         reopen_reason = $4
     WHERE id = $1`,
    [sessionId, actor.userId, reqRow.id, reqRow.reason],
  );

  await writeAuditLog(client, {
    actorUserId: meta.actorUserId,
    eventType: 'reconciliation_session_reopened',
    targetType: 'reconciliation_session',
    targetId: sessionId,
    severity: 'warning',
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    metadata: {
      sessionNumber: session.session_number,
      reopenApprovalRequestId: reqRow.id,
      reopenReason: reqRow.reason,
      preservedCompletedSnapshot: {
        version: session.version,
        statementOpeningBalance: session.statement_opening_balance,
        statementClosingBalance: session.statement_closing_balance,
        bookOpeningBalance: session.book_opening_balance,
        bookClosingBalance: session.book_closing_balance,
        adjustedStatementBalance: session.adjusted_statement_balance,
        adjustedBookBalance: session.adjusted_book_balance,
        completedBy: session.completed_by,
        completedAt: isoTs(session.completed_at),
      },
    },
  });

  return { sessionId, status: 'reopened', reopenReason: reqRow.reason };
}

export async function rejectReconciliationReopenApprovalTx(
  client: PoolClient,
  reqRow: ApprovalRequestTxRow,
  reason: string | null,
  meta: FinanceMeta,
): Promise<void> {
  if (!reqRow.target_id) return;
  await writeAuditLog(client, {
    actorUserId: meta.actorUserId,
    eventType: 'reconciliation_reopen_rejected',
    targetType: 'reconciliation_session',
    targetId: reqRow.target_id,
    severity: 'info',
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    metadata: { approvalRequestId: reqRow.id, reason },
  });
}

export async function listReconciliationApprovalHistory(sessionId: string) {
  const sessionCheck = await query<{ id: string }>(
    `SELECT id FROM reconciliation_sessions WHERE id = $1`,
    [sessionId],
  );
  if (!sessionCheck.rows[0]) {
    throw new AppError(404, 'RECON_SESSION_NOT_FOUND', 'Reconciliation session not found.');
  }

  const res = await query<{
    id: string;
    request_number: string;
    request_type: string;
    amount: string | null;
    reason: string;
    status: string;
    requested_by: string;
    requested_at: Date;
    decided_by: string | null;
    decided_at: Date | null;
    decision_reason: string | null;
    executed_at: Date | null;
    execution_result_json: Record<string, unknown> | null;
  }>(
    `SELECT id, request_number, request_type, amount::text, reason, status,
            requested_by, requested_at, decided_by, decided_at, decision_reason,
            executed_at, execution_result_json
     FROM finance_approval_requests
     WHERE target_type = 'reconciliation_session' AND target_id = $1
     ORDER BY requested_at DESC`,
    [sessionId],
  );

  return {
    items: res.rows.map((r) => ({
      id: r.id,
      requestNumber: r.request_number,
      requestType: r.request_type,
      amount: r.amount,
      reason: r.reason,
      status: r.status,
      requestedBy: r.requested_by,
      requestedAt: isoTs(r.requested_at),
      decidedBy: r.decided_by,
      decidedAt: isoTs(r.decided_at),
      decisionReason: r.decision_reason,
      executedAt: isoTs(r.executed_at),
      executionResult: r.execution_result_json,
    })),
  };
}
