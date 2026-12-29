import type { PoolClient } from 'pg';
import type { InvoiceStatus } from '../../shared/schemas/finance.ts';
import { query, withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import { buildReversalLines } from '../lib/financeAccounting.ts';
import {
  computeInvoiceNextStatus,
  sortIdsForDeterministicLocking,
} from '../lib/financePayments.ts';
import {
  REFUND_SYSTEM_LEDGER_CODES,
  assertWalletCanDebit,
  buildWalletApplicationJournalLines,
  buildWalletManualAdjustmentJournalLines,
  computeWalletBalanceFromTransactions,
  validateWalletInvoiceApplication,
  type WalletStatus,
  type WalletTxDirection,
  type WalletTxType,
} from '../lib/financeWalletRefund.ts';
import { fromMinorUnits, toMinorUnits } from '../lib/money.ts';
import {
  createApprovalRequestTx,
  postJournalEntryTx,
  type ActorAuthContext,
} from '../repositories/accountingRepository.ts';
import { buildFinanceOwnershipClause, type FinanceMeta } from '../repositories/financeRepository.ts';
import { writeAuditLog } from '../repositories/userRepository.ts';

function toIsoDate(value: Date | string | null | undefined): string {
  if (!value) return '';
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
}

function toIsoTimestamp(value: Date | string | null | undefined): string {
  if (!value) return '';
  return value instanceof Date ? value.toISOString() : String(value);
}

function canOverrideSoftClosed(actor?: ActorAuthContext): boolean {
  if (!actor) return false;
  return actor.role === 'admin' || actor.permissions.includes('finance.periods.override');
}

export async function resolveLedgerIdByCodeTx(client: PoolClient, code: string): Promise<string> {
  const res = await client.query<{ id: string; is_active: boolean }>(
    `SELECT id, is_active FROM ledger_accounts WHERE LOWER(code) = LOWER($1) LIMIT 1`,
    [code],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError(500, 'LEDGER_ACCOUNT_MISSING', `Required system ledger account ${code} is missing.`);
  }
  if (!row.is_active) {
    throw new AppError(409, 'LEDGER_ACCOUNT_INACTIVE', `Required system ledger account ${code} is inactive.`);
  }
  return row.id;
}

export async function assertStudentOwnership(
  studentId: string,
  actor: ActorAuthContext,
): Promise<{ id: string; studentCode: string; fullName: string }> {
  const isFamily = actor.role === 'student' || actor.role === 'parent';
  const ownership = isFamily ? buildFinanceOwnershipClause(actor.role, 2) : null;
  if (isFamily && !ownership) {
    throw new AppError(403, 'FORBIDDEN', 'Access denied.');
  }
  const sql = ownership
    ? `SELECT st.id, st.student_code, st.full_name FROM students st WHERE st.id = $1 AND (${ownership})`
    : `SELECT st.id, st.student_code, st.full_name FROM students st WHERE st.id = $1`;
  const params = ownership ? [studentId, actor.userId] : [studentId];
  const res = await query<{ id: string; student_code: string; full_name: string }>(sql, params);
  const row = res.rows[0];
  if (!row) {
    throw new AppError(404, 'STUDENT_NOT_FOUND', 'Student not found or access denied.');
  }
  return { id: row.id, studentCode: row.student_code, fullName: row.full_name };
}

export async function lockOrCreateWalletTx(
  client: PoolClient,
  studentId: string,
  actorUserId: string,
  options: { createIfMissing?: boolean } = { createIfMissing: true },
): Promise<{ id: string; studentId: string; status: WalletStatus; frozenReason: string | null }> {
  await client.query(
    `SELECT pg_advisory_xact_lock(hashtext('student_wallet:' || $1::text))`,
    [studentId],
  );
  const existing = await client.query<{
    id: string;
    student_id: string;
    status: WalletStatus;
    frozen_reason: string | null;
  }>(
    `SELECT id, student_id, status, frozen_reason
     FROM student_credit_wallets
     WHERE student_id = $1
     FOR UPDATE`,
    [studentId],
  );
  if (existing.rows[0]) {
    return {
      id: existing.rows[0].id,
      studentId: existing.rows[0].student_id,
      status: existing.rows[0].status,
      frozenReason: existing.rows[0].frozen_reason,
    };
  }
  if (!options.createIfMissing) {
    throw new AppError(404, 'WALLET_NOT_FOUND', 'Student credit wallet does not exist yet.');
  }
  const ins = await client.query<{
    id: string;
    student_id: string;
    status: WalletStatus;
    frozen_reason: string | null;
  }>(
    `INSERT INTO student_credit_wallets (student_id, status, created_by)
     VALUES ($1, 'active', $2)
     RETURNING id, student_id, status, frozen_reason`,
    [studentId, actorUserId],
  );
  return {
    id: ins.rows[0]!.id,
    studentId: ins.rows[0]!.student_id,
    status: ins.rows[0]!.status,
    frozenReason: ins.rows[0]!.frozen_reason,
  };
}

/**
 * Authoritative derived wallet balance inside a transaction (NO mutable balance column).
 */
export async function getDerivedWalletBalanceTx(client: PoolClient, walletId: string): Promise<string> {
  const res = await client.query<{ amount: string }>(
    `SELECT amount::text FROM credit_wallet_transactions WHERE wallet_id = $1 ORDER BY created_at ASC`,
    [walletId],
  );
  return computeWalletBalanceFromTransactions(res.rows.map((r) => r.amount));
}

export async function getStudentWallet(studentId: string, actor: ActorAuthContext) {
  const student = await assertStudentOwnership(studentId, actor);
  const res = await query<{
    id: string;
    student_id: string;
    status: WalletStatus;
    frozen_reason: string | null;
    frozen_by: string | null;
    frozen_by_name: string | null;
    frozen_at: Date | string | null;
    unfrozen_at: Date | string | null;
    created_at: Date | string;
    current_balance: string;
    tx_count: string;
  }>(
    `SELECT w.id, w.student_id, w.status, w.frozen_reason, w.frozen_by,
            uf.full_name AS frozen_by_name, w.frozen_at, w.unfrozen_at, w.created_at,
            COALESCE(vb.current_balance, 0)::numeric(14,2)::text AS current_balance,
            (SELECT COUNT(*)::text FROM credit_wallet_transactions t WHERE t.wallet_id = w.id) AS tx_count
     FROM student_credit_wallets w
     LEFT JOIN v_student_credit_wallet_balances vb ON vb.wallet_id = w.id
     LEFT JOIN users uf ON uf.id = w.frozen_by
     WHERE w.student_id = $1`,
    [studentId],
  );
  const row = res.rows[0];
  if (!row) {
    return {
      student,
      wallet: null,
      currentBalance: '0.00',
      transactionCount: 0,
    };
  }
  return {
    student,
    wallet: {
      id: row.id,
      studentId: row.student_id,
      status: row.status,
      frozenReason: row.frozen_reason,
      frozenBy: row.frozen_by,
      frozenByName: row.frozen_by_name,
      frozenAt: row.frozen_at ? toIsoTimestamp(row.frozen_at) : null,
      unfrozenAt: row.unfrozen_at ? toIsoTimestamp(row.unfrozen_at) : null,
      createdAt: toIsoTimestamp(row.created_at),
    },
    currentBalance: fromMinorUnits(toMinorUnits(row.current_balance)),
    transactionCount: Number(row.tx_count),
  };
}

export async function listWalletTransactions(
  studentId: string,
  filters: { page: number; pageSize: number },
  actor: ActorAuthContext,
) {
  await assertStudentOwnership(studentId, actor);
  const isFamily = actor.role === 'student' || actor.role === 'parent';

  const countRes = await query<{ total: string }>(
    `SELECT COUNT(*)::text AS total FROM credit_wallet_transactions WHERE student_id = $1`,
    [studentId],
  );
  const total = Number(countRes.rows[0]?.total ?? 0);
  const offset = (filters.page - 1) * filters.pageSize;

  const res = await query<{
    id: string;
    wallet_id: string;
    transaction_type: WalletTxType;
    direction: WalletTxDirection;
    amount: string;
    related_payment_id: string | null;
    related_invoice_id: string | null;
    invoice_number: string | null;
    receipt_number: string | null;
    original_transaction_id: string | null;
    journal_entry_id: string;
    journal_entry_number: string | null;
    approval_request_id: string | null;
    reason: string;
    created_by: string;
    created_by_name: string | null;
    created_at: Date | string;
    is_reversed: boolean;
  }>(
    `SELECT t.id, t.wallet_id, t.transaction_type, t.direction, t.amount::text,
            t.related_payment_id, t.related_invoice_id,
            inv.invoice_number, fp.receipt_number,
            t.original_transaction_id, t.journal_entry_id,
            je.entry_number AS journal_entry_number,
            t.approval_request_id, t.reason, t.created_by,
            u.full_name AS created_by_name, t.created_at,
            EXISTS (
              SELECT 1 FROM credit_wallet_transactions rev
              WHERE rev.original_transaction_id = t.id AND rev.transaction_type = 'reversal'
            ) AS is_reversed
     FROM credit_wallet_transactions t
     LEFT JOIN student_fee_invoices inv ON inv.id = t.related_invoice_id
     LEFT JOIN fee_payments fp ON fp.id = t.related_payment_id
     LEFT JOIN journal_entries je ON je.id = t.journal_entry_id
     LEFT JOIN users u ON u.id = t.created_by
     WHERE t.student_id = $1
     ORDER BY t.created_at DESC, t.id DESC
     LIMIT $2 OFFSET $3`,
    [studentId, filters.pageSize, offset],
  );

  return {
    items: res.rows.map((r) => ({
      id: r.id,
      walletId: r.wallet_id,
      transactionType: r.transaction_type,
      direction: r.direction,
      amount: fromMinorUnits(toMinorUnits(r.amount)),
      relatedPaymentId: r.related_payment_id,
      relatedInvoiceId: r.related_invoice_id,
      invoiceNumber: r.invoice_number,
      receiptNumber: r.receipt_number,
      originalTransactionId: r.original_transaction_id,
      journalEntryId: isFamily ? null : r.journal_entry_id,
      journalEntryNumber: isFamily ? null : r.journal_entry_number,
      approvalRequestId: isFamily ? null : r.approval_request_id,
      reason: r.reason,
      createdByName: isFamily ? null : r.created_by_name,
      createdAt: toIsoTimestamp(r.created_at),
      isReversed: r.is_reversed,
    })),
    page: filters.page,
    pageSize: filters.pageSize,
    total,
  };
}

export async function freezeStudentWallet(
  studentId: string,
  reason: string,
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const stuRes = await client.query<{ id: string }>(`SELECT id FROM students WHERE id = $1`, [studentId]);
    if (!stuRes.rows[0]) {
      throw new AppError(404, 'STUDENT_NOT_FOUND', 'Student not found.');
    }
    const wallet = await lockOrCreateWalletTx(client, studentId, meta.actorUserId, { createIfMissing: true });
    if (wallet.status === 'closed') {
      throw new AppError(409, 'WALLET_CLOSED', 'Closed wallets cannot be frozen.');
    }
    if (wallet.status === 'frozen') {
      throw new AppError(409, 'WALLET_ALREADY_FROZEN', 'Wallet is already frozen.');
    }

    await client.query(
      `UPDATE student_credit_wallets
       SET status = 'frozen', frozen_reason = $2, frozen_by = $3, frozen_at = NOW(), updated_at = NOW()
       WHERE id = $1`,
      [wallet.id, reason, meta.actorUserId],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'student_wallet_frozen',
      targetType: 'student_credit_wallet',
      targetId: wallet.id,
      severity: 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { studentId, reason },
    });

    return { walletId: wallet.id, status: 'frozen' as const, frozenReason: reason };
  });
}

export async function unfreezeStudentWallet(
  studentId: string,
  reason: string,
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const wallet = await lockOrCreateWalletTx(client, studentId, meta.actorUserId, { createIfMissing: false });
    if (wallet.status !== 'frozen') {
      throw new AppError(409, 'WALLET_NOT_FROZEN', 'Only frozen wallets can be unfrozen.');
    }

    await client.query(
      `UPDATE student_credit_wallets
       SET status = 'active', unfrozen_by = $2, unfrozen_at = NOW(), updated_at = NOW()
       WHERE id = $1`,
      [wallet.id, meta.actorUserId],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'student_wallet_unfrozen',
      targetType: 'student_credit_wallet',
      targetId: wallet.id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { studentId, reason },
    });

    return { walletId: wallet.id, status: 'active' as const };
  });
}

/**
 * Transaction-safe wallet application to a single GL-recognized invoice.
 * Posts DR 2200 / CR 1100, inserts credit_wallet_transactions, payment_allocations (source_type='wallet'),
 * payment_allocation_items, updates invoice paid/balance/status, and logs audit trail atomically.
 */
export async function applyWalletToInvoice(
  studentId: string,
  input: {
    invoiceId: string;
    amount: string | number;
    allocationDate: string;
    reason: string;
    idempotencyKey: string | null;
    items?: ReadonlyArray<{ invoiceItemId: string; amount: string | number }>;
  },
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    if (input.idempotencyKey) {
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtext('wallet_apply_idem:' || $1::text))`,
        [input.idempotencyKey],
      );
      const existing = await client.query<{
        id: string;
        wallet_id: string;
        student_id: string;
        related_invoice_id: string | null;
        amount: string;
        journal_entry_id: string;
      }>(
        `SELECT id, wallet_id, student_id, related_invoice_id, amount::text, journal_entry_id
         FROM credit_wallet_transactions
         WHERE idempotency_key = $1`,
        [input.idempotencyKey],
      );
      if (existing.rows[0]) {
        const row = existing.rows[0];
        if (row.student_id !== studentId || row.related_invoice_id !== input.invoiceId) {
          throw new AppError(
            409,
            'IDEMPOTENCY_KEY_CONFLICT',
            'This idempotency key was already used for a different wallet application.',
          );
        }
        return {
          walletTransactionId: row.id,
          walletId: row.wallet_id,
          invoiceId: row.related_invoice_id,
          appliedAmount: fromMinorUnits(-toMinorUnits(row.amount)),
          journalEntryId: row.journal_entry_id,
          alreadyExisted: true,
        };
      }
    }

    // Deterministic lock order: wallet first (advisory + row lock), then invoice row lock.
    const wallet = await lockOrCreateWalletTx(client, studentId, meta.actorUserId, { createIfMissing: false });
    const invRes = await client.query<{
      id: string;
      invoice_number: string;
      student_id: string;
      net_amount: string;
      paid_amount: string;
      balance_amount: string;
      due_date: Date | string;
      status: InvoiceStatus;
      accounting_status: string;
    }>(
      `SELECT id, invoice_number, student_id, net_amount::text, paid_amount::text,
              balance_amount::text, due_date, status, accounting_status
       FROM student_fee_invoices
       WHERE id = $1
       FOR UPDATE`,
      [input.invoiceId],
    );
    const inv = invRes.rows[0];
    if (!inv) {
      throw new AppError(404, 'INVOICE_NOT_FOUND', 'Target invoice not found.');
    }

    const derivedBalance = await getDerivedWalletBalanceTx(client, wallet.id);
    const checked = validateWalletInvoiceApplication({
      walletStudentId: wallet.studentId,
      walletStatus: wallet.status,
      walletBalance: derivedBalance,
      invoiceStudentId: inv.student_id,
      invoiceStatus: inv.status,
      invoiceAccountingStatus: inv.accounting_status,
      invoiceBalanceAmount: inv.balance_amount,
      applyAmount: input.amount,
    });

    // Resolve invoice items for category-wise payment_allocation_items (invoice_item_id is NOT NULL in 015).
    const invItemsRes = await client.query<{
      id: string;
      category_id: string | null;
      amount: string;
      already_allocated: string;
    }>(
      `SELECT ii.id, ii.category_id, ii.amount::text,
              COALESCE(SUM(pai.allocated_amount) FILTER (WHERE pai.status = 'active'), 0)::text AS already_allocated
       FROM student_fee_invoice_items ii
       LEFT JOIN payment_allocation_items pai ON pai.invoice_item_id = ii.id
       WHERE ii.invoice_id = $1
       GROUP BY ii.id, ii.category_id, ii.amount
       ORDER BY ii.id ASC`,
      [inv.id],
    );
    if (invItemsRes.rows.length === 0) {
      throw new AppError(409, 'INVOICE_HAS_NO_ITEMS', 'Target invoice has no line items for allocation.');
    }

    const applyMinor = toMinorUnits(checked.applyAmount);
    const itemAllocations: Array<{ invoiceItemId: string; feeCategoryId: string | null; amount: string }> = [];

    if (input.items && input.items.length > 0) {
      const itemMap = new Map(invItemsRes.rows.map((r) => [r.id, r]));
      let sumMinor = 0n;
      for (const reqItem of input.items) {
        const dbItem = itemMap.get(reqItem.invoiceItemId);
        if (!dbItem) {
          throw new AppError(400, 'INVOICE_ITEM_NOT_FOUND', 'Allocation item does not belong to this invoice.');
        }
        const reqMinor = toMinorUnits(reqItem.amount);
        const remMinor = toMinorUnits(dbItem.amount) - toMinorUnits(dbItem.already_allocated);
        if (reqMinor <= 0n || reqMinor > remMinor) {
          throw new AppError(
            409,
            'ALLOCATION_EXCEEDS_ITEM_BALANCE',
            'Item allocation exceeds remaining invoice item balance.',
          );
        }
        sumMinor += reqMinor;
        itemAllocations.push({
          invoiceItemId: dbItem.id,
          feeCategoryId: dbItem.category_id,
          amount: fromMinorUnits(reqMinor),
        });
      }
      if (sumMinor !== applyMinor) {
        throw new AppError(
          400,
          'ITEM_ALLOCATION_SUM_MISMATCH',
          'Sum of item allocations must equal wallet application amount.',
        );
      }
    } else {
      // Auto-distribute proportionally in deterministic order across remaining unpaid items.
      let leftMinor = applyMinor;
      for (const dbItem of invItemsRes.rows) {
        if (leftMinor <= 0n) break;
        const remMinor = toMinorUnits(dbItem.amount) - toMinorUnits(dbItem.already_allocated);
        if (remMinor <= 0n) continue;
        const takeMinor = remMinor < leftMinor ? remMinor : leftMinor;
        leftMinor -= takeMinor;
        itemAllocations.push({
          invoiceItemId: dbItem.id,
          feeCategoryId: dbItem.category_id,
          amount: fromMinorUnits(takeMinor),
        });
      }
      if (leftMinor !== 0n) {
        throw new AppError(
          409,
          'INSUFFICIENT_ITEM_CAPACITY',
          'Remaining invoice line item capacity cannot cover the wallet application amount.',
        );
      }
    }

    const walletLiabilityLedgerId = await resolveLedgerIdByCodeTx(
      client,
      REFUND_SYSTEM_LEDGER_CODES.STUDENT_WALLET_LIABILITY,
    );
    const receivableLedgerId = await resolveLedgerIdByCodeTx(
      client,
      REFUND_SYSTEM_LEDGER_CODES.STUDENT_AR,
    );

    const { lines } = buildWalletApplicationJournalLines({
      studentId,
      invoiceNumber: inv.invoice_number,
      walletLiabilityLedgerId,
      receivableLedgerId,
      amount: checked.applyAmount,
    });

    const je = await postJournalEntryTx(
      client,
      {
        entryDate: input.allocationDate,
        sourceType: 'wallet_apply',
        sourceId: wallet.id,
        description: `Wallet credit applied to ${inv.invoice_number}: ${input.reason}`.slice(0, 400),
        idempotencyKey: input.idempotencyKey ? `wallet_apply_je:${input.idempotencyKey}` : undefined,
        allowControlAccounts: true,
        allowSoftClosedOverride: canOverrideSoftClosed(actor),
        lines,
      },
      meta,
    );

    const txIns = await client.query<{ id: string }>(
      `INSERT INTO credit_wallet_transactions (
         wallet_id, student_id, transaction_type, direction, amount,
         related_invoice_id, journal_entry_id, idempotency_key, reason, created_by
       ) VALUES ($1, $2, 'invoice_application', 'debit', $3::numeric, $4, $5, $6, $7, $8)
       RETURNING id`,
      [
        wallet.id,
        studentId,
        fromMinorUnits(-applyMinor),
        inv.id,
        je.id,
        input.idempotencyKey,
        input.reason,
        meta.actorUserId,
      ],
    );
    const walletTransactionId = txIns.rows[0]!.id;

    const allocIns = await client.query<{ id: string }>(
      `INSERT INTO payment_allocations (
         payment_id, student_id, source_type, total_allocated_amount,
         allocation_date, status, journal_entry_id, idempotency_key, created_by
       ) VALUES (NULL, $1, 'wallet', $2::numeric, $3::date, 'active', $4, $5, $6)
       RETURNING id`,
      [
        studentId,
        checked.applyAmount,
        input.allocationDate,
        je.id,
        input.idempotencyKey ? `${input.idempotencyKey}:alloc` : null,
        meta.actorUserId,
      ],
    );
    const allocationId = allocIns.rows[0]!.id;

    for (const item of itemAllocations) {
      await client.query(
        `INSERT INTO payment_allocation_items (
           allocation_id, invoice_id, invoice_item_id, fee_category_id, allocated_amount, status
         ) VALUES ($1, $2, $3, $4, $5::numeric, 'active')`,
        [allocationId, inv.id, item.invoiceItemId, item.feeCategoryId, item.amount],
      );
    }

    const nextPaidMinor = toMinorUnits(inv.paid_amount) + applyMinor;
    const nextBalanceMinor = toMinorUnits(checked.nextInvoiceBalance);
    const nextStatus = computeInvoiceNextStatus({
      nextPaidMinor,
      nextBalanceMinor,
      isPastDue: toIsoDate(inv.due_date) < input.allocationDate,
    });

    await client.query(
      `UPDATE student_fee_invoices
       SET paid_amount = $2::numeric, balance_amount = $3::numeric, status = $4, updated_at = NOW()
       WHERE id = $1`,
      [inv.id, fromMinorUnits(nextPaidMinor), fromMinorUnits(nextBalanceMinor), nextStatus],
    );

    if (nextBalanceMinor === 0n) {
      await client.query(
        `UPDATE library_fines
         SET status = 'settled', updated_at = NOW()
         WHERE finance_invoice_id = $1 AND status = 'invoiced'`,
        [inv.id],
      );
    }

    await client.query(
      `INSERT INTO finance_ledger_entries (
         entry_date, student_id, invoice_id, payment_id, entry_type,
         debit_amount, credit_amount, description, recorded_by
       ) VALUES ($1::date, $2, $3, NULL, 'payment_received', 0, $4::numeric, $5, $6)`,
      [
        input.allocationDate,
        studentId,
        inv.id,
        checked.applyAmount,
        `Wallet credit applied to ${inv.invoice_number}`,
        meta.actorUserId,
      ],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'wallet_applied_to_invoice',
      targetType: 'credit_wallet_transaction',
      targetId: walletTransactionId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        walletId: wallet.id,
        studentId,
        invoiceId: inv.id,
        invoiceNumber: inv.invoice_number,
        allocationId,
        amount: checked.applyAmount,
        nextWalletBalance: checked.nextWalletBalance,
        nextInvoiceBalance: checked.nextInvoiceBalance,
        journalEntryId: je.id,
        journalEntryNumber: je.entryNumber,
      },
    });

    return {
      walletTransactionId,
      walletId: wallet.id,
      allocationId,
      invoiceId: inv.id,
      invoiceNumber: inv.invoice_number,
      appliedAmount: checked.applyAmount,
      nextWalletBalance: checked.nextWalletBalance,
      nextInvoiceBalance: checked.nextInvoiceBalance,
      nextInvoiceStatus: nextStatus,
      journalEntryId: je.id,
      journalEntryNumber: je.entryNumber,
      alreadyExisted: false,
    };
  });
}

/**
 * Submits a manual wallet credit/debit adjustment request for maker/checker approval.
 * Verifies an explicit active non-control counterpart ledger account exists.
 * Does NOT alter wallet balance until a distinct authorized checker approves.
 */
export async function requestWalletAdjustment(
  studentId: string,
  input: {
    direction: 'credit' | 'debit';
    amount: string | number;
    counterpartLedgerAccountId: string;
    adjustmentDate: string;
    reason: string;
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const stuRes = await client.query<{ id: string; full_name: string }>(
      `SELECT id, full_name FROM students WHERE id = $1`,
      [studentId],
    );
    if (!stuRes.rows[0]) {
      throw new AppError(404, 'STUDENT_NOT_FOUND', 'Student not found.');
    }
    const wallet = await lockOrCreateWalletTx(client, studentId, meta.actorUserId, { createIfMissing: true });
    if (wallet.status === 'closed') {
      throw new AppError(409, 'WALLET_CLOSED', 'Cannot adjust a closed student credit wallet.');
    }

    const cpRes = await client.query<{
      id: string;
      code: string;
      name: string;
      is_active: boolean;
      is_control_account: boolean;
    }>(
      `SELECT id, code, name, is_active, is_control_account
       FROM ledger_accounts WHERE id = $1`,
      [input.counterpartLedgerAccountId],
    );
    const cp = cpRes.rows[0];
    if (!cp) {
      throw new AppError(400, 'COUNTERPART_ACCOUNT_NOT_FOUND', 'Selected counterpart ledger account does not exist.');
    }
    if (!cp.is_active) {
      throw new AppError(409, 'LEDGER_ACCOUNT_INACTIVE', `Counterpart ledger account ${cp.code} is inactive.`);
    }
    if (cp.is_control_account) {
      throw new AppError(
        400,
        'CONTROL_ACCOUNT_FORBIDDEN',
        `Control account ${cp.code} cannot be used as a manual wallet adjustment counterpart.`,
      );
    }

    const amountFormatted = fromMinorUnits(toMinorUnits(input.amount));
    if (input.direction === 'debit') {
      const bal = await getDerivedWalletBalanceTx(client, wallet.id);
      assertWalletCanDebit({
        walletStatus: wallet.status,
        derivedBalance: bal,
        debitMagnitude: amountFormatted,
        actionLabel: 'manual wallet debit request',
      });
    }

    const approval = await createApprovalRequestTx(
      client,
      {
        requestType: 'wallet_adjustment',
        targetType: 'student_credit_wallet',
        targetId: wallet.id,
        amount: amountFormatted,
        reason: input.reason,
        payload: {
          mode: 'manual',
          studentId,
          walletId: wallet.id,
          direction: input.direction,
          amount: amountFormatted,
          counterpartLedgerAccountId: cp.id,
          counterpartAccountCode: cp.code,
          adjustmentDate: input.adjustmentDate,
        },
        supersedesRequestId: null,
      },
      meta,
    );

    return {
      approvalRequired: true as const,
      status: 'pending' as const,
      approvalRequestId: approval.id,
      approvalRequestNumber: approval.requestNumber,
      walletId: wallet.id,
      message: 'Wallet adjustment request submitted for second-user approval. Balance unchanged until approved.',
    };
  });
}

/**
 * Submits a reversal request for an eligible non-reversal wallet transaction.
 */
export async function requestWalletTransactionReversal(
  studentId: string,
  transactionId: string,
  input: { reason: string; reversalDate?: string },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const txRes = await client.query<{
      id: string;
      wallet_id: string;
      student_id: string;
      transaction_type: WalletTxType;
      direction: WalletTxDirection;
      amount: string;
      journal_entry_id: string;
    }>(
      `SELECT id, wallet_id, student_id, transaction_type, direction, amount::text, journal_entry_id
       FROM credit_wallet_transactions
       WHERE id = $1 AND student_id = $2`,
      [transactionId, studentId],
    );
    const orig = txRes.rows[0];
    if (!orig) {
      throw new AppError(404, 'WALLET_TX_NOT_FOUND', 'Wallet transaction not found for this student.');
    }
    if (orig.transaction_type === 'reversal') {
      throw new AppError(409, 'CANNOT_REVERSE_REVERSAL', 'A wallet reversal transaction cannot itself be reversed.');
    }

    const alreadyRev = await client.query<{ id: string }>(
      `SELECT id FROM credit_wallet_transactions
       WHERE original_transaction_id = $1 AND transaction_type = 'reversal' LIMIT 1`,
      [orig.id],
    );
    if (alreadyRev.rows[0]) {
      throw new AppError(409, 'ALREADY_REVERSED', 'This wallet transaction has already been reversed.');
    }

    const pending = await client.query<{ id: string; request_number: string }>(
      `SELECT id, request_number FROM finance_approval_requests
       WHERE request_type = 'wallet_adjustment'
         AND status = 'pending'
         AND payload_json->>'originalTransactionId' = $1
       LIMIT 1`,
      [orig.id],
    );
    if (pending.rows[0]) {
      throw new AppError(
        409,
        'REVERSAL_REQUEST_PENDING',
        `A pending reversal request (${pending.rows[0].request_number}) already exists for this wallet transaction.`,
      );
    }

    const origMinor = toMinorUnits(orig.amount);
    const magnitude = fromMinorUnits(origMinor < 0n ? -origMinor : origMinor);
    const approval = await createApprovalRequestTx(
      client,
      {
        requestType: 'wallet_adjustment',
        targetType: 'credit_wallet_transaction',
        targetId: orig.id,
        amount: magnitude,
        reason: input.reason,
        payload: {
          mode: 'reversal',
          studentId,
          walletId: orig.wallet_id,
          originalTransactionId: orig.id,
          originalDirection: orig.direction,
          amount: magnitude,
          reversalDate: input.reversalDate ?? new Date().toISOString().slice(0, 10),
        },
        supersedesRequestId: null,
      },
      meta,
    );

    return {
      approvalRequired: true as const,
      status: 'pending' as const,
      approvalRequestId: approval.id,
      approvalRequestNumber: approval.requestNumber,
      message: 'Wallet transaction reversal submitted for second-user approval.',
    };
  });
}

/**
 * Executed atomically inside maker/checker approval transaction for manual wallet adjustments.
 */
export async function executeWalletAdjustmentApprovalTx(
  client: PoolClient,
  reqRow: {
    id: string;
    reason: string;
    payload_json: Record<string, unknown>;
  },
  actor: ActorAuthContext,
  meta: FinanceMeta,
): Promise<Record<string, unknown>> {
  const mode = String(reqRow.payload_json.mode ?? 'manual');
  if (mode === 'reversal') {
    return executeWalletTxReversalApprovalTx(client, reqRow, actor, meta);
  }

  const studentId = String(reqRow.payload_json.studentId ?? '');
  const direction = reqRow.payload_json.direction === 'debit' ? 'debit' : 'credit';
  const amount = String(reqRow.payload_json.amount ?? '0.00');
  const counterpartLedgerId = String(reqRow.payload_json.counterpartLedgerAccountId ?? '');
  const adjustmentDate =
    typeof reqRow.payload_json.adjustmentDate === 'string'
      ? reqRow.payload_json.adjustmentDate
      : new Date().toISOString().slice(0, 10);

  const wallet = await lockOrCreateWalletTx(client, studentId, meta.actorUserId, { createIfMissing: false });
  if (wallet.status === 'closed') {
    throw new AppError(409, 'WALLET_CLOSED', 'Cannot execute adjustment on a closed wallet.');
  }

  if (direction === 'debit') {
    const currentBal = await getDerivedWalletBalanceTx(client, wallet.id);
    assertWalletCanDebit({
      walletStatus: wallet.status,
      derivedBalance: currentBal,
      debitMagnitude: amount,
      actionLabel: 'manual wallet debit',
    });
  }

  const walletLiabilityLedgerId = await resolveLedgerIdByCodeTx(
    client,
    REFUND_SYSTEM_LEDGER_CODES.STUDENT_WALLET_LIABILITY,
  );
  const { lines, totalAmount } = buildWalletManualAdjustmentJournalLines({
    studentId,
    direction,
    walletLiabilityLedgerId,
    counterpartLedgerId,
    amount,
    reason: reqRow.reason,
  });

  const je = await postJournalEntryTx(
    client,
    {
      entryDate: adjustmentDate,
      sourceType: 'wallet_adjust',
      sourceId: wallet.id,
      description: `Approved manual wallet ${direction}: ${reqRow.reason}`.slice(0, 400),
      idempotencyKey: `wallet_adjust:${reqRow.id}`,
      approvalRequestId: reqRow.id,
      approvedBy: actor.userId,
      allowControlAccounts: true,
      allowSoftClosedOverride: canOverrideSoftClosed(actor),
      lines,
    },
    meta,
  );

  const signedMinor = direction === 'credit' ? toMinorUnits(totalAmount) : -toMinorUnits(totalAmount);
  const txType: WalletTxType = direction === 'credit' ? 'manual_credit' : 'manual_debit';
  const txIns = await client.query<{ id: string }>(
    `INSERT INTO credit_wallet_transactions (
       wallet_id, student_id, transaction_type, direction, amount,
       journal_entry_id, approval_request_id, idempotency_key, reason, created_by
     ) VALUES ($1, $2, $3, $4, $5::numeric, $6, $7, $8, $9, $10)
     RETURNING id`,
    [
      wallet.id,
      studentId,
      txType,
      direction,
      fromMinorUnits(signedMinor),
      je.id,
      reqRow.id,
      `wallet_adjust_tx:${reqRow.id}`,
      reqRow.reason,
      actor.userId,
    ],
  );

  return {
    walletId: wallet.id,
    walletTransactionId: txIns.rows[0]!.id,
    direction,
    amount: totalAmount,
    journalEntryId: je.id,
    journalEntryNumber: je.entryNumber,
  };
}

/**
 * Executed atomically inside maker/checker approval transaction for wallet tx reversals.
 */
export async function executeWalletTxReversalApprovalTx(
  client: PoolClient,
  reqRow: {
    id: string;
    reason: string;
    payload_json: Record<string, unknown>;
  },
  actor: ActorAuthContext,
  meta: FinanceMeta,
): Promise<Record<string, unknown>> {
  const originalTxId = String(reqRow.payload_json.originalTransactionId ?? '');
  const reversalDate =
    typeof reqRow.payload_json.reversalDate === 'string'
      ? reqRow.payload_json.reversalDate
      : new Date().toISOString().slice(0, 10);

  const origRes = await client.query<{
    id: string;
    wallet_id: string;
    student_id: string;
    transaction_type: WalletTxType;
    direction: WalletTxDirection;
    amount: string;
    journal_entry_id: string;
  }>(
    `SELECT id, wallet_id, student_id, transaction_type, direction, amount::text, journal_entry_id
     FROM credit_wallet_transactions WHERE id = $1`,
    [originalTxId],
  );
  const orig = origRes.rows[0];
  if (!orig) {
    throw new AppError(404, 'WALLET_TX_NOT_FOUND', 'Original wallet transaction not found.');
  }

  const wallet = await lockOrCreateWalletTx(client, orig.student_id, meta.actorUserId, { createIfMissing: false });
  const alreadyRev = await client.query<{ id: string }>(
    `SELECT id FROM credit_wallet_transactions
     WHERE original_transaction_id = $1 AND transaction_type = 'reversal' LIMIT 1`,
    [orig.id],
  );
  if (alreadyRev.rows[0]) {
    throw new AppError(409, 'ALREADY_REVERSED', 'This wallet transaction has already been reversed.');
  }

  const origMinor = toMinorUnits(orig.amount);
  const revDirection: WalletTxDirection = orig.direction === 'credit' ? 'debit' : 'credit';
  if (revDirection === 'debit') {
    const bal = await getDerivedWalletBalanceTx(client, wallet.id);
    assertWalletCanDebit({
      walletStatus: wallet.status,
      derivedBalance: bal,
      debitMagnitude: fromMinorUnits(origMinor),
      actionLabel: 'wallet credit reversal',
    });
  }

  const origLines = await client.query<{
    ledger_account_id: string;
    debit_amount: string;
    credit_amount: string;
    student_id: string | null;
    financial_account_id: string | null;
    fee_category_id: string | null;
    memo: string | null;
  }>(
    `SELECT ledger_account_id, debit_amount::text, credit_amount::text,
            student_id, financial_account_id, fee_category_id, memo
     FROM journal_entry_lines WHERE journal_entry_id = $1 ORDER BY line_number ASC`,
    [orig.journal_entry_id],
  );

  const revJe = await postJournalEntryTx(
    client,
    {
      entryDate: reversalDate,
      sourceType: 'manual_reversal',
      sourceId: orig.id,
      description: `Approved wallet tx reversal: ${reqRow.reason}`.slice(0, 400),
      reversalOfEntryId: orig.journal_entry_id,
      approvalRequestId: reqRow.id,
      approvedBy: actor.userId,
      allowControlAccounts: true,
      allowSoftClosedOverride: canOverrideSoftClosed(actor),
      idempotencyKey: `wallet_tx_rev_je:${orig.id}`,
      lines: buildReversalLines(
        origLines.rows.map((l) => ({
          ledgerAccountId: l.ledger_account_id,
          debitAmount: l.debit_amount,
          creditAmount: l.credit_amount,
          studentId: l.student_id,
          financialAccountId: l.financial_account_id,
          feeCategoryId: l.fee_category_id,
          memo: l.memo,
        })),
        reqRow.reason,
      ),
    },
    meta,
  );

  const revTxIns = await client.query<{ id: string }>(
    `INSERT INTO credit_wallet_transactions (
       wallet_id, student_id, transaction_type, direction, amount,
       original_transaction_id, journal_entry_id, approval_request_id, idempotency_key, reason, created_by
     ) VALUES ($1, $2, 'reversal', $3, $4::numeric, $5, $6, $7, $8, $9, $10)
     RETURNING id`,
    [
      wallet.id,
      orig.student_id,
      revDirection,
      fromMinorUnits(-origMinor),
      orig.id,
      revJe.id,
      reqRow.id,
      `wallet_tx_rev:${orig.id}`,
      reqRow.reason,
      actor.userId,
    ],
  );

  return {
    walletId: wallet.id,
    originalTransactionId: orig.id,
    reversalTransactionId: revTxIns.rows[0]!.id,
    journalEntryId: revJe.id,
    journalEntryNumber: revJe.entryNumber,
  };
}

export { sortIdsForDeterministicLocking };
