import type { PoolClient } from 'pg';
import type { InvoiceStatus } from '../../shared/schemas/finance.ts';
import { query, withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import { signedAccountTransactionAmount } from '../lib/financeAccounting.ts';
import { computeInvoiceNextStatus } from '../lib/financePayments.ts';
import {
  REFUND_SYSTEM_LEDGER_CODES,
  assertWalletCanDebit,
  buildRefundAccrualJournalLines,
  buildRefundPayoutJournalLines,
  buildRefundSequenceKey,
  computePaymentRefundDispositionSummary,
  computeRefundSourceAvailability,
  formatRefundNumber,
  type RefundSourceType,
  type RefundStatus,
} from '../lib/financeWalletRefund.ts';
import { fromMinorUnits, toMinorUnits } from '../lib/money.ts';
import {
  createApprovalRequestTx,
  decideApprovalRequest,
  postJournalEntryTx,
  type ActorAuthContext,
} from '../repositories/accountingRepository.ts';
import { buildFinanceOwnershipClause, type FinanceMeta } from '../repositories/financeRepository.ts';
import { writeAuditLog } from '../repositories/userRepository.ts';
import {
  assertStudentOwnership,
  getDerivedWalletBalanceTx,
  lockOrCreateWalletTx,
  resolveLedgerIdByCodeTx,
} from './financeWalletService.ts';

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

async function nextRefundSequenceTx(client: PoolClient, isoDate: string): Promise<string> {
  const { key, year } = buildRefundSequenceKey(isoDate);
  await client.query(
    `INSERT INTO finance_sequences (seq_key, last_value) VALUES ($1, 0) ON CONFLICT (seq_key) DO NOTHING`,
    [key],
  );
  const res = await client.query<{ last_value: string }>(
    `UPDATE finance_sequences SET last_value = last_value + 1 WHERE seq_key = $1 RETURNING last_value`,
    [key],
  );
  return formatRefundNumber(year, Number(res.rows[0]!.last_value));
}

/**
 * Computes complete disposition of a payment so callers & UI can validate refund sources
 * without ever trusting client-supplied balances.
 */
export async function getPaymentRefundDisposition(paymentId: string, actor: ActorAuthContext) {
  const payRes = await query<{
    id: string;
    student_id: string;
    receipt_number: string;
    amount: string;
    unallocated_amount: string;
    credited_to_wallet_amount: string;
    refunded_amount: string;
    status: string;
    accounting_status: string;
  }>(
    `SELECT id, student_id, receipt_number, amount::text, unallocated_amount::text,
            credited_to_wallet_amount::text, refunded_amount::text, status, accounting_status
     FROM fee_payments WHERE id = $1`,
    [paymentId],
  );
  const pay = payRes.rows[0];
  if (!pay) {
    throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment not found.');
  }
  await assertStudentOwnership(pay.student_id, actor);

  const [allocRes, refundRes] = await Promise.all([
    query<{ active_allocated: string }>(
      `SELECT COALESCE(SUM(total_allocated_amount), 0)::text AS active_allocated
       FROM payment_allocations
       WHERE payment_id = $1 AND status = 'active'`,
      [paymentId],
    ),
    query<{ paid_total: string; pending_total: string }>(
      `SELECT
         COALESCE(SUM(refund_amount) FILTER (WHERE refund_status = 'paid'), 0)::text AS paid_total,
         COALESCE(SUM(refund_amount) FILTER (WHERE refund_status IN ('pending_approval', 'approved')), 0)::text AS pending_total
       FROM finance_refunds
       WHERE payment_id = $1`,
      [paymentId],
    ),
  ]);

  const summary = computePaymentRefundDispositionSummary({
    paymentAmount: pay.amount,
    activeAllocatedAmount: allocRes.rows[0]?.active_allocated ?? '0.00',
    unallocatedAmount: pay.unallocated_amount,
    creditedToWalletAmount: pay.credited_to_wallet_amount,
    previousPaidRefundAmount: refundRes.rows[0]?.paid_total ?? '0.00',
    pendingOrApprovedRefundAmount: refundRes.rows[0]?.pending_total ?? '0.00',
    isReversed: pay.status === 'reversed',
  });

  return {
    paymentId: pay.id,
    receiptNumber: pay.receipt_number,
    studentId: pay.student_id,
    status: pay.status,
    accountingStatus: pay.accounting_status,
    ...summary,
  };
}

/**
 * Validates refund source lineage and committed refund totals inside a DB transaction.
 */
async function validateAndLockRefundSourceTx(
  client: PoolClient,
  params: {
    studentId: string;
    paymentId: string | null;
    sourceType: RefundSourceType;
    sourceReferenceId: string;
    requestedAmount: string;
    excludeRefundId?: string | null;
  },
): Promise<{
  grossAvailableAmount: string;
  accountingStatus: string;
  invoiceId: string | null;
  walletId: string | null;
}> {
  const existingParams: unknown[] = [params.sourceType, params.sourceReferenceId];
  let excludeClause = '';
  if (params.excludeRefundId) {
    existingParams.push(params.excludeRefundId);
    excludeClause = `AND id <> $${existingParams.length}`;
  }
  const committedRes = await client.query<{ refund_amount: string }>(
    `SELECT refund_amount::text
     FROM finance_refunds
     WHERE source_type = $1
       AND source_reference_id = $2
       AND refund_status IN ('pending_approval', 'approved', 'paid')
       ${excludeClause}`,
    existingParams,
  );
  const committedAmounts = committedRes.rows.map((r) => r.refund_amount);

  if (params.sourceType === 'unallocated_payment') {
    const payRes = await client.query<{
      id: string;
      student_id: string;
      status: string;
      accounting_status: string;
      unallocated_amount: string;
      journal_entry_id: string | null;
    }>(
      `SELECT id, student_id, status, accounting_status, unallocated_amount::text, journal_entry_id
       FROM fee_payments WHERE id = $1 FOR UPDATE`,
      [params.sourceReferenceId],
    );
    const pay = payRes.rows[0];
    if (!pay || pay.student_id !== params.studentId) {
      throw new AppError(404, 'REFUND_SOURCE_NOT_FOUND', 'Payment source not found for this student.');
    }
    if (params.paymentId && params.paymentId !== pay.id) {
      throw new AppError(400, 'REFUND_SOURCE_MISMATCH', 'paymentId must match sourceReferenceId for unallocated_payment refunds.');
    }
    if (pay.status === 'reversed') {
      throw new AppError(409, 'PAYMENT_ALREADY_REVERSED', 'Reversed payments cannot be refunded.');
    }
    if (pay.accounting_status !== 'gl_posted' || !pay.journal_entry_id) {
      throw new AppError(
        409,
        'LEGACY_REFUND_REQUIRES_GL_CUTOVER',
        'Refunds require GL-posted payment entries so payout journals remain reconciled.',
      );
    }

    computeRefundSourceAvailability({
      sourceType: 'unallocated_payment',
      grossAvailableAmount: pay.unallocated_amount,
      existingCommittedRefundAmounts: committedAmounts,
      requestedAmount: params.requestedAmount,
    });
    return {
      grossAvailableAmount: pay.unallocated_amount,
      accountingStatus: pay.accounting_status,
      invoiceId: null,
      walletId: null,
    };
  }

  if (params.sourceType === 'wallet_credit') {
    const txRes = await client.query<{
      id: string;
      wallet_id: string;
      student_id: string;
      direction: string;
      transaction_type: string;
      amount: string;
    }>(
      `SELECT id, wallet_id, student_id, direction, transaction_type, amount::text
       FROM credit_wallet_transactions WHERE id = $1`,
      [params.sourceReferenceId],
    );
    const tx = txRes.rows[0];
    if (!tx || tx.student_id !== params.studentId) {
      throw new AppError(404, 'REFUND_SOURCE_NOT_FOUND', 'Wallet credit transaction not found for this student.');
    }
    if (tx.direction !== 'credit' || tx.transaction_type === 'reversal') {
      throw new AppError(400, 'INVALID_WALLET_REFUND_SOURCE', 'Refund source must be a valid wallet credit transaction.');
    }
    const wallet = await lockOrCreateWalletTx(client, params.studentId, params.studentId, { createIfMissing: false });
    const derivedBal = await getDerivedWalletBalanceTx(client, wallet.id);
    assertWalletCanDebit({
      walletStatus: wallet.status,
      derivedBalance: derivedBal,
      debitMagnitude: params.requestedAmount,
      actionLabel: 'wallet refund',
    });
    // Also ensure cumulative refunds against this specific credit tx do not exceed it.
    computeRefundSourceAvailability({
      sourceType: 'wallet_credit',
      grossAvailableAmount: tx.amount,
      existingCommittedRefundAmounts: committedAmounts,
      requestedAmount: params.requestedAmount,
    });
    // And ensure total pending/approved wallet refunds do not exceed derived wallet balance.
    const pendingWalletRes = await client.query<{ refund_amount: string }>(
      `SELECT refund_amount::text FROM finance_refunds
       WHERE student_id = $1 AND source_type = 'wallet_credit'
         AND refund_status = 'pending_approval'
         ${params.excludeRefundId ? 'AND id <> $2' : ''}`,
      params.excludeRefundId ? [params.studentId, params.excludeRefundId] : [params.studentId],
    );
    computeRefundSourceAvailability({
      sourceType: 'wallet_credit',
      grossAvailableAmount: derivedBal,
      existingCommittedRefundAmounts: pendingWalletRes.rows.map((r) => r.refund_amount),
      requestedAmount: params.requestedAmount,
    });
    return {
      grossAvailableAmount: derivedBal,
      accountingStatus: 'gl_posted',
      invoiceId: null,
      walletId: wallet.id,
    };
  }

  // payment_allocation source: verify linked allocation & single/multi invoice GL recognition.
  const allocRes = await client.query<{
    id: string;
    payment_id: string | null;
    student_id: string;
    status: string;
    total_allocated_amount: string;
    journal_entry_id: string | null;
  }>(
    `SELECT id, payment_id, student_id, status, total_allocated_amount::text, journal_entry_id
     FROM payment_allocations WHERE id = $1 FOR UPDATE`,
    [params.sourceReferenceId],
  );
  const alloc = allocRes.rows[0];
  if (!alloc || alloc.student_id !== params.studentId) {
    throw new AppError(404, 'REFUND_SOURCE_NOT_FOUND', 'Payment allocation source not found for this student.');
  }
  if (alloc.status !== 'active') {
    throw new AppError(409, 'ALLOCATION_NOT_ACTIVE', 'Only active payment allocations can be refunded.');
  }
  if (params.paymentId && alloc.payment_id !== params.paymentId) {
    throw new AppError(400, 'REFUND_SOURCE_MISMATCH', 'Allocation does not belong to the specified payment.');
  }
  if (!alloc.journal_entry_id) {
    throw new AppError(
      409,
      'LEGACY_REFUND_REQUIRES_GL_CUTOVER',
      'Allocated payment refunds require GL-posted allocations to maintain accounting integrity.',
    );
  }

  const invRes = await client.query<{ invoice_id: string; accounting_status: string }>(
    `SELECT DISTINCT pai.invoice_id, inv.accounting_status
     FROM payment_allocation_items pai
     INNER JOIN student_fee_invoices inv ON inv.id = pai.invoice_id
     WHERE pai.allocation_id = $1 AND pai.status = 'active'
     ORDER BY pai.invoice_id ASC`,
    [alloc.id],
  );
  if (invRes.rows.length === 0) {
    throw new AppError(409, 'ALLOCATION_HAS_NO_ITEMS', 'Allocation has no active invoice line items.');
  }
  if (invRes.rows.some((r) => r.accounting_status !== 'gl_posted')) {
    throw new AppError(
      409,
      'LEGACY_REFUND_REQUIRES_GL_CUTOVER',
      'One or more allocated invoices lack verified GL recognition.',
    );
  }
  if (invRes.rows.length > 1) {
    throw new AppError(
      409,
      'MULTI_INVOICE_ALLOCATION_REFUND_UNSUPPORTED',
      'Multi-invoice allocations should be reversed via approval before refunding from unallocated receipts.',
    );
  }

  computeRefundSourceAvailability({
    sourceType: 'payment_allocation',
    grossAvailableAmount: alloc.total_allocated_amount,
    existingCommittedRefundAmounts: committedAmounts,
    requestedAmount: params.requestedAmount,
  });

  return {
    grossAvailableAmount: alloc.total_allocated_amount,
    accountingStatus: 'gl_posted',
    invoiceId: invRes.rows[0]!.invoice_id,
    walletId: null,
  };
}

/**
 * Step 1: Submit a refund request (does NOT move funds or post journals).
 */
export async function createRefundRequest(
  input: {
    studentId: string;
    paymentId?: string | null;
    sourceType: RefundSourceType;
    sourceReferenceId: string;
    amount: string | number;
    reason: string;
    idempotencyKey: string | null;
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    if (input.idempotencyKey) {
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtext('refund_idem:' || $1::text))`,
        [input.idempotencyKey],
      );
      const existing = await client.query<{
        id: string;
        refund_number: string;
        approval_request_id: string;
        refund_status: RefundStatus;
      }>(
        `SELECT id, refund_number, approval_request_id, refund_status
         FROM finance_refunds WHERE idempotency_key = $1`,
        [input.idempotencyKey],
      );
      if (existing.rows[0]) {
        return {
          refundId: existing.rows[0].id,
          refundNumber: existing.rows[0].refund_number,
          approvalRequestId: existing.rows[0].approval_request_id,
          status: existing.rows[0].refund_status,
          alreadyExisted: true,
        };
      }
    }

    const amountFormatted = fromMinorUnits(toMinorUnits(input.amount));
    await validateAndLockRefundSourceTx(client, {
      studentId: input.studentId,
      paymentId: input.paymentId ?? null,
      sourceType: input.sourceType,
      sourceReferenceId: input.sourceReferenceId,
      requestedAmount: amountFormatted,
    });

    const today = new Date().toISOString().slice(0, 10);
    const refundNumber = await nextRefundSequenceTx(client, today);

    const approval = await createApprovalRequestTx(
      client,
      {
        requestType: 'refund',
        targetType: 'finance_refund',
        targetId: null,
        amount: amountFormatted,
        reason: input.reason,
        payload: {
          refundNumber,
          studentId: input.studentId,
          paymentId: input.paymentId ?? null,
          sourceType: input.sourceType,
          sourceReferenceId: input.sourceReferenceId,
          amount: amountFormatted,
        },
        supersedesRequestId: null,
      },
      meta,
    );

    const ins = await client.query<{ id: string }>(
      `INSERT INTO finance_refunds (
         refund_number, payment_id, student_id, refund_amount, refund_reason,
         refund_status, approval_request_id, source_type, source_reference_id,
         requested_by, idempotency_key
       ) VALUES ($1, $2, $3, $4::numeric, $5, 'pending_approval', $6, $7, $8, $9, $10)
       RETURNING id`,
      [
        refundNumber,
        input.sourceType === 'wallet_credit' ? null : (input.paymentId ?? null),
        input.studentId,
        amountFormatted,
        input.reason,
        approval.id,
        input.sourceType,
        input.sourceReferenceId,
        meta.actorUserId,
        input.idempotencyKey,
      ],
    );
    const refundId = ins.rows[0]!.id;

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'finance_refund_requested',
      targetType: 'finance_refund',
      targetId: refundId,
      severity: 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        refundNumber,
        approvalRequestId: approval.id,
        studentId: input.studentId,
        paymentId: input.paymentId ?? null,
        sourceType: input.sourceType,
        sourceReferenceId: input.sourceReferenceId,
        amount: amountFormatted,
      },
    });

    return {
      refundId,
      refundNumber,
      approvalRequestId: approval.id,
      approvalRequestNumber: approval.requestNumber,
      status: 'pending_approval' as const,
      alreadyExisted: false,
    };
  });
}

/**
 * Step 2 (inside maker/checker approval transaction):
 * Reserves funds in Refunds Payable (2300) and moves finance_refunds to 'approved'.
 * Actual Cash/Bank/MFS payout is executed separately via executeApprovedRefund().
 */
export async function approveRefundApprovalTx(
  client: PoolClient,
  approvalRequestId: string,
  actor: ActorAuthContext,
  meta: FinanceMeta,
): Promise<Record<string, unknown>> {
  const refRes = await client.query<{
    id: string;
    refund_number: string;
    payment_id: string | null;
    student_id: string;
    refund_amount: string;
    refund_reason: string;
    refund_status: RefundStatus;
    source_type: RefundSourceType;
    source_reference_id: string;
    requested_by: string;
  }>(
    `SELECT id, refund_number, payment_id, student_id, refund_amount::text, refund_reason,
            refund_status, source_type, source_reference_id, requested_by
     FROM finance_refunds
     WHERE approval_request_id = $1
     FOR UPDATE`,
    [approvalRequestId],
  );
  const refund = refRes.rows[0];
  if (!refund) {
    throw new AppError(404, 'REFUND_NOT_FOUND', 'Linked refund record not found for this approval request.');
  }
  if (refund.refund_status !== 'pending_approval') {
    throw new AppError(409, 'REFUND_NOT_PENDING', `Refund is already in status ${refund.refund_status}.`);
  }
  if (refund.requested_by === actor.userId) {
    throw new AppError(403, 'SELF_APPROVAL_FORBIDDEN', 'Requester cannot approve their own refund request.');
  }

  const sourceInfo = await validateAndLockRefundSourceTx(client, {
    studentId: refund.student_id,
    paymentId: refund.payment_id,
    sourceType: refund.source_type,
    sourceReferenceId: refund.source_reference_id,
    requestedAmount: refund.refund_amount,
    excludeRefundId: refund.id,
  });

  const refundsPayableLedgerId = await resolveLedgerIdByCodeTx(
    client,
    REFUND_SYSTEM_LEDGER_CODES.REFUNDS_PAYABLE,
  );
  const debitLedgerCode =
    refund.source_type === 'wallet_credit'
      ? REFUND_SYSTEM_LEDGER_CODES.STUDENT_WALLET_LIABILITY
      : refund.source_type === 'unallocated_payment'
        ? REFUND_SYSTEM_LEDGER_CODES.UNALLOCATED_RECEIPTS
        : REFUND_SYSTEM_LEDGER_CODES.STUDENT_AR;
  const debitLedgerAccountId = await resolveLedgerIdByCodeTx(client, debitLedgerCode);

  const today = new Date().toISOString().slice(0, 10);
  const { lines, totalAmount } = buildRefundAccrualJournalLines({
    sourceType: refund.source_type,
    studentId: refund.student_id,
    refundNumber: refund.refund_number,
    debitLedgerAccountId,
    refundsPayableLedgerId,
    amount: refund.refund_amount,
  });

  const accrualJe = await postJournalEntryTx(
    client,
    {
      entryDate: today,
      sourceType: 'refund',
      sourceId: refund.id,
      description: `Refund approved accrual ${refund.refund_number} (${refund.source_type})`.slice(0, 400),
      idempotencyKey: `refund_accrual:${refund.id}`,
      approvalRequestId,
      approvedBy: actor.userId,
      allowControlAccounts: true,
      allowSoftClosedOverride: canOverrideSoftClosed(actor),
      lines,
    },
    meta,
  );

  // Immediately debit wallet or restore invoice balance so the reserved funds cannot be double-spent before payout.
  if (refund.source_type === 'wallet_credit' && sourceInfo.walletId) {
    const debitMinor = toMinorUnits(totalAmount);
    await client.query(
      `INSERT INTO credit_wallet_transactions (
         wallet_id, student_id, transaction_type, direction, amount,
         journal_entry_id, approval_request_id, idempotency_key, reason, created_by
       ) VALUES ($1, $2, 'refund', 'debit', $3::numeric, $4, $5, $6, $7, $8)`,
      [
        sourceInfo.walletId,
        refund.student_id,
        fromMinorUnits(-debitMinor),
        accrualJe.id,
        approvalRequestId,
        `wallet_refund_reserve:${refund.id}`,
        `Refund reserved ${refund.refund_number}: ${refund.refund_reason}`.slice(0, 300),
        actor.userId,
      ],
    );
  } else if (refund.source_type === 'unallocated_payment' && refund.payment_id) {
    await client.query(
      `UPDATE fee_payments
       SET unallocated_amount = GREATEST(unallocated_amount - $2::numeric, 0),
           updated_at = NOW()
       WHERE id = $1`,
      [refund.payment_id, totalAmount],
    );
  } else if (refund.source_type === 'payment_allocation' && sourceInfo.invoiceId) {
    const invRes = await client.query<{
      id: string;
      net_amount: string;
      paid_amount: string;
      due_date: Date | string;
      status: InvoiceStatus;
    }>(
      `SELECT id, net_amount::text, paid_amount::text, due_date, status
       FROM student_fee_invoices WHERE id = $1 FOR UPDATE`,
      [sourceInfo.invoiceId],
    );
    const inv = invRes.rows[0]!;
    const refundMinor = toMinorUnits(totalAmount);
    const nextPaidMinor = toMinorUnits(inv.paid_amount) - refundMinor;
    const safePaidMinor = nextPaidMinor < 0n ? 0n : nextPaidMinor;
    const nextBalanceMinor = toMinorUnits(inv.net_amount) - safePaidMinor;
    const nextStatus = computeInvoiceNextStatus({
      nextPaidMinor: safePaidMinor,
      nextBalanceMinor,
      isPastDue: toIsoDate(inv.due_date) < today,
    });
    await client.query(
      `UPDATE student_fee_invoices
       SET paid_amount = $2::numeric, balance_amount = $3::numeric, status = $4, updated_at = NOW()
       WHERE id = $1`,
      [inv.id, fromMinorUnits(safePaidMinor), fromMinorUnits(nextBalanceMinor), nextStatus],
    );
    if (nextBalanceMinor > 0n) {
      await client.query(
        `UPDATE library_fines
         SET status = 'invoiced', updated_at = NOW()
         WHERE finance_invoice_id = $1 AND status = 'settled'`,
        [inv.id],
      );
    }
  }

  await client.query(
    `UPDATE finance_refunds
     SET refund_status = 'approved',
         approved_by = $2,
         approved_at = NOW(),
         journal_entry_id = $3,
         updated_at = NOW()
     WHERE id = $1`,
    [refund.id, actor.userId, accrualJe.id],
  );

  await writeAuditLog(client, {
    actorUserId: meta.actorUserId,
    eventType: 'finance_refund_approved',
    targetType: 'finance_refund',
    targetId: refund.id,
    severity: 'warning',
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    metadata: {
      refundNumber: refund.refund_number,
      accrualJournalEntryId: accrualJe.id,
      accrualJournalEntryNumber: accrualJe.entryNumber,
      amount: totalAmount,
      sourceType: refund.source_type,
    },
  });

  return {
    refundId: refund.id,
    refundNumber: refund.refund_number,
    refundStatus: 'approved',
    accrualJournalEntryId: accrualJe.id,
    accrualJournalEntryNumber: accrualJe.entryNumber,
    payoutRequired: true,
  };
}

export async function rejectRefundApprovalTx(
  client: PoolClient,
  approvalRequestId: string,
  reason: string | null,
  meta: FinanceMeta,
): Promise<void> {
  const refRes = await client.query<{ id: string; refund_number: string; refund_status: RefundStatus }>(
    `SELECT id, refund_number, refund_status FROM finance_refunds WHERE approval_request_id = $1 FOR UPDATE`,
    [approvalRequestId],
  );
  const refund = refRes.rows[0];
  if (!refund || refund.refund_status !== 'pending_approval') return;

  await client.query(
    `UPDATE finance_refunds SET refund_status = 'rejected', updated_at = NOW() WHERE id = $1`,
    [refund.id],
  );
  await writeAuditLog(client, {
    actorUserId: meta.actorUserId,
    eventType: 'finance_refund_rejected',
    targetType: 'finance_refund',
    targetId: refund.id,
    severity: 'info',
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    metadata: { refundNumber: refund.refund_number, reason },
  });
}

/**
 * Step 3: Separate payout execution after independent approval.
 * Posts DR 2300 Refunds Payable / CR selected Cash/Bank/MFS ledger account,
 * inserts financial_account_transactions outflow, updates payment refunded_amount/status,
 * transitions finance_refunds -> 'paid' and finance_approval_requests -> 'executed'.
 */
export async function executeApprovedRefund(
  refundId: string,
  input: {
    payoutFinancialAccountId: string;
    payoutDate: string;
    externalReference: string | null;
  },
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const refRes = await client.query<{
      id: string;
      refund_number: string;
      payment_id: string | null;
      student_id: string;
      refund_amount: string;
      refund_status: RefundStatus;
      approval_request_id: string;
      journal_entry_id: string | null;
      source_type: RefundSourceType;
    }>(
      `SELECT id, refund_number, payment_id, student_id, refund_amount::text,
              refund_status, approval_request_id, journal_entry_id, source_type
       FROM finance_refunds
       WHERE id = $1
       FOR UPDATE`,
      [refundId],
    );
    const refund = refRes.rows[0];
    if (!refund) {
      throw new AppError(404, 'REFUND_NOT_FOUND', 'Refund record not found.');
    }
    if (refund.refund_status === 'paid') {
      throw new AppError(409, 'REFUND_ALREADY_PAID', 'This refund has already been paid out.');
    }
    if (refund.refund_status !== 'approved') {
      throw new AppError(
        409,
        'REFUND_NOT_APPROVED',
        `Refund must be approved before payout execution (current status: ${refund.refund_status}).`,
      );
    }

    // Lock payout financial account and verify balance policy.
    const accRes = await client.query<{
      id: string;
      code: string;
      name: string;
      ledger_account_id: string;
      status: string;
      allow_negative_balance: boolean;
      current_balance: string;
    }>(
      `SELECT fa.id, fa.code, fa.name, fa.ledger_account_id, fa.status, fa.allow_negative_balance,
              COALESCE(vb.current_balance, 0)::numeric(14,2)::text AS current_balance
       FROM financial_accounts fa
       LEFT JOIN v_financial_account_balances vb ON vb.financial_account_id = fa.id
       WHERE fa.id = $1
       FOR UPDATE OF fa`,
      [input.payoutFinancialAccountId],
    );
    const finAcc = accRes.rows[0];
    if (!finAcc) {
      throw new AppError(404, 'FINANCIAL_ACCOUNT_NOT_FOUND', 'Payout financial account not found.');
    }
    if (finAcc.status !== 'active') {
      throw new AppError(409, 'FINANCIAL_ACCOUNT_INACTIVE', `Financial account ${finAcc.code} is not active.`);
    }
    const amountMinor = toMinorUnits(refund.refund_amount);
    const accBalMinor = toMinorUnits(finAcc.current_balance);
    if (!finAcc.allow_negative_balance && amountMinor > accBalMinor) {
      throw new AppError(
        409,
        'INSUFFICIENT_ACCOUNT_BALANCE',
        `Financial account ${finAcc.code} has insufficient balance (${fromMinorUnits(accBalMinor)}) for payout of ${fromMinorUnits(amountMinor)}.`,
      );
    }

    const refundsPayableLedgerId = await resolveLedgerIdByCodeTx(
      client,
      REFUND_SYSTEM_LEDGER_CODES.REFUNDS_PAYABLE,
    );
    const { lines, totalAmount } = buildRefundPayoutJournalLines({
      studentId: refund.student_id,
      refundNumber: refund.refund_number,
      financialAccountId: finAcc.id,
      financialAccountLedgerId: finAcc.ledger_account_id,
      refundsPayableLedgerId,
      amount: refund.refund_amount,
    });

    const payoutJe = await postJournalEntryTx(
      client,
      {
        entryDate: input.payoutDate,
        sourceType: 'refund',
        sourceId: refund.id,
        description: `Refund payout executed ${refund.refund_number} via ${finAcc.code}`.slice(0, 400),
        idempotencyKey: `refund_payout:${refund.id}`,
        approvalRequestId: refund.approval_request_id,
        approvedBy: actor.userId,
        allowControlAccounts: true,
        allowSoftClosedOverride: canOverrideSoftClosed(actor),
        lines,
      },
      meta,
    );

    const signedOutflow = signedAccountTransactionAmount('outflow', totalAmount);
    await client.query(
      `INSERT INTO financial_account_transactions (
         financial_account_id, journal_entry_id, transaction_date,
         direction, amount, source_type, source_id, external_reference, description, recorded_by
       ) VALUES ($1, $2, $3::date, 'outflow', $4::numeric, 'refund', $5, $6, $7, $8)`,
      [
        finAcc.id,
        payoutJe.id,
        input.payoutDate,
        signedOutflow,
        refund.id,
        input.externalReference,
        `Refund payout ${refund.refund_number}`.slice(0, 300),
        meta.actorUserId,
      ],
    );

    if (refund.payment_id) {
      const payRes = await client.query<{ amount: string; refunded_amount: string; status: string }>(
        `SELECT amount::text, refunded_amount::text, status FROM fee_payments WHERE id = $1 FOR UPDATE`,
        [refund.payment_id],
      );
      const pay = payRes.rows[0];
      if (pay && pay.status !== 'reversed') {
        const nextRefundedMinor = toMinorUnits(pay.refunded_amount) + amountMinor;
        const nextStatus =
          nextRefundedMinor >= toMinorUnits(pay.amount) ? 'refunded' : 'partially_refunded';
        await client.query(
          `UPDATE fee_payments
           SET refunded_amount = $2::numeric, status = $3, updated_at = NOW()
           WHERE id = $1`,
          [refund.payment_id, fromMinorUnits(nextRefundedMinor), nextStatus],
        );
      }
    }

    await client.query(
      `UPDATE finance_refunds
       SET refund_status = 'paid',
           payout_financial_account_id = $2,
           payout_journal_entry_id = $3,
           paid_by = $4,
           paid_at = NOW(),
           updated_at = NOW()
       WHERE id = $1`,
      [refund.id, finAcc.id, payoutJe.id, actor.userId],
    );

    const executionResult = {
      refundId: refund.id,
      refundNumber: refund.refund_number,
      payoutFinancialAccountId: finAcc.id,
      payoutJournalEntryId: payoutJe.id,
      payoutJournalEntryNumber: payoutJe.entryNumber,
      paidAmount: totalAmount,
    };

    await client.query(
      `UPDATE finance_approval_requests
       SET status = 'executed',
           executed_at = NOW(),
           executed_by = $2,
           execution_result_json = $3::jsonb,
           updated_at = NOW()
       WHERE id = $1`,
      [refund.approval_request_id, actor.userId, JSON.stringify(executionResult)],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'finance_refund_executed',
      targetType: 'finance_refund',
      targetId: refund.id,
      severity: 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: executionResult,
    });

    return {
      ...executionResult,
      refundStatus: 'paid' as const,
    };
  });
}

export async function approveRefundById(
  refundId: string,
  reason: string | null,
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
  const res = await query<{ approval_request_id: string }>(
    `SELECT approval_request_id FROM finance_refunds WHERE id = $1`,
    [refundId],
  );
  if (!res.rows[0]) {
    throw new AppError(404, 'REFUND_NOT_FOUND', 'Refund record not found.');
  }
  return decideApprovalRequest(
    res.rows[0].approval_request_id,
    { action: 'approve', reason },
    actor,
    meta,
  );
}

export async function rejectRefundById(
  refundId: string,
  reason: string,
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
  const res = await query<{ approval_request_id: string }>(
    `SELECT approval_request_id FROM finance_refunds WHERE id = $1`,
    [refundId],
  );
  if (!res.rows[0]) {
    throw new AppError(404, 'REFUND_NOT_FOUND', 'Refund record not found.');
  }
  return decideApprovalRequest(
    res.rows[0].approval_request_id,
    { action: 'reject', reason },
    actor,
    meta,
  );
}

export async function listRefunds(
  filters: {
    studentId?: string;
    paymentId?: string;
    status?: RefundStatus;
    sourceType?: RefundSourceType;
    page: number;
    pageSize: number;
  },
  actor: ActorAuthContext,
) {
  const isFamily = actor.role === 'student' || actor.role === 'parent';
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (isFamily) {
    params.push(actor.userId);
    const clause = buildFinanceOwnershipClause(actor.role, params.length);
    if (clause) conditions.push(`(${clause})`);
  }
  if (filters.studentId) {
    params.push(filters.studentId);
    conditions.push(`r.student_id = $${params.length}`);
  }
  if (filters.paymentId) {
    params.push(filters.paymentId);
    conditions.push(`r.payment_id = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    conditions.push(`r.refund_status = $${params.length}`);
  }
  if (filters.sourceType) {
    params.push(filters.sourceType);
    conditions.push(`r.source_type = $${params.length}`);
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const countRes = await query<{ total: string }>(
    `SELECT COUNT(*)::text AS total
     FROM finance_refunds r
     INNER JOIN students st ON st.id = r.student_id
     ${whereSql}`,
    params,
  );
  const total = Number(countRes.rows[0]?.total ?? 0);
  const offset = (filters.page - 1) * filters.pageSize;

  const rowsRes = await query<{
    id: string;
    refund_number: string;
    payment_id: string | null;
    receipt_number: string | null;
    student_id: string;
    student_name: string;
    student_code: string;
    refund_amount: string;
    refund_reason: string;
    refund_status: RefundStatus;
    source_type: RefundSourceType;
    source_reference_id: string;
    approval_request_id: string;
    requested_by: string;
    requested_by_name: string | null;
    approved_by_name: string | null;
    paid_by_name: string | null;
    payout_account_code: string | null;
    payout_account_masked: string | null;
    requested_at: Date | string;
    approved_at: Date | string | null;
    paid_at: Date | string | null;
  }>(
    `SELECT r.id, r.refund_number, r.payment_id, fp.receipt_number,
            r.student_id, st.full_name AS student_name, st.student_code,
            r.refund_amount::text, r.refund_reason, r.refund_status,
            r.source_type, r.source_reference_id, r.approval_request_id,
            r.requested_by, ur.full_name AS requested_by_name,
            ua.full_name AS approved_by_name, up.full_name AS paid_by_name,
            fa.code AS payout_account_code, fa.account_number_masked AS payout_account_masked,
            r.requested_at, r.approved_at, r.paid_at
     FROM finance_refunds r
     INNER JOIN students st ON st.id = r.student_id
     LEFT JOIN fee_payments fp ON fp.id = r.payment_id
     LEFT JOIN users ur ON ur.id = r.requested_by
     LEFT JOIN users ua ON ua.id = r.approved_by
     LEFT JOIN users up ON up.id = r.paid_by
     LEFT JOIN financial_accounts fa ON fa.id = r.payout_financial_account_id
     ${whereSql}
     ORDER BY (r.refund_status = 'pending_approval') DESC, r.requested_at DESC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, filters.pageSize, offset],
  );

  return {
    items: rowsRes.rows.map((r) => ({
      id: r.id,
      refundNumber: r.refund_number,
      paymentId: r.payment_id,
      receiptNumber: r.receipt_number,
      studentId: r.student_id,
      studentName: r.student_name,
      studentCode: r.student_code,
      refundAmount: fromMinorUnits(toMinorUnits(r.refund_amount)),
      refundReason: r.refund_reason,
      refundStatus: r.refund_status,
      sourceType: r.source_type,
      sourceReferenceId: r.source_reference_id,
      approvalRequestId: r.approval_request_id,
      requestedBy: r.requested_by,
      requestedByName: r.requested_by_name,
      approvedByName: r.approved_by_name,
      paidByName: r.paid_by_name,
      payoutAccountCode: r.payout_account_code,
      payoutAccountMasked: r.payout_account_masked,
      requestedAt: toIsoTimestamp(r.requested_at),
      approvedAt: r.approved_at ? toIsoTimestamp(r.approved_at) : null,
      paidAt: r.paid_at ? toIsoTimestamp(r.paid_at) : null,
    })),
    page: filters.page,
    pageSize: filters.pageSize,
    total,
  };
}

export async function getRefundDetail(refundId: string, actor: ActorAuthContext) {
  const res = await query<{
    id: string;
    refund_number: string;
    payment_id: string | null;
    receipt_number: string | null;
    student_id: string;
    student_name: string;
    student_code: string;
    refund_amount: string;
    refund_reason: string;
    refund_status: RefundStatus;
    source_type: RefundSourceType;
    source_reference_id: string;
    approval_request_id: string;
    journal_entry_id: string | null;
    payout_journal_entry_id: string | null;
    payout_financial_account_id: string | null;
    payout_account_code: string | null;
    payout_account_name: string | null;
    payout_account_masked: string | null;
    requested_by: string;
    requested_by_name: string | null;
    approved_by_name: string | null;
    paid_by_name: string | null;
    requested_at: Date | string;
    approved_at: Date | string | null;
    paid_at: Date | string | null;
  }>(
    `SELECT r.*, st.full_name AS student_name, st.student_code,
            fp.receipt_number,
            ur.full_name AS requested_by_name, ua.full_name AS approved_by_name, up.full_name AS paid_by_name,
            fa.code AS payout_account_code, fa.name AS payout_account_name, fa.account_number_masked AS payout_account_masked
     FROM finance_refunds r
     INNER JOIN students st ON st.id = r.student_id
     LEFT JOIN fee_payments fp ON fp.id = r.payment_id
     LEFT JOIN users ur ON ur.id = r.requested_by
     LEFT JOIN users ua ON ua.id = r.approved_by
     LEFT JOIN users up ON up.id = r.paid_by
     LEFT JOIN financial_accounts fa ON fa.id = r.payout_financial_account_id
     WHERE r.id = $1`,
    [refundId],
  );
  const r = res.rows[0];
  if (!r) {
    throw new AppError(404, 'REFUND_NOT_FOUND', 'Refund record not found.');
  }
  await assertStudentOwnership(r.student_id, actor);
  return {
    id: r.id,
    refundNumber: r.refund_number,
    paymentId: r.payment_id,
    receiptNumber: r.receipt_number,
    studentId: r.student_id,
    studentName: r.student_name,
    studentCode: r.student_code,
    refundAmount: fromMinorUnits(toMinorUnits(r.refund_amount)),
    refundReason: r.refund_reason,
    refundStatus: r.refund_status,
    sourceType: r.source_type,
    sourceReferenceId: r.source_reference_id,
    approvalRequestId: r.approval_request_id,
    journalEntryId: r.journal_entry_id,
    payoutJournalEntryId: r.payout_journal_entry_id,
    payoutFinancialAccountId: r.payout_financial_account_id,
    payoutAccountCode: r.payout_account_code,
    payoutAccountName: r.payout_account_name,
    payoutAccountMasked: r.payout_account_masked,
    requestedBy: r.requested_by,
    requestedByName: r.requested_by_name,
    approvedByName: r.approved_by_name,
    paidByName: r.paid_by_name,
    requestedAt: toIsoTimestamp(r.requested_at),
    approvedAt: r.approved_at ? toIsoTimestamp(r.approved_at) : null,
    paidAt: r.paid_at ? toIsoTimestamp(r.paid_at) : null,
  };
}

export async function listStudentRefunds(studentId: string, actor: ActorAuthContext) {
  await assertStudentOwnership(studentId, actor);
  return listRefunds({ studentId, page: 1, pageSize: 100 }, actor);
}
