import type { PoolClient } from 'pg';
import type {
  ExpenseCategoryStatus,
  ExpenseVoucherStatus,
  PaymentMethod,
} from '../../shared/schemas/finance.ts';
import { query, withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import { buildReversalLines, signedAccountTransactionAmount } from '../lib/financeAccounting.ts';
import {
  MAX_EXPENSE_ATTACHMENT_BYTES,
  assertAccountCanOutflow,
  assertExpenseCategoryLedgerEligible,
  assertVoucherStatusTransition,
  buildExpensePaymentJournalLines,
  computeSha256Hex,
} from '../lib/financeTransfersExpenses.ts';
import { fromMinorUnits, toMinorUnits } from '../lib/money.ts';
import { ALLOWED_DOCUMENT_MIMES, validateUploadedFile } from '../lib/uploadValidation.ts';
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

async function getDerivedAccountBalanceTx(client: PoolClient, accountId: string): Promise<string> {
  const res = await client.query<{ current_balance: string }>(
    `SELECT COALESCE(SUM(amount), 0)::NUMERIC(14,2)::text AS current_balance
     FROM financial_account_transactions
     WHERE financial_account_id = $1`,
    [accountId],
  );
  return res.rows[0]?.current_balance ?? '0.00';
}

// =============================================================================
// 1. EXPENSE CATEGORIES
// =============================================================================

export async function listExpenseCategories(filters: {
  status?: ExpenseCategoryStatus;
  search?: string;
}) {
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filters.status) {
    params.push(filters.status);
    clauses.push(`c.status = $${params.length}`);
  }
  if (filters.search) {
    params.push(`%${filters.search}%`);
    clauses.push(`(c.code ILIKE $${params.length} OR c.name ILIKE $${params.length})`);
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const res = await query<{
    id: string;
    code: string;
    name: string;
    description: string | null;
    ledger_account_id: string;
    ledger_account_code: string;
    ledger_account_name: string;
    status: ExpenseCategoryStatus;
    voucher_count: number;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT c.id, c.code, c.name, c.description,
            c.ledger_account_id, la.code AS ledger_account_code, la.name AS ledger_account_name,
            c.status,
            COUNT(v.id)::int AS voucher_count,
            c.created_at, c.updated_at
     FROM expense_categories c
     INNER JOIN ledger_accounts la ON la.id = c.ledger_account_id
     LEFT JOIN expense_vouchers v ON v.category_id = c.id
     ${whereSql}
     GROUP BY c.id, la.code, la.name
     ORDER BY (c.status = 'inactive') ASC, c.code ASC`,
    params,
  );

  return res.rows.map((r) => ({
    id: r.id,
    code: r.code,
    name: r.name,
    description: r.description,
    ledgerAccountId: r.ledger_account_id,
    ledgerAccountCode: r.ledger_account_code,
    ledgerAccountName: r.ledger_account_name,
    status: r.status,
    voucherCount: r.voucher_count,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  }));
}

export async function createExpenseCategory(
  input: {
    code: string;
    name: string;
    ledgerAccountId: string;
    description: string | null;
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const laRes = await client.query<{
      id: string;
      code: string;
      account_type: string;
      is_control_account: boolean;
      is_active: boolean;
    }>(
      `SELECT id, code, account_type, is_control_account, is_active
       FROM ledger_accounts
       WHERE id = $1`,
      [input.ledgerAccountId],
    );
    const la = laRes.rows[0];
    if (!la) {
      throw new AppError(400, 'LEDGER_ACCOUNT_NOT_FOUND', 'Mapped ledger account does not exist.');
    }
    assertExpenseCategoryLedgerEligible({
      code: la.code,
      accountType: la.account_type,
      isControlAccount: la.is_control_account,
      isActive: la.is_active,
    });

    const ins = await client.query<{ id: string }>(
      `INSERT INTO expense_categories (
         code, name, description, ledger_account_id, status, created_by, updated_by
       ) VALUES ($1, $2, $3, $4, 'active', $5, $5)
       RETURNING id`,
      [input.code.trim(), input.name.trim(), input.description, la.id, meta.actorUserId],
    );
    const id = ins.rows[0]!.id;

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'expense_category_created',
      targetType: 'expense_category',
      targetId: id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        code: input.code.trim(),
        name: input.name.trim(),
        ledgerAccountCode: la.code,
      },
    });

    return { id };
  });
}

export async function updateExpenseCategory(
  id: string,
  input: {
    name?: string;
    ledgerAccountId?: string;
    description?: string | null;
    status?: ExpenseCategoryStatus;
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const existingRes = await client.query<{
      id: string;
      code: string;
      name: string;
      ledger_account_id: string;
      status: ExpenseCategoryStatus;
    }>(
      `SELECT id, code, name, ledger_account_id, status
       FROM expense_categories
       WHERE id = $1
       FOR UPDATE`,
      [id],
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new AppError(404, 'EXPENSE_CATEGORY_NOT_FOUND', 'Expense category not found.');
    }

    const nextLedgerId = input.ledgerAccountId ?? existing.ledger_account_id;
    const nextStatus = input.status ?? existing.status;
    if (
      input.ledgerAccountId !== undefined ||
      (existing.status === 'inactive' && nextStatus === 'active')
    ) {
      const laRes = await client.query<{
        id: string;
        code: string;
        account_type: string;
        is_control_account: boolean;
        is_active: boolean;
      }>(
        `SELECT id, code, account_type, is_control_account, is_active
         FROM ledger_accounts
         WHERE id = $1`,
        [nextLedgerId],
      );
      const la = laRes.rows[0];
      if (!la) {
        throw new AppError(400, 'LEDGER_ACCOUNT_NOT_FOUND', 'Mapped ledger account does not exist.');
      }
      assertExpenseCategoryLedgerEligible({
        code: la.code,
        accountType: la.account_type,
        isControlAccount: la.is_control_account,
        isActive: la.is_active,
      });
    }

    const sets: string[] = [];
    const params: unknown[] = [id];
    const add = (col: string, val: unknown) => {
      params.push(val);
      sets.push(`${col} = $${params.length}`);
    };
    if (input.name !== undefined) add('name', input.name.trim());
    if (input.ledgerAccountId !== undefined) add('ledger_account_id', input.ledgerAccountId);
    if (input.description !== undefined) add('description', input.description);
    if (input.status !== undefined) add('status', input.status);
    add('updated_by', meta.actorUserId);
    sets.push('updated_at = NOW()');

    await client.query(`UPDATE expense_categories SET ${sets.join(', ')} WHERE id = $1`, params);

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'expense_category_updated',
      targetType: 'expense_category',
      targetId: id,
      severity: input.status === 'inactive' ? 'warning' : 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        code: existing.code,
        previousName: existing.name,
        previousStatus: existing.status,
        previousLedgerAccountId: existing.ledger_account_id,
        changes: input,
      },
    });
  });
}

// =============================================================================
// 2. EXPENSE VOUCHERS (Draft -> Submit -> Approve -> Pay -> Reverse)
// =============================================================================

export async function listExpenseVouchers(filters: {
  status?: ExpenseVoucherStatus;
  categoryId?: string;
  financialAccountId?: string;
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
    clauses.push(`v.status = $${params.length}`);
  }
  if (filters.categoryId) {
    params.push(filters.categoryId);
    clauses.push(`v.category_id = $${params.length}`);
  }
  if (filters.financialAccountId) {
    params.push(filters.financialAccountId);
    clauses.push(`v.financial_account_id = $${params.length}`);
  }
  if (filters.from) {
    params.push(filters.from);
    clauses.push(`v.expense_date >= $${params.length}::date`);
  }
  if (filters.to) {
    params.push(filters.to);
    clauses.push(`v.expense_date <= $${params.length}::date`);
  }
  if (filters.search) {
    params.push(`%${filters.search}%`);
    clauses.push(
      `(v.voucher_number ILIKE $${params.length} OR v.payee_name ILIKE $${params.length} OR v.description ILIKE $${params.length})`,
    );
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const countRes = await query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM expense_vouchers v ${whereSql}`,
    params,
  );
  const total = countRes.rows[0]?.total ?? 0;

  const limitParam = params.length + 1;
  const offsetParam = params.length + 2;
  const res = await query<{
    id: string;
    voucher_number: string;
    category_id: string;
    category_code: string;
    category_name: string;
    expense_date: Date | string;
    description: string;
    amount: string;
    payee_name: string;
    payment_method: PaymentMethod | null;
    financial_account_id: string | null;
    financial_account_code: string | null;
    financial_account_name: string | null;
    payment_reference: string | null;
    status: ExpenseVoucherStatus;
    approval_request_id: string | null;
    approval_request_number: string | null;
    journal_entry_id: string | null;
    journal_entry_number: string | null;
    attachment_count: number;
    created_by: string;
    created_by_name: string | null;
    requested_by: string | null;
    approved_by_name: string | null;
    paid_by_name: string | null;
    created_at: Date;
    paid_at: Date | null;
  }>(
    `SELECT v.id, v.voucher_number,
            v.category_id, c.code AS category_code, c.name AS category_name,
            v.expense_date, v.description, v.amount::text, v.payee_name,
            v.payment_method, v.financial_account_id,
            fa.code AS financial_account_code, fa.name AS financial_account_name,
            v.payment_reference, v.status,
            v.approval_request_id, ar.request_number AS approval_request_number,
            v.journal_entry_id, je.entry_number AS journal_entry_number,
            (SELECT COUNT(*)::int FROM expense_attachments att WHERE att.voucher_id = v.id AND att.archived_at IS NULL) AS attachment_count,
            v.created_by, uc.full_name AS created_by_name,
            v.requested_by, ua.full_name AS approved_by_name,
            up.full_name AS paid_by_name,
            v.created_at, v.paid_at
     FROM expense_vouchers v
     INNER JOIN expense_categories c ON c.id = v.category_id
     LEFT JOIN financial_accounts fa ON fa.id = v.financial_account_id
     LEFT JOIN finance_approval_requests ar ON ar.id = v.approval_request_id
     LEFT JOIN journal_entries je ON je.id = v.journal_entry_id
     LEFT JOIN users uc ON uc.id = v.created_by
     LEFT JOIN users ua ON ua.id = v.approved_by
     LEFT JOIN users up ON up.id = v.paid_by
     ${whereSql}
     ORDER BY v.expense_date DESC, v.created_at DESC
     LIMIT $${limitParam} OFFSET $${offsetParam}`,
    [...params, filters.pageSize, (filters.page - 1) * filters.pageSize],
  );

  return {
    total,
    page: filters.page,
    pageSize: filters.pageSize,
    items: res.rows.map((r) => ({
      id: r.id,
      voucherNumber: r.voucher_number,
      categoryId: r.category_id,
      categoryCode: r.category_code,
      categoryName: r.category_name,
      expenseDate: dateStr(r.expense_date),
      description: r.description,
      amount: r.amount,
      payeeName: r.payee_name,
      paymentMethod: r.payment_method,
      financialAccountId: r.financial_account_id,
      financialAccountCode: r.financial_account_code,
      financialAccountName: r.financial_account_name,
      paymentReference: r.payment_reference,
      status: r.status,
      approvalRequestId: r.approval_request_id,
      approvalRequestNumber: r.approval_request_number,
      journalEntryId: r.journal_entry_id,
      journalEntryNumber: r.journal_entry_number,
      attachmentCount: r.attachment_count,
      createdBy: r.created_by,
      createdByName: r.created_by_name,
      requestedBy: r.requested_by,
      approvedByName: r.approved_by_name,
      paidByName: r.paid_by_name,
      createdAt: r.created_at.toISOString(),
      paidAt: r.paid_at?.toISOString() ?? null,
    })),
  };
}

export async function getExpenseVoucherDetail(id: string) {
  const res = await query<{
    id: string;
    voucher_number: string;
    category_id: string;
    category_code: string;
    category_name: string;
    ledger_account_code: string;
    ledger_account_name: string;
    expense_date: Date | string;
    description: string;
    amount: string;
    payee_name: string;
    payee_contact: string | null;
    payment_method: PaymentMethod | null;
    financial_account_id: string | null;
    financial_account_code: string | null;
    financial_account_name: string | null;
    financial_account_masked: string | null;
    payment_reference: string | null;
    notes: string | null;
    status: ExpenseVoucherStatus;
    approval_request_id: string | null;
    approval_request_number: string | null;
    journal_entry_id: string | null;
    journal_entry_number: string | null;
    reversal_approval_request_id: string | null;
    reversal_journal_entry_id: string | null;
    reversal_journal_entry_number: string | null;
    reversal_reason: string | null;
    created_by: string;
    created_by_name: string | null;
    requested_by: string | null;
    requested_by_name: string | null;
    approved_by_name: string | null;
    paid_by_name: string | null;
    reversed_by_name: string | null;
    created_at: Date;
    submitted_at: Date | null;
    approved_at: Date | null;
    paid_at: Date | null;
    reversed_at: Date | null;
  }>(
    `SELECT v.id, v.voucher_number,
            v.category_id, c.code AS category_code, c.name AS category_name,
            la.code AS ledger_account_code, la.name AS ledger_account_name,
            v.expense_date, v.description, v.amount::text, v.payee_name, v.payee_contact,
            v.payment_method, v.financial_account_id,
            fa.code AS financial_account_code, fa.name AS financial_account_name,
            fa.account_number_masked AS financial_account_masked,
            v.payment_reference, v.notes, v.status,
            v.approval_request_id, ar.request_number AS approval_request_number,
            v.journal_entry_id, je.entry_number AS journal_entry_number,
            v.reversal_approval_request_id,
            v.reversal_journal_entry_id, rje.entry_number AS reversal_journal_entry_number,
            v.reversal_reason,
            v.created_by, uc.full_name AS created_by_name,
            v.requested_by, ur.full_name AS requested_by_name,
            ua.full_name AS approved_by_name,
            up.full_name AS paid_by_name,
            uv.full_name AS reversed_by_name,
            v.created_at, v.submitted_at, v.approved_at, v.paid_at, v.reversed_at
     FROM expense_vouchers v
     INNER JOIN expense_categories c ON c.id = v.category_id
     INNER JOIN ledger_accounts la ON la.id = c.ledger_account_id
     LEFT JOIN financial_accounts fa ON fa.id = v.financial_account_id
     LEFT JOIN finance_approval_requests ar ON ar.id = v.approval_request_id
     LEFT JOIN journal_entries je ON je.id = v.journal_entry_id
     LEFT JOIN journal_entries rje ON rje.id = v.reversal_journal_entry_id
     LEFT JOIN users uc ON uc.id = v.created_by
     LEFT JOIN users ur ON ur.id = v.requested_by
     LEFT JOIN users ua ON ua.id = v.approved_by
     LEFT JOIN users up ON up.id = v.paid_by
     LEFT JOIN users uv ON uv.id = v.reversed_by
     WHERE v.id = $1`,
    [id],
  );
  const r = res.rows[0];
  if (!r) {
    throw new AppError(404, 'EXPENSE_VOUCHER_NOT_FOUND', 'Expense voucher not found.');
  }

  // Strictly metadata only — NEVER select content_bytes in voucher detail/list queries.
  const attRes = await query<{
    id: string;
    original_filename: string;
    mime_type: string;
    file_size_bytes: number;
    checksum_sha256: string;
    description: string | null;
    uploaded_by_name: string | null;
    created_at: Date;
  }>(
    `SELECT a.id, a.original_filename, a.mime_type, a.file_size_bytes,
            a.checksum_sha256, a.description, u.full_name AS uploaded_by_name, a.created_at
     FROM expense_attachments a
     LEFT JOIN users u ON u.id = a.uploaded_by
     WHERE a.voucher_id = $1 AND a.archived_at IS NULL
     ORDER BY a.created_at DESC`,
    [id],
  );

  return {
    id: r.id,
    voucherNumber: r.voucher_number,
    categoryId: r.category_id,
    categoryCode: r.category_code,
    categoryName: r.category_name,
    ledgerAccountCode: r.ledger_account_code,
    ledgerAccountName: r.ledger_account_name,
    expenseDate: dateStr(r.expense_date),
    description: r.description,
    amount: r.amount,
    payeeName: r.payee_name,
    payeeContact: r.payee_contact,
    paymentMethod: r.payment_method,
    financialAccountId: r.financial_account_id,
    financialAccountCode: r.financial_account_code,
    financialAccountName: r.financial_account_name,
    financialAccountMasked: r.financial_account_masked,
    paymentReference: r.payment_reference,
    notes: r.notes,
    status: r.status,
    approvalRequestId: r.approval_request_id,
    approvalRequestNumber: r.approval_request_number,
    journalEntryId: r.journal_entry_id,
    journalEntryNumber: r.journal_entry_number,
    reversalApprovalRequestId: r.reversal_approval_request_id,
    reversalJournalEntryId: r.reversal_journal_entry_id,
    reversalJournalEntryNumber: r.reversal_journal_entry_number,
    reversalReason: r.reversal_reason,
    createdBy: r.created_by,
    createdByName: r.created_by_name,
    requestedBy: r.requested_by,
    requestedByName: r.requested_by_name,
    approvedByName: r.approved_by_name,
    paidByName: r.paid_by_name,
    reversedByName: r.reversed_by_name,
    createdAt: r.created_at.toISOString(),
    submittedAt: r.submitted_at?.toISOString() ?? null,
    approvedAt: r.approved_at?.toISOString() ?? null,
    paidAt: r.paid_at?.toISOString() ?? null,
    reversedAt: r.reversed_at?.toISOString() ?? null,
    attachments: attRes.rows.map((a) => ({
      id: a.id,
      originalFilename: a.original_filename,
      mimeType: a.mime_type,
      fileSizeBytes: a.file_size_bytes,
      checksumSha256: a.checksum_sha256,
      description: a.description,
      uploadedByName: a.uploaded_by_name,
      createdAt: a.created_at.toISOString(),
    })),
  };
}

export async function createExpenseVoucherDraft(
  input: {
    categoryId: string;
    expenseDate: string;
    description: string;
    amount: string | number;
    payeeName: string;
    payeeContact: string | null;
    paymentMethod?: PaymentMethod | null;
    financialAccountId?: string | null;
    paymentReference: string | null;
    notes: string | null;
    idempotencyKey: string | null;
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    if (input.idempotencyKey) {
      const existing = await client.query<{
        id: string;
        voucher_number: string;
        status: ExpenseVoucherStatus;
        category_id: string;
        amount: string;
      }>(
        `SELECT id, voucher_number, status, category_id, amount::text
         FROM expense_vouchers
         WHERE idempotency_key = $1`,
        [input.idempotencyKey],
      );
      const ex = existing.rows[0];
      if (ex) {
        if (ex.category_id !== input.categoryId || toMinorUnits(ex.amount) !== toMinorUnits(input.amount)) {
          throw new AppError(
            409,
            'IDEMPOTENCY_CONFLICT',
            'Idempotency key was already used for a different expense voucher.',
          );
        }
        return {
          id: ex.id,
          voucherNumber: ex.voucher_number,
          status: ex.status,
          alreadyExisted: true,
        };
      }
    }

    const catRes = await client.query<{
      id: string;
      code: string;
      status: ExpenseCategoryStatus;
      account_type: string;
      is_control_account: boolean;
      is_active: boolean;
    }>(
      `SELECT c.id, c.code, c.status, la.account_type, la.is_control_account, la.is_active
       FROM expense_categories c
       INNER JOIN ledger_accounts la ON la.id = c.ledger_account_id
       WHERE c.id = $1`,
      [input.categoryId],
    );
    const cat = catRes.rows[0];
    if (!cat) {
      throw new AppError(404, 'EXPENSE_CATEGORY_NOT_FOUND', 'Selected expense category does not exist.');
    }
    if (cat.status !== 'active') {
      throw new AppError(409, 'EXPENSE_CATEGORY_INACTIVE', 'Inactive expense category cannot be used for new vouchers.');
    }
    assertExpenseCategoryLedgerEligible({
      code: cat.code,
      accountType: cat.account_type,
      isControlAccount: cat.is_control_account,
      isActive: cat.is_active,
    });

    if (input.financialAccountId) {
      const faRes = await client.query<{ id: string; status: string }>(
        `SELECT id, status FROM financial_accounts WHERE id = $1`,
        [input.financialAccountId],
      );
      if (!faRes.rows[0]) {
        throw new AppError(404, 'FINANCIAL_ACCOUNT_NOT_FOUND', 'Selected financial account not found.');
      }
      if (faRes.rows[0].status !== 'active') {
        throw new AppError(409, 'FINANCIAL_ACCOUNT_INACTIVE', 'Selected financial account is not active.');
      }
    }

    const amountFormatted = fromMinorUnits(toMinorUnits(input.amount));
    if (toMinorUnits(amountFormatted) <= 0n) {
      throw new AppError(400, 'INVALID_EXPENSE_AMOUNT', 'Expense amount must be greater than zero.');
    }

    const voucherNumber = await nextAccountingSequence(client, 'EXP', input.expenseDate);
    const ins = await client.query<{ id: string }>(
      `INSERT INTO expense_vouchers (
         voucher_number, category_id, expense_date, description, amount,
         payee_name, payee_contact, payment_method, financial_account_id,
         payment_reference, notes, status, created_by, idempotency_key
       ) VALUES ($1, $2, $3::date, $4, $5::numeric, $6, $7, $8, $9, $10, $11, 'draft', $12, $13)
       RETURNING id`,
      [
        voucherNumber,
        input.categoryId,
        input.expenseDate,
        input.description,
        amountFormatted,
        input.payeeName,
        input.payeeContact,
        input.paymentMethod ?? null,
        input.financialAccountId ?? null,
        input.paymentReference,
        input.notes,
        meta.actorUserId,
        input.idempotencyKey,
      ],
    );
    const id = ins.rows[0]!.id;

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'expense_voucher_created',
      targetType: 'expense_voucher',
      targetId: id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        voucherNumber,
        categoryCode: cat.code,
        amount: amountFormatted,
        payeeName: input.payeeName,
      },
    });

    return { id, voucherNumber, status: 'draft' as const, alreadyExisted: false };
  });
}

export async function updateExpenseVoucherDraft(
  id: string,
  input: {
    categoryId?: string;
    expenseDate?: string;
    description?: string;
    amount?: string | number;
    payeeName?: string;
    payeeContact?: string | null;
    paymentMethod?: PaymentMethod | null;
    financialAccountId?: string | null;
    paymentReference?: string | null;
    notes?: string | null;
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const res = await client.query<{ id: string; voucher_number: string; status: ExpenseVoucherStatus }>(
      `SELECT id, voucher_number, status FROM expense_vouchers WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const v = res.rows[0];
    if (!v) {
      throw new AppError(404, 'EXPENSE_VOUCHER_NOT_FOUND', 'Expense voucher not found.');
    }
    if (v.status !== 'draft') {
      throw new AppError(
        409,
        'VOUCHER_NOT_EDITABLE',
        `Only draft expense vouchers can be edited (current status: ${v.status}).`,
      );
    }

    if (input.categoryId) {
      const catRes = await client.query<{
        code: string;
        status: ExpenseCategoryStatus;
        account_type: string;
        is_control_account: boolean;
        is_active: boolean;
      }>(
        `SELECT c.code, c.status, la.account_type, la.is_control_account, la.is_active
         FROM expense_categories c
         INNER JOIN ledger_accounts la ON la.id = c.ledger_account_id
         WHERE c.id = $1`,
        [input.categoryId],
      );
      const cat = catRes.rows[0];
      if (!cat) {
        throw new AppError(404, 'EXPENSE_CATEGORY_NOT_FOUND', 'Selected expense category does not exist.');
      }
      if (cat.status !== 'active') {
        throw new AppError(409, 'EXPENSE_CATEGORY_INACTIVE', 'Inactive expense category cannot be selected.');
      }
      assertExpenseCategoryLedgerEligible({
        code: cat.code,
        accountType: cat.account_type,
        isControlAccount: cat.is_control_account,
        isActive: cat.is_active,
      });
    }

    if (input.financialAccountId) {
      const faRes = await client.query<{ status: string }>(
        `SELECT status FROM financial_accounts WHERE id = $1`,
        [input.financialAccountId],
      );
      if (!faRes.rows[0] || faRes.rows[0].status !== 'active') {
        throw new AppError(409, 'FINANCIAL_ACCOUNT_INACTIVE', 'Selected financial account is missing or inactive.');
      }
    }

    const sets: string[] = [];
    const params: unknown[] = [id];
    const add = (col: string, val: unknown, cast = '') => {
      params.push(val);
      sets.push(`${col} = $${params.length}${cast}`);
    };
    if (input.categoryId !== undefined) add('category_id', input.categoryId);
    if (input.expenseDate !== undefined) add('expense_date', input.expenseDate, '::date');
    if (input.description !== undefined) add('description', input.description);
    if (input.amount !== undefined) add('amount', fromMinorUnits(toMinorUnits(input.amount)), '::numeric');
    if (input.payeeName !== undefined) add('payee_name', input.payeeName);
    if (input.payeeContact !== undefined) add('payee_contact', input.payeeContact);
    if (input.paymentMethod !== undefined) add('payment_method', input.paymentMethod);
    if (input.financialAccountId !== undefined) add('financial_account_id', input.financialAccountId);
    if (input.paymentReference !== undefined) add('payment_reference', input.paymentReference);
    if (input.notes !== undefined) add('notes', input.notes);
    sets.push('updated_at = NOW()');

    await client.query(`UPDATE expense_vouchers SET ${sets.join(', ')} WHERE id = $1`, params);

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'expense_voucher_updated',
      targetType: 'expense_voucher',
      targetId: id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { voucherNumber: v.voucher_number, changes: input },
    });
  });
}

export async function submitExpenseVoucher(
  id: string,
  reason: string | null,
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const res = await client.query<{
      id: string;
      voucher_number: string;
      category_id: string;
      category_code: string;
      category_name: string;
      category_status: ExpenseCategoryStatus;
      account_type: string;
      is_control_account: boolean;
      ledger_is_active: boolean;
      amount: string;
      description: string;
      payee_name: string;
      expense_date: Date | string;
      status: ExpenseVoucherStatus;
    }>(
      `SELECT v.id, v.voucher_number, v.category_id, c.code AS category_code, c.name AS category_name,
              c.status AS category_status, la.account_type, la.is_control_account,
              la.is_active AS ledger_is_active, v.amount::text, v.description,
              v.payee_name, v.expense_date, v.status
       FROM expense_vouchers v
       INNER JOIN expense_categories c ON c.id = v.category_id
       INNER JOIN ledger_accounts la ON la.id = c.ledger_account_id
       WHERE v.id = $1
       FOR UPDATE OF v`,
      [id],
    );
    const v = res.rows[0];
    if (!v) {
      throw new AppError(404, 'EXPENSE_VOUCHER_NOT_FOUND', 'Expense voucher not found.');
    }
    assertVoucherStatusTransition(v.status, 'pending_approval');
    if (v.category_status !== 'active') {
      throw new AppError(409, 'EXPENSE_CATEGORY_INACTIVE', 'Cannot submit a voucher with an inactive expense category.');
    }
    assertExpenseCategoryLedgerEligible({
      code: v.category_code,
      accountType: v.account_type,
      isControlAccount: v.is_control_account,
      isActive: v.ledger_is_active,
    });

    const approvalReason = reason && reason.trim().length >= 3 ? reason.trim() : v.description;
    const approval = await createApprovalRequestTx(
      client,
      {
        requestType: 'expense_payment',
        targetType: 'expense_voucher',
        targetId: v.id,
        amount: v.amount,
        reason: approvalReason,
        payload: {
          voucherId: v.id,
          voucherNumber: v.voucher_number,
          categoryId: v.category_id,
          categoryName: v.category_name,
          payeeName: v.payee_name,
          amount: v.amount,
          expenseDate: dateStr(v.expense_date),
        },
        supersedesRequestId: null,
      },
      meta,
    );

    await client.query(
      `UPDATE expense_vouchers
       SET status = 'pending_approval',
           approval_request_id = $2,
           requested_by = $3,
           submitted_at = NOW(),
           updated_at = NOW()
       WHERE id = $1`,
      [v.id, approval.id, meta.actorUserId],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'expense_voucher_submitted',
      targetType: 'expense_voucher',
      targetId: v.id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        voucherNumber: v.voucher_number,
        amount: v.amount,
        approvalRequestId: approval.id,
        approvalRequestNumber: approval.requestNumber,
      },
    });

    return {
      voucherId: v.id,
      voucherNumber: v.voucher_number,
      status: 'pending_approval' as const,
      approvalRequestId: approval.id,
      approvalRequestNumber: approval.requestNumber,
    };
  });
}

/**
 * Transitions expense voucher from pending_approval -> approved.
 * Does NOT post any GL journal or reduce financial account balance until payExpenseVoucher executes.
 */
export async function approveExpenseVoucherApprovalTx(
  client: PoolClient,
  reqRow: { id: string; target_id: string | null },
  actor: ActorAuthContext,
  meta: FinanceMeta,
): Promise<Record<string, unknown>> {
  const res = await client.query<{
    id: string;
    voucher_number: string;
    status: ExpenseVoucherStatus;
    requested_by: string | null;
    amount: string;
  }>(
    `SELECT id, voucher_number, status, requested_by, amount::text
     FROM expense_vouchers
     WHERE approval_request_id = $1
     FOR UPDATE`,
    [reqRow.id],
  );
  const v = res.rows[0];
  if (!v) {
    throw new AppError(404, 'EXPENSE_VOUCHER_NOT_FOUND', 'Linked expense voucher not found.');
  }
  if (v.requested_by === actor.userId) {
    throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'Requester cannot approve their own expense voucher.');
  }
  assertVoucherStatusTransition(v.status, 'approved');

  await client.query(
    `UPDATE expense_vouchers
     SET status = 'approved',
         approved_by = $2,
         approved_at = NOW(),
         updated_at = NOW()
     WHERE id = $1`,
    [v.id, actor.userId],
  );

  await writeAuditLog(client, {
    actorUserId: actor.userId,
    eventType: 'expense_voucher_approved',
    targetType: 'expense_voucher',
    targetId: v.id,
    severity: 'info',
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    metadata: { voucherNumber: v.voucher_number, amount: v.amount, awaitingPayment: true },
  });

  return { voucherId: v.id, voucherNumber: v.voucher_number, awaitingPayment: true };
}

export async function rejectExpenseVoucherApprovalTx(
  client: PoolClient,
  reqRow: { id: string },
  reason: string | null,
  meta: FinanceMeta,
) {
  const res = await client.query<{ id: string; voucher_number: string; status: ExpenseVoucherStatus }>(
    `SELECT id, voucher_number, status
     FROM expense_vouchers
     WHERE approval_request_id = $1
     FOR UPDATE`,
    [reqRow.id],
  );
  const v = res.rows[0];
  if (!v || v.status !== 'pending_approval') return;

  await client.query(
    `UPDATE expense_vouchers SET status = 'rejected', updated_at = NOW() WHERE id = $1`,
    [v.id],
  );
  await writeAuditLog(client, {
    actorUserId: meta.actorUserId,
    eventType: 'expense_voucher_rejected',
    targetType: 'expense_voucher',
    targetId: v.id,
    severity: 'info',
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    metadata: { voucherNumber: v.voucher_number, reason },
  });
}

export async function cancelExpenseVoucher(
  id: string,
  reason: string | null,
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const res = await client.query<{
      id: string;
      voucher_number: string;
      status: ExpenseVoucherStatus;
      created_by: string;
      requested_by: string | null;
      approval_request_id: string | null;
    }>(
      `SELECT id, voucher_number, status, created_by, requested_by, approval_request_id
       FROM expense_vouchers
       WHERE id = $1
       FOR UPDATE`,
      [id],
    );
    const v = res.rows[0];
    if (!v) {
      throw new AppError(404, 'EXPENSE_VOUCHER_NOT_FOUND', 'Expense voucher not found.');
    }
    assertVoucherStatusTransition(v.status, 'cancelled');
    const isOwner = v.created_by === actor.userId || v.requested_by === actor.userId;
    if (!isOwner && actor.role !== 'admin') {
      throw new AppError(403, 'FORBIDDEN', 'Only the creator, requester, or an administrator can cancel this voucher.');
    }

    await client.query(
      `UPDATE expense_vouchers SET status = 'cancelled', updated_at = NOW() WHERE id = $1`,
      [id],
    );
    if (v.approval_request_id) {
      await client.query(
        `UPDATE finance_approval_requests
         SET status = 'cancelled', decision_reason = COALESCE($2, decision_reason), updated_at = NOW()
         WHERE id = $1 AND status = 'pending'`,
        [v.approval_request_id, reason],
      );
    }

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'expense_voucher_cancelled',
      targetType: 'expense_voucher',
      targetId: id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { voucherNumber: v.voucher_number, previousStatus: v.status, reason },
    });
  });
}

/**
 * Pays an approved expense voucher atomically:
 *   DR Expense category mapped ledger account (with expense_category_id)
 *   CR Selected cash/bank/MFS ledger account
 * Inserts negative expense_payment transaction in financial_account_transactions.
 */
export async function payExpenseVoucher(
  id: string,
  input: {
    financialAccountId: string;
    paymentMethod: PaymentMethod;
    paymentDate: string;
    paymentReference: string | null;
  },
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const vRes = await client.query<{
      id: string;
      voucher_number: string;
      category_id: string;
      category_name: string;
      expense_ledger_account_id: string;
      ledger_account_code: string;
      ledger_account_type: string;
      ledger_is_control: boolean;
      ledger_is_active: boolean;
      amount: string;
      payee_name: string;
      status: ExpenseVoucherStatus;
      approval_request_id: string | null;
    }>(
      `SELECT v.id, v.voucher_number, v.category_id, c.name AS category_name,
              c.ledger_account_id AS expense_ledger_account_id,
              la.code AS ledger_account_code, la.account_type AS ledger_account_type,
              la.is_control_account AS ledger_is_control, la.is_active AS ledger_is_active,
              v.amount::text, v.payee_name, v.status, v.approval_request_id
       FROM expense_vouchers v
       INNER JOIN expense_categories c ON c.id = v.category_id
       INNER JOIN ledger_accounts la ON la.id = c.ledger_account_id
       WHERE v.id = $1
       FOR UPDATE OF v`,
      [id],
    );
    const v = vRes.rows[0];
    if (!v) {
      throw new AppError(404, 'EXPENSE_VOUCHER_NOT_FOUND', 'Expense voucher not found.');
    }
    if (v.status !== 'approved') {
      throw new AppError(
        409,
        'VOUCHER_NOT_APPROVED',
        `Only approved expense vouchers can be paid (current status: ${v.status}).`,
      );
    }

    assertExpenseCategoryLedgerEligible({
      code: v.ledger_account_code,
      accountType: v.ledger_account_type,
      isControlAccount: v.ledger_is_control,
      isActive: v.ledger_is_active,
    });

    const faRes = await client.query<{
      id: string;
      code: string;
      name: string;
      ledger_account_id: string;
      allow_negative_balance: boolean;
      status: string;
    }>(
      `SELECT id, code, name, ledger_account_id, allow_negative_balance, status
       FROM financial_accounts
       WHERE id = $1
       FOR UPDATE`,
      [input.financialAccountId],
    );
    const fa = faRes.rows[0];
    if (!fa) {
      throw new AppError(404, 'FINANCIAL_ACCOUNT_NOT_FOUND', 'Selected payment financial account not found.');
    }

    const currentBalance = await getDerivedAccountBalanceTx(client, fa.id);
    const outflowCheck = assertAccountCanOutflow({
      accountCode: fa.code,
      accountStatus: fa.status,
      currentBalance,
      outflowAmount: v.amount,
      allowNegativeBalance: fa.allow_negative_balance,
      actionLabel: `expense voucher ${v.voucher_number}`,
    });

    const { lines, amountFormatted } = buildExpensePaymentJournalLines({
      voucherNumber: v.voucher_number,
      categoryId: v.category_id,
      categoryName: v.category_name,
      expenseLedgerAccountId: v.expense_ledger_account_id,
      financialAccountId: fa.id,
      financialAccountCode: fa.code,
      financialAccountLedgerId: fa.ledger_account_id,
      payeeName: v.payee_name,
      amount: v.amount,
    });

    const je = await postJournalEntryTx(
      client,
      {
        entryDate: input.paymentDate,
        sourceType: 'expense',
        sourceId: v.id,
        description: `Expense payment ${v.voucher_number} (${v.category_name}) to ${v.payee_name}`.slice(0, 400),
        idempotencyKey: `expense_pay:${v.id}`,
        approvalRequestId: v.approval_request_id,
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
       ) VALUES ($1, $2, $3::date, 'outflow', $4::numeric, 'expense_payment', $5, $6, $7, $8)`,
      [
        fa.id,
        je.id,
        input.paymentDate,
        signedAccountTransactionAmount('outflow', amountFormatted),
        v.id,
        input.paymentReference,
        `Expense ${v.voucher_number} - ${v.payee_name}`.slice(0, 300),
        actor.userId,
      ],
    );

    await client.query(
      `UPDATE expense_vouchers
       SET status = 'paid',
           financial_account_id = $2,
           payment_method = $3,
           payment_reference = $4,
           journal_entry_id = $5,
           paid_by = $6,
           paid_at = NOW(),
           updated_at = NOW()
       WHERE id = $1`,
      [v.id, fa.id, input.paymentMethod, input.paymentReference, je.id, actor.userId],
    );

    if (v.approval_request_id) {
      const execResult = {
        voucherId: v.id,
        voucherNumber: v.voucher_number,
        journalEntryId: je.id,
        journalEntryNumber: je.entryNumber,
        financialAccountCode: fa.code,
        amount: amountFormatted,
      };
      await client.query(
        `UPDATE finance_approval_requests
         SET status = 'executed', executed_at = NOW(), executed_by = $2, execution_result_json = $3::jsonb
         WHERE id = $1 AND status = 'approved'`,
        [v.approval_request_id, actor.userId, JSON.stringify(execResult)],
      );
    }

    await writeAuditLog(client, {
      actorUserId: actor.userId,
      eventType: 'expense_voucher_paid',
      targetType: 'expense_voucher',
      targetId: v.id,
      severity: outflowCheck.wentNegative ? 'warning' : 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        voucherNumber: v.voucher_number,
        amount: amountFormatted,
        financialAccountCode: fa.code,
        journalEntryId: je.id,
        journalEntryNumber: je.entryNumber,
        accountNextBalance: outflowCheck.nextBalance,
        wentNegative: outflowCheck.wentNegative,
      },
    });

    return {
      voucherId: v.id,
      voucherNumber: v.voucher_number,
      status: 'paid' as const,
      journalEntryId: je.id,
      journalEntryNumber: je.entryNumber,
      amount: amountFormatted,
      accountNextBalance: outflowCheck.nextBalance,
    };
  });
}

// =============================================================================
// 3. EXPENSE REVERSALS (Maker/Checker)
// =============================================================================

export async function requestExpenseReversal(
  id: string,
  input: { reason: string; reversalDate?: string },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const res = await client.query<{
      id: string;
      voucher_number: string;
      status: ExpenseVoucherStatus;
      amount: string;
      journal_entry_id: string | null;
      reversal_approval_request_id: string | null;
    }>(
      `SELECT id, voucher_number, status, amount::text, journal_entry_id, reversal_approval_request_id
       FROM expense_vouchers
       WHERE id = $1
       FOR UPDATE`,
      [id],
    );
    const v = res.rows[0];
    if (!v) {
      throw new AppError(404, 'EXPENSE_VOUCHER_NOT_FOUND', 'Expense voucher not found.');
    }
    if (v.status !== 'paid' || !v.journal_entry_id) {
      throw new AppError(
        409,
        'VOUCHER_NOT_REVERSIBLE',
        `Only paid expense vouchers can be reversed (current status: ${v.status}).`,
      );
    }

    if (v.reversal_approval_request_id) {
      const existingReq = await client.query<{ status: string }>(
        `SELECT status FROM finance_approval_requests WHERE id = $1`,
        [v.reversal_approval_request_id],
      );
      const exStatus = existingReq.rows[0]?.status;
      if (exStatus === 'pending' || exStatus === 'approved' || exStatus === 'executed') {
        throw new AppError(
          409,
          'DUPLICATE_REVERSAL_REQUEST',
          'A reversal request for this expense voucher is already pending or completed.',
        );
      }
    }

    const reversalDate = input.reversalDate ?? new Date().toISOString().slice(0, 10);
    const approval = await createApprovalRequestTx(
      client,
      {
        requestType: 'expense_reversal',
        targetType: 'expense_voucher',
        targetId: v.id,
        amount: v.amount,
        reason: input.reason,
        payload: {
          voucherId: v.id,
          voucherNumber: v.voucher_number,
          originalJournalEntryId: v.journal_entry_id,
          reversalDate,
        },
        supersedesRequestId: v.reversal_approval_request_id,
      },
      meta,
    );

    await client.query(
      `UPDATE expense_vouchers
       SET reversal_approval_request_id = $2, updated_at = NOW()
       WHERE id = $1`,
      [v.id, approval.id],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'expense_voucher_reversal_requested',
      targetType: 'expense_voucher',
      targetId: v.id,
      severity: 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        voucherNumber: v.voucher_number,
        approvalRequestId: approval.id,
        approvalRequestNumber: approval.requestNumber,
        reversalDate,
        reason: input.reason,
      },
    });

    return {
      voucherId: v.id,
      approvalRequestId: approval.id,
      approvalRequestNumber: approval.requestNumber,
      status: 'pending' as const,
    };
  });
}

export async function executeExpenseReversalApprovalTx(
  client: PoolClient,
  reqRow: { id: string; target_id: string | null; reason: string; payload_json: Record<string, unknown> },
  actor: ActorAuthContext,
  meta: FinanceMeta,
): Promise<Record<string, unknown>> {
  const voucherId = reqRow.target_id ?? String(reqRow.payload_json.voucherId ?? '');
  const res = await client.query<{
    id: string;
    voucher_number: string;
    status: ExpenseVoucherStatus;
    amount: string;
    financial_account_id: string | null;
    payment_reference: string | null;
    journal_entry_id: string | null;
  }>(
    `SELECT id, voucher_number, status, amount::text, financial_account_id, payment_reference, journal_entry_id
     FROM expense_vouchers
     WHERE id = $1
     FOR UPDATE`,
    [voucherId],
  );
  const v = res.rows[0];
  if (!v || !v.journal_entry_id || !v.financial_account_id) {
    throw new AppError(404, 'EXPENSE_VOUCHER_NOT_FOUND', 'Original paid expense voucher not found.');
  }
  assertVoucherStatusTransition(v.status, 'reversed');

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
    [v.journal_entry_id],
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
      sourceId: v.id,
      description: `Approved expense reversal ${v.voucher_number}: ${reqRow.reason}`.slice(0, 400),
      reversalOfEntryId: v.journal_entry_id,
      approvalRequestId: reqRow.id,
      approvedBy: actor.userId,
      allowControlAccounts: true,
      allowSoftClosedOverride: canOverrideSoftClosed(actor),
      idempotencyKey: `expense_rev:${v.id}`,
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

  const amountFormatted = fromMinorUnits(toMinorUnits(v.amount));
  await client.query(
    `INSERT INTO financial_account_transactions (
       financial_account_id, journal_entry_id, transaction_date,
       direction, amount, source_type, source_id, external_reference, description, recorded_by
     ) VALUES ($1, $2, $3::date, 'inflow', $4::numeric, 'expense_reversal', $5, $6, $7, $8)`,
    [
      v.financial_account_id,
      revJe.id,
      reversalDate,
      signedAccountTransactionAmount('inflow', amountFormatted),
      v.id,
      v.payment_reference,
      `Reversal of expense ${v.voucher_number}`.slice(0, 300),
      actor.userId,
    ],
  );

  await client.query(
    `UPDATE expense_vouchers
     SET status = 'reversed',
         reversal_journal_entry_id = $2,
         reversal_reason = $3,
         reversed_by = $4,
         reversed_at = NOW(),
         updated_at = NOW()
     WHERE id = $1`,
    [v.id, revJe.id, reqRow.reason, actor.userId],
  );

  await writeAuditLog(client, {
    actorUserId: actor.userId,
    eventType: 'expense_voucher_reversed',
    targetType: 'expense_voucher',
    targetId: v.id,
    severity: 'warning',
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    metadata: {
      voucherNumber: v.voucher_number,
      reversalJournalEntryId: revJe.id,
      reversalJournalEntryNumber: revJe.entryNumber,
      amount: amountFormatted,
      reason: reqRow.reason,
    },
  });

  return {
    voucherId: v.id,
    voucherNumber: v.voucher_number,
    reversalJournalEntryId: revJe.id,
    reversalJournalEntryNumber: revJe.entryNumber,
    amount: amountFormatted,
  };
}

// =============================================================================
// 4. EXPENSE ATTACHMENTS (8 MB BYTEA, magic-byte + checksum verified)
// =============================================================================

export async function uploadExpenseAttachment(
  voucherId: string,
  input: {
    originalFilename: string;
    mimeType: string;
    contentBase64: string;
    description: string | null;
  },
  meta: FinanceMeta,
) {
  const validated = validateUploadedFile({
    contentBase64: input.contentBase64,
    declaredMimeType: input.mimeType,
    maxBytes: MAX_EXPENSE_ATTACHMENT_BYTES,
    allowedMimes: ALLOWED_DOCUMENT_MIMES,
    originalFilename: input.originalFilename,
    label: 'Expense attachment',
  });
  const safeFilename = validated.safeFilename ?? 'attachment';
  const checksumSha256 = computeSha256Hex(validated.bytes);

  return withTransaction(async (client) => {
    const vRes = await client.query<{ id: string; voucher_number: string; status: ExpenseVoucherStatus }>(
      `SELECT id, voucher_number, status FROM expense_vouchers WHERE id = $1 FOR UPDATE`,
      [voucherId],
    );
    const v = vRes.rows[0];
    if (!v) {
      throw new AppError(404, 'EXPENSE_VOUCHER_NOT_FOUND', 'Expense voucher not found.');
    }
    if (!['draft', 'pending_approval', 'approved'].includes(v.status)) {
      throw new AppError(
        409,
        'ATTACHMENTS_LOCKED',
        `Attachments cannot be added to a voucher in status "${v.status}".`,
      );
    }

    const ins = await client.query<{ id: string; created_at: Date }>(
      `INSERT INTO expense_attachments (
         voucher_id, original_filename, mime_type, file_size_bytes,
         content_bytes, checksum_sha256, description, uploaded_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       RETURNING id, created_at`,
      [
        voucherId,
        safeFilename,
        validated.mimeType,
        validated.bytes.length,
        validated.bytes,
        checksumSha256,
        input.description,
        meta.actorUserId,
      ],
    );
    const row = ins.rows[0]!;

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'expense_attachment_uploaded',
      targetType: 'expense_attachment',
      targetId: row.id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        voucherId,
        voucherNumber: v.voucher_number,
        filename: safeFilename,
        mimeType: validated.mimeType,
        fileSizeBytes: validated.bytes.length,
        checksumSha256,
      },
    });

    return {
      id: row.id,
      voucherId,
      originalFilename: safeFilename,
      mimeType: validated.mimeType,
      fileSizeBytes: validated.bytes.length,
      checksumSha256,
      description: input.description,
      createdAt: row.created_at.toISOString(),
    };
  });
}

export async function downloadExpenseAttachment(voucherId: string, attachmentId: string) {
  // Enforce BOTH voucher_id and attachment_id so guessed IDs cannot cross vouchers.
  const res = await query<{
    original_filename: string;
    mime_type: string;
    file_size_bytes: number;
    content_bytes: Buffer;
  }>(
    `SELECT original_filename, mime_type, file_size_bytes, content_bytes
     FROM expense_attachments
     WHERE id = $1 AND voucher_id = $2 AND archived_at IS NULL`,
    [attachmentId, voucherId],
  );
  const att = res.rows[0];
  if (!att) {
    throw new AppError(404, 'ATTACHMENT_NOT_FOUND', 'Expense attachment not found for this voucher.');
  }
  return {
    originalFilename: att.original_filename,
    mimeType: att.mime_type,
    fileSizeBytes: att.file_size_bytes,
    contentBytes: att.content_bytes,
  };
}

export async function archiveExpenseAttachment(
  voucherId: string,
  attachmentId: string,
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const vRes = await client.query<{ status: ExpenseVoucherStatus; voucher_number: string }>(
      `SELECT status, voucher_number FROM expense_vouchers WHERE id = $1 FOR UPDATE`,
      [voucherId],
    );
    const v = vRes.rows[0];
    if (!v) {
      throw new AppError(404, 'EXPENSE_VOUCHER_NOT_FOUND', 'Expense voucher not found.');
    }
    if (!['draft', 'rejected', 'cancelled'].includes(v.status)) {
      throw new AppError(
        409,
        'ATTACHMENTS_LOCKED',
        `Attachments cannot be archived once voucher is in status "${v.status}".`,
      );
    }

    const upd = await client.query<{ id: string; original_filename: string }>(
      `UPDATE expense_attachments
       SET archived_at = NOW()
       WHERE id = $1 AND voucher_id = $2 AND archived_at IS NULL
       RETURNING id, original_filename`,
      [attachmentId, voucherId],
    );
    if (!upd.rows[0]) {
      throw new AppError(404, 'ATTACHMENT_NOT_FOUND', 'Active expense attachment not found for this voucher.');
    }

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'expense_attachment_archived',
      targetType: 'expense_attachment',
      targetId: attachmentId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        voucherId,
        voucherNumber: v.voucher_number,
        filename: upd.rows[0].original_filename,
      },
    });
  });
}
