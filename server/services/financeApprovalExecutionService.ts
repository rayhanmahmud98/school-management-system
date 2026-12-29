import type { PoolClient } from 'pg';
import type { ApprovalRequestType, InvoiceStatus, WaiverType } from '../../shared/schemas/finance.ts';
import { AppError } from '../lib/errors.ts';
import { buildReversalLines, signedAccountTransactionAmount } from '../lib/financeAccounting.ts';
import {
  computeInvoiceNextStatus,
  sortIdsForDeterministicLocking,
} from '../lib/financePayments.ts';
import {
  REFUND_SYSTEM_LEDGER_CODES,
  assertWalletCanDebit,
  buildWaiverJournalLines,
} from '../lib/financeWalletRefund.ts';
import { fromMinorUnits, toMinorUnits } from '../lib/money.ts';
import { postJournalEntryTx, type ActorAuthContext } from '../repositories/accountingRepository.ts';
import type { FinanceMeta } from '../repositories/financeRepository.ts';
import { writeAuditLog } from '../repositories/userRepository.ts';
import { approveRefundApprovalTx, rejectRefundApprovalTx } from './financeRefundService.ts';
import {
  executeWalletAdjustmentApprovalTx,
  getDerivedWalletBalanceTx,
  lockOrCreateWalletTx,
  resolveLedgerIdByCodeTx,
} from './financeWalletService.ts';

function toIsoDate(value: Date | string | null | undefined): string {
  if (!value) return '';
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
}

function canOverrideSoftClosed(actor: ActorAuthContext): boolean {
  return actor.role === 'admin' || actor.permissions.includes('finance.periods.override');
}

async function fetchJournalLinesForReversalTx(client: PoolClient, journalEntryId: string) {
  const res = await client.query<{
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
     FROM journal_entry_lines
     WHERE journal_entry_id = $1
     ORDER BY line_number ASC`,
    [journalEntryId],
  );
  return res.rows.map((l) => ({
    ledgerAccountId: l.ledger_account_id,
    debitAmount: l.debit_amount,
    creditAmount: l.credit_amount,
    studentId: l.student_id,
    financialAccountId: l.financial_account_id,
    feeCategoryId: l.fee_category_id,
    memo: l.memo,
  }));
}

/**
 * Reverses a single active payment_allocations row and restores invoice balances atomically.
 * Reusable by both standalone allocation_reversal approvals and payment_reversal approvals.
 */
async function reverseAllocationRecordTx(
  client: PoolClient,
  params: {
    allocationId: string;
    reversalDate: string;
    reason: string;
    approvalRequestId: string;
    restorePaymentUnallocated: boolean;
  },
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
  const allocRes = await client.query<{
    id: string;
    payment_id: string | null;
    student_id: string;
    source_type: 'payment' | 'wallet';
    total_allocated_amount: string;
    status: string;
    journal_entry_id: string | null;
  }>(
    `SELECT id, payment_id, student_id, source_type, total_allocated_amount::text,
            status, journal_entry_id
     FROM payment_allocations WHERE id = $1 FOR UPDATE`,
    [params.allocationId],
  );
  const alloc = allocRes.rows[0];
  if (!alloc) {
    throw new AppError(404, 'ALLOCATION_NOT_FOUND', 'Payment allocation record not found.');
  }
  if (alloc.status !== 'active') {
    throw new AppError(409, 'ALLOCATION_ALREADY_REVERSED', 'This allocation has already been reversed.');
  }

  const itemsRes = await client.query<{
    id: string;
    invoice_id: string;
    allocated_amount: string;
  }>(
    `SELECT id, invoice_id, allocated_amount::text
     FROM payment_allocation_items
     WHERE allocation_id = $1 AND status = 'active'
     ORDER BY invoice_id ASC, id ASC`,
    [alloc.id],
  );

  // Sum amounts to restore per invoice and lock invoices in deterministic sorted order.
  const restoreByInvoice = new Map<string, bigint>();
  for (const item of itemsRes.rows) {
    const prev = restoreByInvoice.get(item.invoice_id) ?? 0n;
    restoreByInvoice.set(item.invoice_id, prev + toMinorUnits(item.allocated_amount));
  }
  const sortedInvoiceIds = sortIdsForDeterministicLocking(Array.from(restoreByInvoice.keys()));

  const restoredInvoices: Array<{ invoiceId: string; invoiceNumber: string; restoredAmount: string; nextBalance: string }> = [];
  for (const invId of sortedInvoiceIds) {
    const invRes = await client.query<{
      id: string;
      invoice_number: string;
      net_amount: string;
      paid_amount: string;
      due_date: Date | string;
      status: InvoiceStatus;
    }>(
      `SELECT id, invoice_number, net_amount::text, paid_amount::text, due_date, status
       FROM student_fee_invoices WHERE id = $1 FOR UPDATE`,
      [invId],
    );
    const inv = invRes.rows[0];
    if (!inv) continue;
    const restoreMinor = restoreByInvoice.get(invId) ?? 0n;
    const nextPaidMinor = toMinorUnits(inv.paid_amount) - restoreMinor;
    const safePaidMinor = nextPaidMinor < 0n ? 0n : nextPaidMinor;
    const nextBalanceMinor = toMinorUnits(inv.net_amount) - safePaidMinor;
    const nextStatus = computeInvoiceNextStatus({
      nextPaidMinor: safePaidMinor,
      nextBalanceMinor,
      isPastDue: toIsoDate(inv.due_date) < params.reversalDate,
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
    restoredInvoices.push({
      invoiceId: inv.id,
      invoiceNumber: inv.invoice_number,
      restoredAmount: fromMinorUnits(restoreMinor),
      nextBalance: fromMinorUnits(nextBalanceMinor),
    });
  }

  // Post reversing GL journal if original allocation had a journal entry.
  let reversalJeId: string | null = null;
  let reversalJeNumber: string | null = null;
  if (alloc.journal_entry_id) {
    const origLines = await fetchJournalLinesForReversalTx(client, alloc.journal_entry_id);
    const revJe = await postJournalEntryTx(
      client,
      {
        entryDate: params.reversalDate,
        sourceType: 'manual_reversal',
        sourceId: alloc.id,
        description: `Approved allocation reversal: ${params.reason}`.slice(0, 400),
        reversalOfEntryId: alloc.journal_entry_id,
        approvalRequestId: params.approvalRequestId,
        approvedBy: actor.userId,
        allowControlAccounts: true,
        allowSoftClosedOverride: canOverrideSoftClosed(actor),
        idempotencyKey: `alloc_rev:${alloc.id}`,
        lines: buildReversalLines(origLines, params.reason),
      },
      meta,
    );
    reversalJeId = revJe.id;
    reversalJeNumber = revJe.entryNumber;
  }

  await client.query(
    `UPDATE payment_allocation_items
     SET status = 'reversed', reversal_reason = $2, reversed_by = $3, reversed_at = NOW()
     WHERE allocation_id = $1 AND status = 'active'`,
    [alloc.id, params.reason, actor.userId],
  );
  await client.query(
    `UPDATE payment_allocations
     SET status = 'reversed',
         reversal_reason = $2,
         reversed_by = $3,
         reversed_at = NOW(),
         reversal_journal_entry_id = $4,
         reversal_approval_request_id = $5
     WHERE id = $1`,
    [alloc.id, params.reason, actor.userId, reversalJeId, params.approvalRequestId],
  );

  // Restore source balance (for standalone allocation reversal).
  if (params.restorePaymentUnallocated && alloc.source_type === 'payment' && alloc.payment_id) {
    await client.query(
      `UPDATE fee_payments
       SET unallocated_amount = unallocated_amount + $2::numeric, updated_at = NOW()
       WHERE id = $1 AND status <> 'reversed'`,
      [alloc.payment_id, alloc.total_allocated_amount],
    );
  } else if (params.restorePaymentUnallocated && alloc.source_type === 'wallet' && alloc.journal_entry_id && reversalJeId) {
    // Reverse linked wallet debit transaction.
    const wtxRes = await client.query<{
      id: string;
      wallet_id: string;
      student_id: string;
      amount: string;
    }>(
      `SELECT id, wallet_id, student_id, amount::text
       FROM credit_wallet_transactions
       WHERE journal_entry_id = $1 AND transaction_type = 'invoice_application'
       LIMIT 1`,
      [alloc.journal_entry_id],
    );
    const wtx = wtxRes.rows[0];
    if (wtx) {
      await client.query(
        `INSERT INTO credit_wallet_transactions (
           wallet_id, student_id, transaction_type, direction, amount,
           original_transaction_id, journal_entry_id, approval_request_id, idempotency_key, reason, created_by
         ) VALUES ($1, $2, 'reversal', 'credit', $3::numeric, $4, $5, $6, $7, $8, $9)`,
        [
          wtx.wallet_id,
          wtx.student_id,
          fromMinorUnits(-toMinorUnits(wtx.amount)),
          wtx.id,
          reversalJeId,
          params.approvalRequestId,
          `wallet_alloc_rev:${wtx.id}`,
          params.reason,
          actor.userId,
        ],
      );
    }
  }

  return {
    allocationId: alloc.id,
    reversalJournalEntryId: reversalJeId,
    reversalJournalEntryNumber: reversalJeNumber,
    restoredInvoices,
  };
}

/**
 * Atomically executes an approved payment_reversal request:
 * - Blocks reversal if any pending/approved/paid refunds exist on this payment.
 * - Reverses any overpayment wallet credits (verifying derived wallet balance >= credit).
 * - Reverses all active payment_allocations and restores invoice balances.
 * - Reverses payment confirmation journal and posts financial_account_transactions outflow.
 * - Preserves fee_payments, receipts, and receipt_print_logs permanently.
 */
async function executePaymentReversalApprovalTx(
  client: PoolClient,
  reqRow: {
    id: string;
    target_id: string | null;
    reason: string;
    payload_json: Record<string, unknown>;
  },
  actor: ActorAuthContext,
  meta: FinanceMeta,
): Promise<Record<string, unknown>> {
  const paymentId = reqRow.target_id ?? String(reqRow.payload_json.paymentId ?? '');
  const reversalDate =
    typeof reqRow.payload_json.reversalDate === 'string'
      ? reqRow.payload_json.reversalDate
      : new Date().toISOString().slice(0, 10);

  const payRes = await client.query<{
    id: string;
    receipt_number: string;
    student_id: string;
    invoice_id: string | null;
    amount: string;
    status: string;
    accounting_status: string;
    financial_account_id: string | null;
    journal_entry_id: string | null;
    reference_number: string | null;
  }>(
    `SELECT id, receipt_number, student_id, invoice_id, amount::text, status,
            accounting_status, financial_account_id, journal_entry_id, reference_number
     FROM fee_payments WHERE id = $1 FOR UPDATE`,
    [paymentId],
  );
  const pay = payRes.rows[0];
  if (!pay) {
    throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment record not found.');
  }
  if (pay.status === 'reversed') {
    throw new AppError(409, 'ALREADY_REVERSED', 'This payment has already been reversed.');
  }

  // Prevent reversing payments that already have committed refunds.
  const refCheck = await client.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt
     FROM finance_refunds
     WHERE payment_id = $1 AND refund_status IN ('pending_approval', 'approved', 'paid')`,
    [pay.id],
  );
  if (Number(refCheck.rows[0]?.cnt ?? 0) > 0) {
    throw new AppError(
      409,
      'PAYMENT_HAS_COMMITTED_REFUNDS',
      'Cannot reverse a payment that already has pending, approved, or paid refunds.',
    );
  }

  // 1. Reverse overpayment wallet credits derived from this payment.
  const walletCreditsRes = await client.query<{
    id: string;
    wallet_id: string;
    student_id: string;
    amount: string;
    journal_entry_id: string;
  }>(
    `SELECT t.id, t.wallet_id, t.student_id, t.amount::text, t.journal_entry_id
     FROM credit_wallet_transactions t
     WHERE t.related_payment_id = $1
       AND t.transaction_type = 'overpayment_credit'
       AND NOT EXISTS (
         SELECT 1 FROM credit_wallet_transactions rev
         WHERE rev.original_transaction_id = t.id AND rev.transaction_type = 'reversal'
       )
     ORDER BY t.created_at ASC`,
    [pay.id],
  );
  const reversedWalletTxIds: string[] = [];
  if (walletCreditsRes.rows.length > 0) {
    const wallet = await lockOrCreateWalletTx(client, pay.student_id, actor.userId, { createIfMissing: false });
    let totalCreditToReverseMinor = 0n;
    for (const wc of walletCreditsRes.rows) {
      totalCreditToReverseMinor += toMinorUnits(wc.amount);
    }
    const derivedBal = await getDerivedWalletBalanceTx(client, wallet.id);
    assertWalletCanDebit({
      walletStatus: wallet.status,
      derivedBalance: derivedBal,
      debitMagnitude: fromMinorUnits(totalCreditToReverseMinor),
      actionLabel: 'payment reversal wallet clawback',
    });

    for (const wc of walletCreditsRes.rows) {
      const origLines = await fetchJournalLinesForReversalTx(client, wc.journal_entry_id);
      const revJe = await postJournalEntryTx(
        client,
        {
          entryDate: reversalDate,
          sourceType: 'manual_reversal',
          sourceId: wc.id,
          description: `Wallet overpayment credit reversed for payment ${pay.receipt_number}`.slice(0, 400),
          reversalOfEntryId: wc.journal_entry_id,
          approvalRequestId: reqRow.id,
          approvedBy: actor.userId,
          allowControlAccounts: true,
          allowSoftClosedOverride: canOverrideSoftClosed(actor),
          idempotencyKey: `pay_rev_wallet:${wc.id}`,
          lines: buildReversalLines(origLines, reqRow.reason),
        },
        meta,
      );
      const revTx = await client.query<{ id: string }>(
        `INSERT INTO credit_wallet_transactions (
           wallet_id, student_id, transaction_type, direction, amount,
           original_transaction_id, journal_entry_id, approval_request_id, idempotency_key, reason, created_by
         ) VALUES ($1, $2, 'reversal', 'debit', $3::numeric, $4, $5, $6, $7, $8, $9)
         RETURNING id`,
        [
          wc.wallet_id,
          wc.student_id,
          fromMinorUnits(-toMinorUnits(wc.amount)),
          wc.id,
          revJe.id,
          reqRow.id,
          `pay_rev_wallet_tx:${wc.id}`,
          `Reversed with payment ${pay.receipt_number}: ${reqRow.reason}`.slice(0, 300),
          actor.userId,
        ],
      );
      reversedWalletTxIds.push(revTx.rows[0]!.id);
    }
  }

  // 2. Reverse all active allocations linked to this payment.
  const allocsRes = await client.query<{ id: string }>(
    `SELECT id FROM payment_allocations
     WHERE payment_id = $1 AND status = 'active'
     ORDER BY created_at DESC`,
    [pay.id],
  );
  const reversedAllocations = [];
  for (const a of allocsRes.rows) {
    reversedAllocations.push(
      await reverseAllocationRecordTx(
        client,
        {
          allocationId: a.id,
          reversalDate,
          reason: reqRow.reason,
          approvalRequestId: reqRow.id,
          restorePaymentUnallocated: false,
        },
        actor,
        meta,
      ),
    );
  }

  // If this was a legacy single-invoice payment (no payment_allocations rows), restore invoice directly.
  if (reversedAllocations.length === 0 && pay.invoice_id) {
    const invRes = await client.query<{
      id: string;
      net_amount: string;
      paid_amount: string;
      due_date: Date | string;
      status: InvoiceStatus;
    }>(
      `SELECT id, net_amount::text, paid_amount::text, due_date, status
       FROM student_fee_invoices WHERE id = $1 FOR UPDATE`,
      [pay.invoice_id],
    );
    const inv = invRes.rows[0];
    if (inv) {
      const nextPaidMinor = toMinorUnits(inv.paid_amount) - toMinorUnits(pay.amount);
      const safePaidMinor = nextPaidMinor < 0n ? 0n : nextPaidMinor;
      const nextBalMinor = toMinorUnits(inv.net_amount) - safePaidMinor;
      const nextStatus = computeInvoiceNextStatus({
        nextPaidMinor: safePaidMinor,
        nextBalanceMinor: nextBalMinor,
        isPastDue: toIsoDate(inv.due_date) < reversalDate,
      });
      await client.query(
        `UPDATE student_fee_invoices
         SET paid_amount = $2::numeric, balance_amount = $3::numeric, status = $4, updated_at = NOW()
         WHERE id = $1`,
        [inv.id, fromMinorUnits(safePaidMinor), fromMinorUnits(nextBalMinor), nextStatus],
      );
      if (nextBalMinor > 0n) {
        await client.query(
          `UPDATE library_fines
           SET status = 'invoiced', updated_at = NOW()
           WHERE finance_invoice_id = $1 AND status = 'settled'`,
          [inv.id],
        );
      }
    }
  }

  // 3. Reverse payment confirmation journal + financial account outflow.
  let reversalJournalEntryId: string | null = null;
  let reversalJournalEntryNumber: string | null = null;
  if (pay.accounting_status === 'gl_posted' && pay.journal_entry_id) {
    const origLines = await fetchJournalLinesForReversalTx(client, pay.journal_entry_id);
    const revJe = await postJournalEntryTx(
      client,
      {
        entryDate: reversalDate,
        sourceType: 'manual_reversal',
        sourceId: pay.id,
        description: `Approved payment reversal ${pay.receipt_number}: ${reqRow.reason}`.slice(0, 400),
        reversalOfEntryId: pay.journal_entry_id,
        approvalRequestId: reqRow.id,
        approvedBy: actor.userId,
        allowControlAccounts: true,
        allowSoftClosedOverride: canOverrideSoftClosed(actor),
        idempotencyKey: `payment_rev:${pay.id}`,
        lines: buildReversalLines(origLines, reqRow.reason),
      },
      meta,
    );
    reversalJournalEntryId = revJe.id;
    reversalJournalEntryNumber = revJe.entryNumber;

    if (pay.financial_account_id) {
      await client.query(
        `INSERT INTO financial_account_transactions (
           financial_account_id, journal_entry_id, transaction_date,
           direction, amount, source_type, source_id, external_reference, description, recorded_by
         ) VALUES ($1, $2, $3::date, 'outflow', $4::numeric, 'payment_reversal', $5, $6, $7, $8)`,
        [
          pay.financial_account_id,
          revJe.id,
          reversalDate,
          signedAccountTransactionAmount('outflow', pay.amount),
          pay.id,
          pay.reference_number,
          `Payment reversal ${pay.receipt_number}`.slice(0, 300),
          actor.userId,
        ],
      );
    }
  }

  // 4. Preserve original payment & receipts permanently; mark payment reversed.
  await client.query(
    `UPDATE fee_payments
     SET status = 'reversed',
         unallocated_amount = 0,
         credited_to_wallet_amount = 0,
         reversal_reason = $2,
         reversed_by = $3,
         reversed_at = NOW(),
         updated_at = NOW()
     WHERE id = $1`,
    [pay.id, reqRow.reason, actor.userId],
  );

  await client.query(
    `INSERT INTO finance_ledger_entries (
       entry_date, student_id, invoice_id, payment_id, entry_type,
       debit_amount, credit_amount, description, recorded_by
     ) VALUES ($1::date, $2, $3, $4, 'payment_reversed', $5::numeric, 0, $6, $7)`,
    [
      reversalDate,
      pay.student_id,
      pay.invoice_id,
      pay.id,
      pay.amount,
      `Approved reversal of ${pay.receipt_number}: ${reqRow.reason}`.slice(0, 300),
      actor.userId,
    ],
  );

  await writeAuditLog(client, {
    actorUserId: meta.actorUserId,
    eventType: 'fee_payment_reversed',
    targetType: 'fee_payment',
    targetId: pay.id,
    severity: 'warning',
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    metadata: {
      receiptNumber: pay.receipt_number,
      amount: pay.amount,
      reversalJournalEntryId,
      reversedAllocationCount: reversedAllocations.length,
      reversedWalletTxCount: reversedWalletTxIds.length,
      reason: reqRow.reason,
    },
  });

  return {
    paymentId: pay.id,
    receiptNumber: pay.receipt_number,
    reversalJournalEntryId,
    reversalJournalEntryNumber,
    reversedAllocationCount: reversedAllocations.length,
    reversedWalletTxCount: reversedWalletTxIds.length,
  };
}

/**
 * Atomically executes an approved fee waiver request.
 */
async function executeWaiverApprovalTx(
  client: PoolClient,
  reqRow: {
    id: string;
    target_id: string | null;
    amount: string | null;
    reason: string;
    payload_json: Record<string, unknown>;
  },
  actor: ActorAuthContext,
  meta: FinanceMeta,
): Promise<Record<string, unknown>> {
  const invoiceId = reqRow.target_id ?? String(reqRow.payload_json.invoiceId ?? '');
  const waiverType = (String(reqRow.payload_json.waiverType ?? 'discount')) as WaiverType;
  const amountRaw = reqRow.amount ?? String(reqRow.payload_json.amount ?? '0.00');
  const waiverDate =
    typeof reqRow.payload_json.waiverDate === 'string'
      ? reqRow.payload_json.waiverDate
      : new Date().toISOString().slice(0, 10);

  const invRes = await client.query<{
    id: string;
    invoice_number: string;
    student_id: string;
    subtotal_amount: string;
    discount_amount: string;
    paid_amount: string;
    balance_amount: string;
    due_date: Date | string;
    status: InvoiceStatus;
    accounting_status: string;
  }>(
    `SELECT id, invoice_number, student_id, subtotal_amount::text, discount_amount::text,
            paid_amount::text, balance_amount::text, due_date, status, accounting_status
     FROM student_fee_invoices WHERE id = $1 FOR UPDATE`,
    [invoiceId],
  );
  const inv = invRes.rows[0];
  if (!inv) {
    throw new AppError(404, 'INVOICE_NOT_FOUND', 'Target invoice not found.');
  }
  if (inv.status === 'cancelled') {
    throw new AppError(409, 'INVOICE_CANCELLED', 'Cannot apply a waiver to a cancelled invoice.');
  }
  const waiverMinor = toMinorUnits(amountRaw);
  const balMinor = toMinorUnits(inv.balance_amount);
  if (waiverMinor <= 0n || waiverMinor > balMinor) {
    throw new AppError(
      409,
      'WAIVER_EXCEEDS_BALANCE',
      `Waiver amount (${fromMinorUnits(waiverMinor)}) exceeds remaining balance (${fromMinorUnits(balMinor)}).`,
    );
  }
  const formatted = fromMinorUnits(waiverMinor);

  let journalEntryId: string | null = null;
  if (inv.accounting_status === 'gl_posted') {
    const waiverLedgerId = await resolveLedgerIdByCodeTx(client, REFUND_SYSTEM_LEDGER_CODES.WAIVER_EXPENSE);
    const arLedgerId = await resolveLedgerIdByCodeTx(client, REFUND_SYSTEM_LEDGER_CODES.STUDENT_AR);
    const { lines } = buildWaiverJournalLines({
      studentId: inv.student_id,
      invoiceNumber: inv.invoice_number,
      waiverExpenseLedgerId: waiverLedgerId,
      receivableLedgerId: arLedgerId,
      amount: formatted,
      waiverType,
    });
    const je = await postJournalEntryTx(
      client,
      {
        entryDate: waiverDate,
        sourceType: 'waiver',
        sourceId: inv.id,
        description: `Approved ${waiverType} waiver on ${inv.invoice_number}`.slice(0, 400),
        idempotencyKey: `waiver:${reqRow.id}`,
        approvalRequestId: reqRow.id,
        approvedBy: actor.userId,
        allowControlAccounts: true,
        allowSoftClosedOverride: canOverrideSoftClosed(actor),
        lines,
      },
      meta,
    );
    journalEntryId = je.id;
  }

  const waiverIns = await client.query<{ id: string }>(
    `INSERT INTO fee_waivers (invoice_id, student_id, waiver_type, amount, reason, approved_by)
     VALUES ($1, $2, $3, $4::numeric, $5, $6)
     RETURNING id`,
    [inv.id, inv.student_id, waiverType, formatted, reqRow.reason, actor.userId],
  );

  const nextDiscountMinor = toMinorUnits(inv.discount_amount) + waiverMinor;
  const nextNetMinor = toMinorUnits(inv.subtotal_amount) - nextDiscountMinor;
  const nextPaidMinor = toMinorUnits(inv.paid_amount);
  const nextBalMinor = nextNetMinor - nextPaidMinor;
  const nextStatus = computeInvoiceNextStatus({
    nextPaidMinor,
    nextBalanceMinor: nextBalMinor,
    isPastDue: toIsoDate(inv.due_date) < waiverDate,
  });

  await client.query(
    `UPDATE student_fee_invoices
     SET discount_amount = $2::numeric,
         net_amount = $3::numeric,
         balance_amount = $4::numeric,
         status = $5,
         updated_at = NOW()
     WHERE id = $1`,
    [inv.id, fromMinorUnits(nextDiscountMinor), fromMinorUnits(nextNetMinor), fromMinorUnits(nextBalMinor), nextStatus],
  );

  if (nextBalMinor === 0n) {
    await client.query(
      `UPDATE library_fines
       SET status = 'settled', updated_at = NOW()
       WHERE finance_invoice_id = $1 AND status = 'invoiced'`,
      [inv.id],
    );
  }

  await client.query(
    `INSERT INTO finance_ledger_entries (
       entry_date, student_id, invoice_id, waiver_id, entry_type,
       debit_amount, credit_amount, description, recorded_by
     ) VALUES ($1::date, $2, $3, $4, 'waiver_applied', 0, $5::numeric, $6, $7)`,
    [
      waiverDate,
      inv.student_id,
      inv.id,
      waiverIns.rows[0]!.id,
      formatted,
      `Approved ${waiverType} waiver: ${reqRow.reason}`.slice(0, 300),
      actor.userId,
    ],
  );

  return {
    waiverId: waiverIns.rows[0]!.id,
    invoiceId: inv.id,
    amount: formatted,
    nextBalance: fromMinorUnits(nextBalMinor),
    nextStatus,
    journalEntryId,
  };
}

/**
 * Dispatcher invoked inside accountingRepository.decideApprovalRequest() transaction.
 * - For 'refund': keeps approval status as 'approved' until separate payout execution transitions it to 'executed'.
 * - For 'payment_reversal', 'allocation_reversal', 'wallet_adjustment', 'waiver': executes atomically and transitions to 'executed'.
 */
export async function executeApprovedPart5RequestTx(
  client: PoolClient,
  reqRow: {
    id: string;
    request_type: ApprovalRequestType;
    target_id: string | null;
    amount: string | null;
    reason: string;
    payload_json: Record<string, unknown>;
  },
  actor: ActorAuthContext,
  meta: FinanceMeta,
): Promise<{ markExecuted: boolean; executionResult: Record<string, unknown> } | null> {
  if (reqRow.request_type === 'refund') {
    const result = await approveRefundApprovalTx(client, reqRow.id, actor, meta);
    return { markExecuted: false, executionResult: result };
  }

  if (reqRow.request_type === 'payment_reversal') {
    const result = await executePaymentReversalApprovalTx(client, reqRow, actor, meta);
    return { markExecuted: true, executionResult: result };
  }

  if (reqRow.request_type === 'allocation_reversal') {
    const allocationId = reqRow.target_id ?? String(reqRow.payload_json.allocationId ?? '');
    const reversalDate =
      typeof reqRow.payload_json.reversalDate === 'string'
        ? reqRow.payload_json.reversalDate
        : new Date().toISOString().slice(0, 10);
    const result = await reverseAllocationRecordTx(
      client,
      {
        allocationId,
        reversalDate,
        reason: reqRow.reason,
        approvalRequestId: reqRow.id,
        restorePaymentUnallocated: true,
      },
      actor,
      meta,
    );
    return { markExecuted: true, executionResult: result };
  }

  if (reqRow.request_type === 'wallet_adjustment') {
    const result = await executeWalletAdjustmentApprovalTx(client, reqRow, actor, meta);
    return { markExecuted: true, executionResult: result };
  }

  if (reqRow.request_type === 'waiver') {
    const result = await executeWaiverApprovalTx(client, reqRow, actor, meta);
    return { markExecuted: true, executionResult: result };
  }

  return null;
}

export async function handleRejectedPart5RequestTx(
  client: PoolClient,
  reqRow: { id: string; request_type: ApprovalRequestType },
  reason: string | null,
  meta: FinanceMeta,
): Promise<void> {
  if (reqRow.request_type === 'refund') {
    await rejectRefundApprovalTx(client, reqRow.id, reason, meta);
  }
}
