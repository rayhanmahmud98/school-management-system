import type { PoolClient } from 'pg';
import type {
  AccountingStatus,
  InvoiceStatus,
  PaymentMethod,
  PaymentSource,
  PaymentStatus,
} from '../../shared/schemas/finance.ts';
import { query, withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import { buildReversalLines, signedAccountTransactionAmount } from '../lib/financeAccounting.ts';
import {
  SYSTEM_LEDGER_CODES,
  buildAllocationJournalLines,
  buildExcessToWalletJournalLines,
  buildInvoiceRecognitionLines,
  buildPaymentConfirmationLines,
  computeInvoiceNextStatus,
  computePaymentBalanceSummary,
  sortIdsForDeterministicLocking,
  validateMultiInvoiceAllocations,
  type AllocationLineInput,
  type InvoiceCandidateForAllocation,
} from '../lib/financePayments.ts';
import { fromMinorUnits, toMinorUnits } from '../lib/money.ts';
import {
  createApprovalRequestTx,
  postJournalEntryTx,
  type ActorAuthContext,
} from '../repositories/accountingRepository.ts';
import { buildFinanceOwnershipClause, type FinanceMeta } from '../repositories/financeRepository.ts';
import { writeAuditLog } from '../repositories/userRepository.ts';
import {
  getPaymentReceiptSummariesTx,
  issueDualReceiptsForPaymentTx,
} from './financeReceiptService.ts';

function dateStr(v: Date | string | null | undefined): string {
  if (!v) return '';
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

async function nextReceiptSequence(client: PoolClient, isoDate: string): Promise<string> {
  const year = /^\d{4}/.test(isoDate) ? isoDate.slice(0, 4) : String(new Date().getUTCFullYear());
  const key = `RCP:${year}`;
  await client.query(
    `INSERT INTO finance_sequences (seq_key, last_value) VALUES ($1, 0) ON CONFLICT (seq_key) DO NOTHING`,
    [key],
  );
  const res = await client.query<{ last_value: string }>(
    `UPDATE finance_sequences SET last_value = last_value + 1 WHERE seq_key = $1 RETURNING last_value`,
    [key],
  );
  const seq = Number(res.rows[0]!.last_value);
  return `RCP-${year}-${String(seq).padStart(6, '0')}`;
}

async function resolveSystemLedgerAccountId(client: PoolClient, code: string): Promise<string> {
  const res = await client.query<{ id: string; is_active: boolean }>(
    `SELECT id, is_active FROM ledger_accounts WHERE LOWER(code) = LOWER($1) LIMIT 1`,
    [code],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError(
      503,
      'SCHEMA_NOT_READY',
      `Required system ledger account ${code} is missing. Run database migrations.`,
    );
  }
  if (!row.is_active) {
    throw new AppError(409, 'LEDGER_ACCOUNT_INACTIVE', `System ledger account ${code} is inactive.`);
  }
  return row.id;
}

async function assertStudentAccess(
  studentId: string,
  actor: { id: string; role: string },
): Promise<void> {
  const ownership = buildFinanceOwnershipClause(actor.role, 2);
  const sql = ownership
    ? `SELECT st.id FROM students st WHERE st.id = $1 AND ${ownership} LIMIT 1`
    : `SELECT st.id FROM students st WHERE st.id = $1 LIMIT 1`;
  const res = await query<{ id: string }>(sql, ownership ? [studentId, actor.id] : [studentId]);
  if (!res.rows[0]) {
    throw new AppError(
      ownership ? 403 : 404,
      ownership ? 'FORBIDDEN' : 'STUDENT_NOT_FOUND',
      ownership ? 'You do not have access to this student financial record.' : 'Student not found.',
    );
  }
}

function canOverrideSoftClosed(actor?: ActorAuthContext): boolean {
  if (!actor) return false;
  return actor.role === 'admin' || actor.permissions.includes('finance.periods.override');
}

// =============================================================================
// 1. INVOICE GL RECOGNITION (DR 1100 / CR Mapped Fee Revenue Accounts)
// =============================================================================

export async function recognizeInvoiceInGlTx(
  client: PoolClient,
  params: {
    invoiceId: string;
    invoiceNumber: string;
    studentId: string;
    issueDate: string;
    items: ReadonlyArray<{ categoryId: string | null; description: string; amount: string | number }>;
    actor?: ActorAuthContext;
  },
  meta: FinanceMeta,
): Promise<{ journalEntryId: string; entryNumber: string }> {
  const receivableId = await resolveSystemLedgerAccountId(client, SYSTEM_LEDGER_CODES.STUDENT_AR);
  const fallbackRevenueId = await resolveSystemLedgerAccountId(
    client,
    SYSTEM_LEDGER_CODES.FALLBACK_FEE_REVENUE,
  );

  // Look up actual fee category revenue mappings from PostgreSQL.
  const categoryIds = sortIdsForDeterministicLocking(
    params.items.map((i) => i.categoryId).filter((v): v is string => Boolean(v)),
  );
  const categoryMap = new Map<
    string,
    { ledgerAccountId: string | null; accountType: string | null; isActive: boolean | null; name: string }
  >();

  if (categoryIds.length > 0) {
    const catRes = await client.query<{
      id: string;
      name: string;
      ledger_account_id: string | null;
      account_type: string | null;
      is_active: boolean | null;
    }>(
      `SELECT fc.id, fc.name, fc.ledger_account_id, la.account_type, la.is_active
       FROM fee_categories fc
       LEFT JOIN ledger_accounts la ON la.id = fc.ledger_account_id
       WHERE fc.id = ANY($1::uuid[])
       ORDER BY fc.id ASC`,
      [categoryIds],
    );
    for (const c of catRes.rows) {
      categoryMap.set(c.id, {
        ledgerAccountId: c.ledger_account_id,
        accountType: c.account_type,
        isActive: c.is_active,
        name: c.name,
      });
    }
  }

  const resolvedItems = params.items.map((item) => {
    let revenueLedgerAccountId = fallbackRevenueId;
    if (item.categoryId) {
      const cat = categoryMap.get(item.categoryId);
      if (!cat) {
        throw new AppError(400, 'FEE_CATEGORY_NOT_FOUND', `Fee category ${item.categoryId} does not exist.`);
      }
      if (cat.ledgerAccountId) {
        if (cat.isActive === false) {
          throw new AppError(
            409,
            'LEDGER_ACCOUNT_INACTIVE',
            `Mapped revenue account for fee category "${cat.name}" is inactive.`,
          );
        }
        if (cat.accountType !== 'revenue') {
          throw new AppError(
            400,
            'INVALID_REVENUE_ACCOUNT',
            `Mapped account for fee category "${cat.name}" is not a revenue account.`,
          );
        }
        revenueLedgerAccountId = cat.ledgerAccountId;
      }
    }
    return {
      description: item.description,
      categoryId: item.categoryId,
      revenueLedgerAccountId,
      amount: item.amount,
    };
  });

  const { lines } = buildInvoiceRecognitionLines({
    studentId: params.studentId,
    invoiceNumber: params.invoiceNumber,
    receivableLedgerAccountId: receivableId,
    items: resolvedItems,
  });

  const je = await postJournalEntryTx(
    client,
    {
      entryDate: params.issueDate,
      sourceType: 'invoice',
      sourceId: params.invoiceId,
      description: `Invoice recognition ${params.invoiceNumber}`.slice(0, 400),
      idempotencyKey: `invoice_recognition:${params.invoiceId}`,
      allowControlAccounts: true,
      allowSoftClosedOverride: canOverrideSoftClosed(params.actor),
      lines,
    },
    meta,
  );

  await client.query(
    `UPDATE student_fee_invoices
     SET accounting_status = 'gl_posted',
         recognition_journal_entry_id = $2,
         updated_at = NOW()
     WHERE id = $1`,
    [params.invoiceId, je.id],
  );

  return { journalEntryId: je.id, entryNumber: je.entryNumber };
}

/**
 * Reverses a GL-recognized invoice's recognition journal when cancelling an unpaid gl_posted invoice.
 * Historical legacy_unposted invoices are never given fabricated reversal journals.
 */
export async function reverseInvoiceRecognitionOnCancelTx(
  client: PoolClient,
  params: {
    invoiceId: string;
    invoiceNumber: string;
    recognitionJournalEntryId: string;
    cancelDate: string;
    reason: string;
    actor?: ActorAuthContext;
  },
  meta: FinanceMeta,
): Promise<{ journalEntryId: string; entryNumber: string }> {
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
     FROM journal_entry_lines
     WHERE journal_entry_id = $1
     ORDER BY line_number ASC`,
    [params.recognitionJournalEntryId],
  );

  const je = await postJournalEntryTx(
    client,
    {
      entryDate: params.cancelDate,
      sourceType: 'invoice_cancel',
      sourceId: params.invoiceId,
      description: `Cancellation reversal for ${params.invoiceNumber}: ${params.reason}`.slice(0, 400),
      reversalOfEntryId: params.recognitionJournalEntryId,
      idempotencyKey: `invoice_cancel:${params.invoiceId}`,
      allowControlAccounts: true,
      allowSoftClosedOverride: canOverrideSoftClosed(params.actor),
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
        params.reason,
      ),
    },
    meta,
  );

  return { journalEntryId: je.id, entryNumber: je.entryNumber };
}

// =============================================================================
// 2. INTERNAL TRANSACTIONAL ALLOCATION ENGINE (Shared by Collect & Allocate)
// =============================================================================

async function lockAndLoadInvoicesForAllocation(
  client: PoolClient,
  requestedInvoiceIds: ReadonlyArray<string>,
): Promise<Map<string, InvoiceCandidateForAllocation & { netAmount: string; paidAmount: string; isPastDue: boolean }>> {
  const sortedIds = sortIdsForDeterministicLocking(requestedInvoiceIds);
  if (sortedIds.length === 0) {
    return new Map();
  }

  // Deterministic lock ordering (ORDER BY id ASC) minimizes deadlocks across concurrent allocations.
  const invRes = await client.query<{
    id: string;
    invoice_number: string;
    student_id: string;
    net_amount: string;
    paid_amount: string;
    balance_amount: string;
    status: InvoiceStatus;
    accounting_status: AccountingStatus;
    recognition_journal_entry_id: string | null;
    is_past_due: boolean;
  }>(
    `SELECT id, invoice_number, student_id,
            net_amount::text, paid_amount::text, balance_amount::text,
            status, accounting_status, recognition_journal_entry_id,
            (due_date < CURRENT_DATE) AS is_past_due
     FROM student_fee_invoices
     WHERE id = ANY($1::uuid[])
     ORDER BY id ASC
     FOR UPDATE`,
    [sortedIds],
  );

  const itemsRes = await client.query<{
    invoice_item_id: string;
    invoice_id: string;
    category_id: string | null;
    billed_amount: string;
    already_allocated_amount: string;
  }>(
    `SELECT ii.id AS invoice_item_id,
            ii.invoice_id,
            ii.category_id,
            ii.amount::text AS billed_amount,
            COALESCE(SUM(pai.allocated_amount) FILTER (WHERE pai.status = 'active'), 0)::NUMERIC(14,2)::text AS already_allocated_amount
     FROM student_fee_invoice_items ii
     LEFT JOIN payment_allocation_items pai ON pai.invoice_item_id = ii.id
     WHERE ii.invoice_id = ANY($1::uuid[])
     GROUP BY ii.id, ii.invoice_id, ii.category_id, ii.amount
     ORDER BY ii.invoice_id ASC, ii.id ASC`,
    [sortedIds],
  );

  const itemsByInvoice = new Map<
    string,
    Array<{ invoiceItemId: string; categoryId: string | null; billedAmount: string; alreadyAllocatedAmount: string }>
  >();
  for (const row of itemsRes.rows) {
    const list = itemsByInvoice.get(row.invoice_id) ?? [];
    list.push({
      invoiceItemId: row.invoice_item_id,
      categoryId: row.category_id,
      billedAmount: row.billed_amount,
      alreadyAllocatedAmount: row.already_allocated_amount,
    });
    itemsByInvoice.set(row.invoice_id, list);
  }

  const map = new Map<
    string,
    InvoiceCandidateForAllocation & { netAmount: string; paidAmount: string; isPastDue: boolean }
  >();
  for (const r of invRes.rows) {
    map.set(r.id, {
      invoiceId: r.id,
      invoiceNumber: r.invoice_number,
      studentId: r.student_id,
      status: r.status,
      accountingStatus: r.accounting_status,
      recognitionJournalEntryId: r.recognition_journal_entry_id,
      balanceAmount: r.balance_amount,
      netAmount: r.net_amount,
      paidAmount: r.paid_amount,
      isPastDue: r.is_past_due,
      items: itemsByInvoice.get(r.id) ?? [],
    });
  }
  return map;
}

async function executePaymentAllocationTx(
  client: PoolClient,
  params: {
    paymentId: string;
    receiptNumber: string;
    studentId: string;
    paymentAccountingStatus: AccountingStatus;
    availableUnallocatedAmount: string;
    allocationDate: string;
    allocations: ReadonlyArray<AllocationLineInput>;
    idempotencyKey: string | null;
    actor: ActorAuthContext;
  },
  meta: FinanceMeta,
) {
  if (params.allocations.length === 0) {
    return null;
  }

  if (params.paymentAccountingStatus !== 'gl_posted') {
    throw new AppError(
      409,
      'LEGACY_PAYMENT_ALLOCATION_UNSUPPORTED',
      'Legacy unposted payments cannot be allocated through the GL-backed multi-invoice allocation engine.',
    );
  }

  const invoicesById = await lockAndLoadInvoicesForAllocation(
    client,
    params.allocations.map((a) => a.invoiceId),
  );

  const validated = validateMultiInvoiceAllocations({
    studentId: params.studentId,
    availableAmount: params.availableUnallocatedAmount,
    paymentAccountingStatus: params.paymentAccountingStatus,
    requestedAllocations: params.allocations,
    invoicesById,
    requireItemBreakdownForMultiItem: true,
  });

  const unallocatedLedgerId = await resolveSystemLedgerAccountId(
    client,
    SYSTEM_LEDGER_CODES.UNALLOCATED_RECEIPTS,
  );
  const receivableLedgerId = await resolveSystemLedgerAccountId(client, SYSTEM_LEDGER_CODES.STUDENT_AR);

  const allocInsert = await client.query<{ id: string }>(
    `INSERT INTO payment_allocations (
       payment_id, student_id, source_type, total_allocated_amount,
       allocation_date, status, idempotency_key, created_by
     ) VALUES ($1, $2, 'payment', $3::numeric, $4::date, 'active', $5, $6)
     RETURNING id`,
    [
      params.paymentId,
      params.studentId,
      validated.totalAllocatedAmount,
      params.allocationDate,
      params.idempotencyKey,
      meta.actorUserId,
    ],
  );
  const allocationId = allocInsert.rows[0]!.id;

  const { lines: allocLines } = buildAllocationJournalLines({
    studentId: params.studentId,
    receiptNumber: params.receiptNumber,
    unallocatedReceiptsLedgerId: unallocatedLedgerId,
    receivableLedgerAccountId: receivableLedgerId,
    allocations: validated.normalized.map((n) => ({
      invoiceNumber: n.invoiceNumber,
      allocatedAmount: n.allocatedAmount,
    })),
  });

  const allocJe = await postJournalEntryTx(
    client,
    {
      entryDate: params.allocationDate,
      sourceType: 'allocation',
      sourceId: allocationId,
      description: `Allocation of ${params.receiptNumber} across ${validated.normalized.length} invoice(s)`.slice(0, 400),
      idempotencyKey: `payment_allocation:${allocationId}`,
      allowControlAccounts: true,
      allowSoftClosedOverride: canOverrideSoftClosed(params.actor),
      lines: allocLines,
    },
    meta,
  );

  await client.query(
    `UPDATE payment_allocations SET journal_entry_id = $2 WHERE id = $1`,
    [allocationId, allocJe.id],
  );

  const invoiceUpdates: Array<{
    invoiceId: string;
    invoiceNumber: string;
    allocatedAmount: string;
    nextBalanceAmount: string;
    nextStatus: InvoiceStatus;
  }> = [];

  for (const norm of validated.normalized) {
    for (const item of norm.items) {
      await client.query(
        `INSERT INTO payment_allocation_items (
           allocation_id, invoice_id, invoice_item_id, fee_category_id, allocated_amount, status
         ) VALUES ($1, $2, $3, $4, $5::numeric, 'active')`,
        [allocationId, norm.invoiceId, item.invoiceItemId, item.feeCategoryId, item.allocatedAmount],
      );
    }

    const dbInv = invoicesById.get(norm.invoiceId)!;
    const nextPaidMinor = toMinorUnits(dbInv.paidAmount) + norm.allocatedMinor;
    const netMinor = toMinorUnits(dbInv.netAmount);
    const nextBalanceMinor = netMinor - nextPaidMinor;
    if (nextBalanceMinor < 0n) {
      throw new AppError(
        409,
        'ALLOCATION_EXCEEDS_INVOICE_BALANCE',
        `Concurrent allocation would overpay invoice ${dbInv.invoiceNumber}.`,
      );
    }

    const nextStatus = computeInvoiceNextStatus({
      nextPaidMinor,
      nextBalanceMinor,
      isPastDue: dbInv.isPastDue,
    });

    await client.query(
      `UPDATE student_fee_invoices
       SET paid_amount = $2::numeric,
           balance_amount = $3::numeric,
           status = $4,
           updated_at = NOW()
       WHERE id = $1`,
      [norm.invoiceId, fromMinorUnits(nextPaidMinor), fromMinorUnits(nextBalanceMinor), nextStatus],
    );

    // Preserve existing library fines settlement sync when invoice balance reaches zero.
    if (nextBalanceMinor === 0n) {
      await client.query(
        `UPDATE library_fines
         SET status = 'settled', updated_at = NOW()
         WHERE finance_invoice_id = $1 AND status = 'invoiced'`,
        [norm.invoiceId],
      );
    }

    invoiceUpdates.push({
      invoiceId: norm.invoiceId,
      invoiceNumber: norm.invoiceNumber,
      allocatedAmount: norm.allocatedAmount,
      nextBalanceAmount: fromMinorUnits(nextBalanceMinor),
      nextStatus,
    });
  }

  await client.query(
    `UPDATE fee_payments
     SET unallocated_amount = $2::numeric,
         updated_at = NOW()
     WHERE id = $1`,
    [params.paymentId, validated.remainingUnallocatedAmount],
  );

  await writeAuditLog(client, {
    actorUserId: meta.actorUserId,
    eventType: 'payment_allocated',
    targetType: 'payment_allocation',
    targetId: allocationId,
    severity: 'info',
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    metadata: {
      paymentId: params.paymentId,
      receiptNumber: params.receiptNumber,
      totalAllocatedAmount: validated.totalAllocatedAmount,
      remainingUnallocatedAmount: validated.remainingUnallocatedAmount,
      journalEntryId: allocJe.id,
      journalEntryNumber: allocJe.entryNumber,
      invoiceCount: invoiceUpdates.length,
    },
  });

  return {
    allocationId,
    journalEntryId: allocJe.id,
    journalEntryNumber: allocJe.entryNumber,
    totalAllocatedAmount: validated.totalAllocatedAmount,
    remainingUnallocatedAmount: validated.remainingUnallocatedAmount,
    invoiceUpdates,
  };
}

// =============================================================================
// 3. PAYMENT COLLECTION & CONFIRMATION (DR Cash/Bank/MFS / CR 2100)
// =============================================================================

async function ensureStudentWalletTx(client: PoolClient, studentId: string, actorUserId: string): Promise<string> {
  await client.query(
    `SELECT pg_advisory_xact_lock(hashtext('student_wallet:' || $1::text))`,
    [studentId],
  );
  const existing = await client.query<{ id: string; status: string }>(
    `SELECT id, status FROM student_credit_wallets WHERE student_id = $1 FOR UPDATE`,
    [studentId],
  );
  if (existing.rows[0]) {
    if (existing.rows[0].status !== 'active') {
      throw new AppError(
        409,
        'WALLET_NOT_ACTIVE',
        `Student credit wallet is ${existing.rows[0].status} and cannot receive credits.`,
      );
    }
    return existing.rows[0].id;
  }
  const ins = await client.query<{ id: string }>(
    `INSERT INTO student_credit_wallets (student_id, status, created_by)
     VALUES ($1, 'active', $2)
     RETURNING id`,
    [studentId, actorUserId],
  );
  return ins.rows[0]!.id;
}

export interface CollectPaymentInput {
  studentId: string;
  financialAccountId: string;
  amount: string | number;
  paymentMethod: PaymentMethod;
  referenceNumber: string | null;
  paymentDate: string;
  payerName: string | null;
  payerRelation: string | null;
  notes: string | null;
  idempotencyKey: string | null;
  allocations: ReadonlyArray<AllocationLineInput>;
  creditExcessToWallet: boolean;
  /** Set only when invoked from single-invoice legacy route for a gl_posted invoice. */
  singleInvoiceId?: string | null;
  paymentSource?: PaymentSource;
  /** Set only when created via Stage 6F atomic CSV payment import batch. */
  importBatchId?: string | null;
}

export async function collectPayment(
  input: CollectPaymentInput,
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
  return withTransaction((client) => collectPaymentTx(client, input, actor, meta));
}

export async function collectPaymentTx(
  client: PoolClient,
  input: CollectPaymentInput,
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
    // Serialize duplicate idempotency key submissions safely.
    if (input.idempotencyKey) {
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtext('payment_idem:' || $1::text))`,
        [input.idempotencyKey],
      );
      const existingPay = await client.query<{
        id: string;
        receipt_number: string;
        student_id: string;
        amount: string;
        financial_account_id: string | null;
        unallocated_amount: string;
        credited_to_wallet_amount: string;
        refunded_amount: string;
        status: PaymentStatus;
        accounting_status: AccountingStatus;
        journal_entry_id: string | null;
      }>(
        `SELECT id, receipt_number, student_id, amount::text, financial_account_id,
                unallocated_amount::text, credited_to_wallet_amount::text, refunded_amount::text,
                status, accounting_status, journal_entry_id
         FROM fee_payments
         WHERE idempotency_key = $1`,
        [input.idempotencyKey],
      );
      const existing = existingPay.rows[0];
      if (existing) {
        const incomingMinor = toMinorUnits(input.amount);
        if (
          existing.student_id !== input.studentId ||
          existing.financial_account_id !== input.financialAccountId ||
          toMinorUnits(existing.amount) !== incomingMinor
        ) {
          throw new AppError(
            409,
            'IDEMPOTENCY_KEY_CONFLICT',
            'This idempotency key was already used for a different payment request.',
          );
        }
        const existingReceipts = await getPaymentReceiptSummariesTx(client, existing.id);
        return {
          paymentId: existing.id,
          receiptNumber: existing.receipt_number,
          status: existing.status,
          accountingStatus: existing.accounting_status,
          journalEntryId: existing.journal_entry_id,
          unallocatedAmount: existing.unallocated_amount,
          creditedToWalletAmount: existing.credited_to_wallet_amount,
          allocation: null,
          walletCredit: null,
          receipts: existingReceipts,
          alreadyExisted: true,
        };
      }
    }

    // Verify student exists.
    const studentRes = await client.query<{ id: string; full_name: string }>(
      `SELECT id, full_name FROM students WHERE id = $1`,
      [input.studentId],
    );
    if (!studentRes.rows[0]) {
      throw new AppError(404, 'STUDENT_NOT_FOUND', 'Student not found.');
    }

    // Verify selected financial account is active.
    const accRes = await client.query<{
      id: string;
      code: string;
      name: string;
      ledger_account_id: string;
      status: string;
    }>(
      `SELECT id, code, name, ledger_account_id, status
       FROM financial_accounts
       WHERE id = $1
       FOR SHARE`,
      [input.financialAccountId],
    );
    const finAcc = accRes.rows[0];
    if (!finAcc) {
      throw new AppError(404, 'FINANCIAL_ACCOUNT_NOT_FOUND', 'Selected financial account does not exist.');
    }
    if (finAcc.status !== 'active') {
      throw new AppError(
        409,
        'FINANCIAL_ACCOUNT_INACTIVE',
        `Financial account ${finAcc.code} is ${finAcc.status} and cannot receive new payments.`,
      );
    }

    const amountMinor = toMinorUnits(input.amount);
    if (amountMinor <= 0n) {
      throw new AppError(400, 'INVALID_PAYMENT_AMOUNT', 'Payment amount must be greater than zero.');
    }
    const formattedAmount = fromMinorUnits(amountMinor);

    const paymentSource: PaymentSource =
      input.paymentSource ?? (input.allocations.length === 0 && input.creditExcessToWallet ? 'wallet_topup' : 'direct_multi');

    const receiptNumber = await nextReceiptSequence(client, input.paymentDate);

    // Insert payment row first as legacy_unposted with NULL JE, then immediately link GL JE atomically.
    const payIns = await client.query<{ id: string }>(
      `INSERT INTO fee_payments (
         receipt_number, invoice_id, student_id, amount, payment_method,
         reference_number, payment_date, status, notes, received_by,
         financial_account_id, unallocated_amount, credited_to_wallet_amount, refunded_amount,
         payment_source, payer_name, payer_relation, idempotency_key, accounting_status,
         import_batch_id
       ) VALUES (
         $1, $2, $3, $4::numeric, $5,
         $6, $7::date, 'completed', $8, $9,
         $10, $4::numeric, 0, 0,
         $11, $12, $13, $14, 'legacy_unposted',
         $15
       ) RETURNING id`,
      [
        receiptNumber,
        input.singleInvoiceId ?? null,
        input.studentId,
        formattedAmount,
        input.paymentMethod,
        input.referenceNumber,
        input.paymentDate,
        input.notes,
        meta.actorUserId,
        finAcc.id,
        paymentSource,
        input.payerName,
        input.payerRelation,
        input.idempotencyKey,
        input.importBatchId ?? null,
      ],
    );
    const paymentId = payIns.rows[0]!.id;

    // 1. Post confirmation journal: DR Cash/Bank/MFS / CR 2100 Unallocated Student Receipts.
    const unallocatedLedgerId = await resolveSystemLedgerAccountId(
      client,
      SYSTEM_LEDGER_CODES.UNALLOCATED_RECEIPTS,
    );
    const { lines: payLines } = buildPaymentConfirmationLines({
      studentId: input.studentId,
      financialAccountId: finAcc.id,
      financialAccountLedgerId: finAcc.ledger_account_id,
      unallocatedReceiptsLedgerId: unallocatedLedgerId,
      receiptNumber,
      paymentMethod: input.paymentMethod,
      amount: formattedAmount,
    });

    const payJe = await postJournalEntryTx(
      client,
      {
        entryDate: input.paymentDate,
        sourceType: 'payment',
        sourceId: paymentId,
        description: `Payment confirmation ${receiptNumber} (${input.paymentMethod})`.slice(0, 400),
        idempotencyKey: `payment_confirmation:${paymentId}`,
        allowControlAccounts: true,
        allowSoftClosedOverride: canOverrideSoftClosed(actor),
        lines: payLines,
      },
      meta,
    );

    // Link GL journal and flip accounting_status to gl_posted (atomic with financial_account_transactions).
    await client.query(
      `UPDATE fee_payments
       SET journal_entry_id = $2,
           accounting_status = 'gl_posted',
           updated_at = NOW()
       WHERE id = $1`,
      [paymentId, payJe.id],
    );

    const signedInflow = signedAccountTransactionAmount('inflow', formattedAmount);
    await client.query(
      `INSERT INTO financial_account_transactions (
         financial_account_id, journal_entry_id, transaction_date,
         direction, amount, source_type, source_id, external_reference, description, recorded_by
       ) VALUES ($1, $2, $3::date, 'inflow', $4::numeric, 'payment', $5, $6, $7, $8)`,
      [
        finAcc.id,
        payJe.id,
        input.paymentDate,
        signedInflow,
        paymentId,
        input.referenceNumber,
        `Fee payment ${receiptNumber} (${studentRes.rows[0].full_name})`.slice(0, 300),
        meta.actorUserId,
      ],
    );

    // Maintain legacy sub-ledger visibility row (single-entry audit feed).
    await client.query(
      `INSERT INTO finance_ledger_entries (
         entry_date, student_id, invoice_id, payment_id, entry_type,
         debit_amount, credit_amount, description, recorded_by
       ) VALUES ($1::date, $2, $3, $4, 'payment_received', 0, $5::numeric, $6, $7)`,
      [
        input.paymentDate,
        input.studentId,
        input.singleInvoiceId ?? null,
        paymentId,
        formattedAmount,
        `Receipt ${receiptNumber} (${input.paymentMethod})`,
        meta.actorUserId,
      ],
    );

    // 2. Allocate across requested GL-recognized invoices (DR 2100 / CR 1100).
    let allocationResult = null;
    let remainingUnallocatedAmount = formattedAmount;

    if (input.allocations.length > 0) {
      allocationResult = await executePaymentAllocationTx(
        client,
        {
          paymentId,
          receiptNumber,
          studentId: input.studentId,
          paymentAccountingStatus: 'gl_posted',
          availableUnallocatedAmount: remainingUnallocatedAmount,
          allocationDate: input.paymentDate,
          allocations: input.allocations,
          idempotencyKey: input.idempotencyKey ? `${input.idempotencyKey}:alloc` : null,
          actor,
        },
        meta,
      );
      remainingUnallocatedAmount = allocationResult!.remainingUnallocatedAmount;
    }

    // 3. Optionally transfer any remaining excess to Student Credit Wallet (DR 2100 / CR 2200).
    let walletCreditResult: {
      walletId: string;
      transactionId: string;
      amount: string;
      journalEntryId: string;
      journalEntryNumber: string;
    } | null = null;
    let creditedToWalletAmount = '0.00';

    const remainingMinor = toMinorUnits(remainingUnallocatedAmount);
    if (input.creditExcessToWallet && remainingMinor > 0n) {
      const walletId = await ensureStudentWalletTx(client, input.studentId, meta.actorUserId);
      const walletLiabilityLedgerId = await resolveSystemLedgerAccountId(
        client,
        SYSTEM_LEDGER_CODES.STUDENT_WALLET_LIABILITY,
      );

      const { lines: walletLines } = buildExcessToWalletJournalLines({
        studentId: input.studentId,
        receiptNumber,
        unallocatedReceiptsLedgerId: unallocatedLedgerId,
        walletLiabilityLedgerId,
        amount: remainingUnallocatedAmount,
      });

      const walletJe = await postJournalEntryTx(
        client,
        {
          entryDate: input.paymentDate,
          sourceType: 'wallet_credit',
          sourceId: paymentId,
          description: `Excess payment ${receiptNumber} credited to student wallet`.slice(0, 400),
          idempotencyKey: `wallet_credit:${paymentId}`,
          allowControlAccounts: true,
          allowSoftClosedOverride: canOverrideSoftClosed(actor),
          lines: walletLines,
        },
        meta,
      );

      const walletTxIns = await client.query<{ id: string }>(
        `INSERT INTO credit_wallet_transactions (
           wallet_id, student_id, transaction_type, direction, amount,
           related_payment_id, journal_entry_id, idempotency_key, reason, created_by
         ) VALUES ($1, $2, 'overpayment_credit', 'credit', $3::numeric, $4, $5, $6, $7, $8)
         RETURNING id`,
        [
          walletId,
          input.studentId,
          remainingUnallocatedAmount,
          paymentId,
          walletJe.id,
          `wallet_overpay:${paymentId}`,
          `Excess payment from receipt ${receiptNumber}`,
          meta.actorUserId,
        ],
      );

      await client.query(
        `UPDATE fee_payments
         SET unallocated_amount = 0,
             credited_to_wallet_amount = $2::numeric,
             updated_at = NOW()
         WHERE id = $1`,
        [paymentId, remainingUnallocatedAmount],
      );

      creditedToWalletAmount = remainingUnallocatedAmount;
      remainingUnallocatedAmount = '0.00';
      walletCreditResult = {
        walletId,
        transactionId: walletTxIns.rows[0]!.id,
        amount: creditedToWalletAmount,
        journalEntryId: walletJe.id,
        journalEntryNumber: walletJe.entryNumber,
      };
    }

    // 4. Atomically issue EXACTLY TWO distinct receipt records (student_guardian + institutional_office).
    //    Any failure here rolls back the entire payment confirmation transaction.
    const issuedReceipts = await issueDualReceiptsForPaymentTx(
      client,
      {
        paymentId,
        studentId: input.studentId,
        legacyReceiptNumber: receiptNumber,
        paymentDate: input.paymentDate,
        paymentMethod: input.paymentMethod,
        paymentSource,
        referenceNumber: input.referenceNumber,
        payerName: input.payerName,
        payerRelation: input.payerRelation,
        notes: input.notes,
        amount: formattedAmount,
        allocatedAmount: allocationResult?.totalAllocatedAmount ?? '0.00',
        unallocatedAmount: remainingUnallocatedAmount,
        creditedToWalletAmount,
        financialAccountId: finAcc.id,
        journalEntryId: payJe.id,
        journalEntryNumber: payJe.entryNumber,
        allocationJournalEntryId: allocationResult?.journalEntryId ?? null,
        allocationJournalEntryNumber: allocationResult?.journalEntryNumber ?? null,
        walletJournalEntryId: walletCreditResult?.journalEntryId ?? null,
        walletJournalEntryNumber: walletCreditResult?.journalEntryNumber ?? null,
        idempotencyKeyBase: input.idempotencyKey,
      },
      meta,
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'fee_payment_collected',
      targetType: 'fee_payment',
      targetId: paymentId,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        receiptNumber,
        studentId: input.studentId,
        financialAccountId: finAcc.id,
        amount: formattedAmount,
        paymentMethod: input.paymentMethod,
        paymentSource,
        journalEntryId: payJe.id,
        journalEntryNumber: payJe.entryNumber,
        allocatedAmount: allocationResult?.totalAllocatedAmount ?? '0.00',
        unallocatedAmount: remainingUnallocatedAmount,
        creditedToWalletAmount,
        issuedReceiptNumbers: issuedReceipts.map((r) => r.receiptNumber),
        ...(input.importBatchId ? { importBatchId: input.importBatchId } : {}),
      },
    });

    return {
      paymentId,
      receiptNumber,
      status: 'completed' as const,
      accountingStatus: 'gl_posted' as const,
      journalEntryId: payJe.id,
      journalEntryNumber: payJe.entryNumber,
      amount: formattedAmount,
      unallocatedAmount: remainingUnallocatedAmount,
      creditedToWalletAmount,
      allocation: allocationResult,
      walletCredit: walletCreditResult,
      receipts: issuedReceipts,
      alreadyExisted: false,
    };
}

/**
 * Idempotent confirmation verifier for an existing payment.
 * Never creates a duplicate confirmation journal or fabricates GL entries for legacy unposted payments.
 */
export async function confirmPayment(paymentId: string) {
  const res = await query<{
    id: string;
    receipt_number: string;
    status: PaymentStatus;
    accounting_status: AccountingStatus;
    journal_entry_id: string | null;
    financial_account_id: string | null;
    amount: string;
    unallocated_amount: string;
    credited_to_wallet_amount: string;
    refunded_amount: string;
  }>(
    `SELECT id, receipt_number, status, accounting_status, journal_entry_id, financial_account_id,
            amount::text, unallocated_amount::text, credited_to_wallet_amount::text, refunded_amount::text
     FROM fee_payments
     WHERE id = $1`,
    [paymentId],
  );
  const pay = res.rows[0];
  if (!pay) {
    throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment record not found.');
  }
  if (pay.status === 'reversed') {
    throw new AppError(409, 'PAYMENT_REVERSED', 'Reversed payments cannot be confirmed.');
  }
  return {
    paymentId: pay.id,
    receiptNumber: pay.receipt_number,
    status: pay.status,
    accountingStatus: pay.accounting_status,
    glPosted: pay.accounting_status === 'gl_posted' && Boolean(pay.journal_entry_id),
    journalEntryId: pay.journal_entry_id,
    financialAccountId: pay.financial_account_id,
    amount: pay.amount,
    unallocatedAmount: pay.unallocated_amount,
    creditedToWalletAmount: pay.credited_to_wallet_amount,
    refundedAmount: pay.refunded_amount,
    alreadyConfirmed: true,
  };
}

// =============================================================================
// 4. STANDALONE ALLOCATION FROM EXISTING UNALLOCATED PAYMENT
// =============================================================================

export async function createPaymentAllocation(
  paymentId: string,
  input: {
    allocationDate: string;
    idempotencyKey: string | null;
    allocations: ReadonlyArray<AllocationLineInput>;
  },
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    if (input.idempotencyKey) {
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtext('alloc_idem:' || $1::text))`,
        [input.idempotencyKey],
      );
      const existingAlloc = await client.query<{
        id: string;
        payment_id: string | null;
        total_allocated_amount: string;
        journal_entry_id: string | null;
      }>(
        `SELECT id, payment_id, total_allocated_amount::text, journal_entry_id
         FROM payment_allocations
         WHERE idempotency_key = $1`,
        [input.idempotencyKey],
      );
      if (existingAlloc.rows[0]) {
        if (existingAlloc.rows[0].payment_id !== paymentId) {
          throw new AppError(
            409,
            'IDEMPOTENCY_KEY_CONFLICT',
            'This idempotency key was already used for a different payment allocation.',
          );
        }
        return {
          allocationId: existingAlloc.rows[0].id,
          journalEntryId: existingAlloc.rows[0].journal_entry_id,
          totalAllocatedAmount: existingAlloc.rows[0].total_allocated_amount,
          alreadyExisted: true,
        };
      }
    }

    const payRes = await client.query<{
      id: string;
      receipt_number: string;
      student_id: string;
      amount: string;
      unallocated_amount: string;
      status: PaymentStatus;
      accounting_status: AccountingStatus;
    }>(
      `SELECT id, receipt_number, student_id, amount::text, unallocated_amount::text, status, accounting_status
       FROM fee_payments
       WHERE id = $1
       FOR UPDATE`,
      [paymentId],
    );
    const pay = payRes.rows[0];
    if (!pay) {
      throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment record not found.');
    }
    if (pay.status === 'reversed' || pay.status === 'refunded') {
      throw new AppError(
        409,
        'PAYMENT_NOT_ALLOCATABLE',
        `Cannot allocate funds from a payment with status "${pay.status}".`,
      );
    }

    const result = await executePaymentAllocationTx(
      client,
      {
        paymentId: pay.id,
        receiptNumber: pay.receipt_number,
        studentId: pay.student_id,
        paymentAccountingStatus: pay.accounting_status,
        availableUnallocatedAmount: pay.unallocated_amount,
        allocationDate: input.allocationDate,
        allocations: input.allocations,
        idempotencyKey: input.idempotencyKey,
        actor,
      },
      meta,
    );

    return { ...result!, alreadyExisted: false };
  });
}

// =============================================================================
// 5. PAYMENT REVERSAL REQUEST (NO DIRECT BYPASS — STRICT MAKER/CHECKER)
// =============================================================================

export async function requestPaymentReversal(
  paymentId: string,
  input: { reason: string; reversalDate?: string },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const payRes = await client.query<{
      id: string;
      receipt_number: string;
      student_id: string;
      invoice_id: string | null;
      amount: string;
      status: PaymentStatus;
      payment_source: PaymentSource;
      accounting_status: AccountingStatus;
      financial_account_id: string | null;
      journal_entry_id: string | null;
    }>(
      `SELECT id, receipt_number, student_id, invoice_id, amount::text,
              status, payment_source, accounting_status, financial_account_id, journal_entry_id
       FROM fee_payments
       WHERE id = $1
       FOR UPDATE`,
      [paymentId],
    );
    const pay = payRes.rows[0];
    if (!pay) {
      throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment record not found.');
    }
    if (pay.status === 'reversed') {
      throw new AppError(409, 'ALREADY_REVERSED', 'This payment has already been reversed.');
    }

    const pendingRes = await client.query<{ id: string; request_number: string }>(
      `SELECT id, request_number
       FROM finance_approval_requests
       WHERE request_type = 'payment_reversal'
         AND target_type = 'fee_payment'
         AND target_id = $1
         AND status = 'pending'
       LIMIT 1`,
      [paymentId],
    );
    if (pendingRes.rows[0]) {
      throw new AppError(
        409,
        'REVERSAL_REQUEST_PENDING',
        `A pending reversal request (${pendingRes.rows[0].request_number}) already exists for this payment.`,
      );
    }

    const reversalDate = input.reversalDate ?? new Date().toISOString().slice(0, 10);
    const approval = await createApprovalRequestTx(
      client,
      {
        requestType: 'payment_reversal',
        targetType: 'fee_payment',
        targetId: pay.id,
        amount: pay.amount,
        reason: input.reason,
        payload: {
          paymentId: pay.id,
          receiptNumber: pay.receipt_number,
          studentId: pay.student_id,
          invoiceId: pay.invoice_id,
          amount: pay.amount,
          paymentSource: pay.payment_source,
          accountingStatus: pay.accounting_status,
          financialAccountId: pay.financial_account_id,
          journalEntryId: pay.journal_entry_id,
          reversalDate,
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
      paymentId: pay.id,
      receiptNumber: pay.receipt_number,
      message: 'Payment reversal request submitted for independent second-user approval.',
    };
  });
}

// =============================================================================
// 6. QUERIES (Student Outstanding Invoices, Payments, Allocations, Balance)
// =============================================================================

export async function getStudentOutstandingInvoices(
  studentId: string,
  actor: { id: string; role: string },
) {
  await assertStudentAccess(studentId, actor);

  const invRes = await query<{
    id: string;
    invoice_number: string;
    billing_period: string;
    issue_date: Date | string;
    due_date: Date | string;
    subtotal_amount: string;
    discount_amount: string;
    net_amount: string;
    paid_amount: string;
    balance_amount: string;
    status: InvoiceStatus;
    accounting_status: AccountingStatus;
    recognition_journal_entry_id: string | null;
  }>(
    `SELECT id, invoice_number, billing_period, issue_date, due_date,
            subtotal_amount::text, discount_amount::text, net_amount::text,
            paid_amount::text, balance_amount::text,
            status, accounting_status, recognition_journal_entry_id
     FROM student_fee_invoices
     WHERE student_id = $1
       AND status <> 'cancelled'
       AND balance_amount > 0
     ORDER BY due_date ASC, issue_date ASC, id ASC`,
    [studentId],
  );

  const invIds = invRes.rows.map((r) => r.id);
  const itemsByInvoice = new Map<
    string,
    Array<{
      id: string;
      categoryId: string | null;
      categoryName: string | null;
      ledgerAccountCode: string | null;
      description: string;
      billedAmount: string;
      activeAllocatedAmount: string;
      remainingItemAmount: string;
    }>
  >();

  if (invIds.length > 0) {
    const itemsRes = await query<{
      id: string;
      invoice_id: string;
      category_id: string | null;
      category_name: string | null;
      ledger_account_code: string | null;
      description: string;
      billed_amount: string;
      active_allocated_amount: string;
      remaining_item_amount: string;
    }>(
      `SELECT ii.id,
              ii.invoice_id,
              ii.category_id,
              fc.name AS category_name,
              la.code AS ledger_account_code,
              ii.description,
              ii.amount::NUMERIC(14,2)::text AS billed_amount,
              COALESCE(SUM(pai.allocated_amount) FILTER (WHERE pai.status = 'active'), 0)::NUMERIC(14,2)::text AS active_allocated_amount,
              (ii.amount - COALESCE(SUM(pai.allocated_amount) FILTER (WHERE pai.status = 'active'), 0))::NUMERIC(14,2)::text AS remaining_item_amount
       FROM student_fee_invoice_items ii
       LEFT JOIN fee_categories fc ON fc.id = ii.category_id
       LEFT JOIN ledger_accounts la ON la.id = fc.ledger_account_id
       LEFT JOIN payment_allocation_items pai ON pai.invoice_item_id = ii.id
       WHERE ii.invoice_id = ANY($1::uuid[])
       GROUP BY ii.id, ii.invoice_id, ii.category_id, fc.name, la.code, ii.description, ii.amount
       ORDER BY ii.invoice_id ASC, ii.id ASC`,
      [invIds],
    );
    for (const row of itemsRes.rows) {
      const list = itemsByInvoice.get(row.invoice_id) ?? [];
      list.push({
        id: row.id,
        categoryId: row.category_id,
        categoryName: row.category_name,
        ledgerAccountCode:
          actor.role === 'student' || actor.role === 'parent' ? null : row.ledger_account_code,
        description: row.description,
        billedAmount: row.billed_amount,
        activeAllocatedAmount: row.active_allocated_amount,
        remainingItemAmount: row.remaining_item_amount,
      });
      itemsByInvoice.set(row.invoice_id, list);
    }
  }

  let totalOutstandingMinor = 0n;
  const items = invRes.rows.map((r) => {
    totalOutstandingMinor += toMinorUnits(r.balance_amount);
    return {
      id: r.id,
      invoiceNumber: r.invoice_number,
      billingPeriod: r.billing_period,
      issueDate: dateStr(r.issue_date),
      dueDate: dateStr(r.due_date),
      subtotalAmount: r.subtotal_amount,
      discountAmount: r.discount_amount,
      netAmount: r.net_amount,
      paidAmount: r.paid_amount,
      balanceAmount: r.balance_amount,
      status: r.status,
      accountingStatus: r.accounting_status,
      isGlRecognized: r.accounting_status === 'gl_posted' && Boolean(r.recognition_journal_entry_id),
      items: itemsByInvoice.get(r.id) ?? [],
    };
  });

  return {
    studentId,
    totalOutstandingAmount: fromMinorUnits(totalOutstandingMinor),
    invoiceCount: items.length,
    invoices: items,
  };
}

export async function listPayments(
  filters: {
    studentId?: string;
    status?: PaymentStatus;
    accountingStatus?: AccountingStatus;
    paymentSource?: PaymentSource;
    paymentMethod?: PaymentMethod;
    financialAccountId?: string;
    minAmount?: string;
    maxAmount?: string;
    from?: string;
    to?: string;
    search?: string;
    page: number;
    pageSize: number;
  },
  actor: { id: string; role: string },
) {
  const isExternalViewer = actor.role === 'student' || actor.role === 'parent';
  const clauses: string[] = [];
  const params: unknown[] = [];

  const ownership = buildFinanceOwnershipClause(actor.role, params.length + 1);
  if (ownership) {
    params.push(actor.id);
    clauses.push(ownership);
  }
  if (filters.studentId) {
    params.push(filters.studentId);
    clauses.push(`p.student_id = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    clauses.push(`p.status = $${params.length}`);
  }
  if (filters.accountingStatus) {
    params.push(filters.accountingStatus);
    clauses.push(`p.accounting_status = $${params.length}`);
  }
  if (filters.paymentSource) {
    params.push(filters.paymentSource);
    clauses.push(`p.payment_source = $${params.length}`);
  }
  if (filters.paymentMethod) {
    params.push(filters.paymentMethod);
    clauses.push(`p.payment_method = $${params.length}`);
  }
  if (!isExternalViewer && filters.financialAccountId) {
    params.push(filters.financialAccountId);
    clauses.push(`p.financial_account_id = $${params.length}`);
  }
  if (filters.minAmount !== undefined) {
    params.push(filters.minAmount);
    clauses.push(`p.amount >= $${params.length}::numeric`);
  }
  if (filters.maxAmount !== undefined) {
    params.push(filters.maxAmount);
    clauses.push(`p.amount <= $${params.length}::numeric`);
  }
  if (filters.from) {
    params.push(filters.from);
    clauses.push(`p.payment_date >= $${params.length}::date`);
  }
  if (filters.to) {
    params.push(filters.to);
    clauses.push(`p.payment_date <= $${params.length}::date`);
  }
  if (filters.search) {
    params.push(`%${filters.search}%`);
    clauses.push(
      `(p.receipt_number ILIKE $${params.length} OR st.full_name ILIKE $${params.length} OR st.student_code ILIKE $${params.length} OR COALESCE(p.reference_number, '') ILIKE $${params.length})`,
    );
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const countRes = await query<{ total: number }>(
    `SELECT COUNT(*)::int AS total
     FROM fee_payments p
     INNER JOIN students st ON st.id = p.student_id
     ${whereSql}`,
    params,
  );
  const total = countRes.rows[0]?.total ?? 0;

  const limitParam = params.length + 1;
  const offsetParam = params.length + 2;
  const rowsRes = await query<{
    id: string;
    receipt_number: string;
    invoice_id: string | null;
    invoice_number: string | null;
    student_id: string;
    student_name: string;
    student_code: string;
    amount: string;
    unallocated_amount: string;
    credited_to_wallet_amount: string;
    refunded_amount: string;
    active_allocated_amount: string;
    payment_method: PaymentMethod;
    payment_source: PaymentSource;
    accounting_status: AccountingStatus;
    reference_number: string | null;
    payer_name: string | null;
    payer_relation: string | null;
    payment_date: Date | string;
    status: PaymentStatus;
    financial_account_id: string | null;
    financial_account_code: string | null;
    financial_account_name: string | null;
    financial_account_masked: string | null;
    received_by_name: string | null;
    created_at: Date;
  }>(
    `SELECT p.id, p.receipt_number, p.invoice_id, i.invoice_number,
            p.student_id, st.full_name AS student_name, st.student_code,
            p.amount::text, p.unallocated_amount::text,
            p.credited_to_wallet_amount::text, p.refunded_amount::text,
            COALESCE(alloc.active_allocated, 0)::NUMERIC(14,2)::text AS active_allocated_amount,
            p.payment_method, p.payment_source, p.accounting_status,
            p.reference_number, p.payer_name, p.payer_relation,
            p.payment_date, p.status,
            p.financial_account_id,
            fa.code AS financial_account_code,
            fa.name AS financial_account_name,
            fa.account_number_masked AS financial_account_masked,
            u.full_name AS received_by_name,
            p.created_at
     FROM fee_payments p
     INNER JOIN students st ON st.id = p.student_id
     LEFT JOIN student_fee_invoices i ON i.id = p.invoice_id
     LEFT JOIN financial_accounts fa ON fa.id = p.financial_account_id
     LEFT JOIN users u ON u.id = p.received_by
     LEFT JOIN (
       SELECT payment_id, SUM(total_allocated_amount) AS active_allocated
       FROM payment_allocations
       WHERE status = 'active' AND payment_id IS NOT NULL
       GROUP BY payment_id
     ) alloc ON alloc.payment_id = p.id
     ${whereSql}
     ORDER BY p.payment_date DESC, p.created_at DESC
     LIMIT $${limitParam} OFFSET $${offsetParam}`,
    [...params, filters.pageSize, (filters.page - 1) * filters.pageSize],
  );

  return {
    total,
    page: filters.page,
    pageSize: filters.pageSize,
    items: rowsRes.rows.map((r) => ({
      id: r.id,
      receiptNumber: r.receipt_number,
      invoiceId: r.invoice_id,
      invoiceNumber: r.invoice_number,
      studentId: r.student_id,
      studentName: r.student_name,
      studentCode: r.student_code,
      amount: r.amount,
      allocatedAmount: r.active_allocated_amount,
      unallocatedAmount: r.unallocated_amount,
      creditedToWalletAmount: r.credited_to_wallet_amount,
      refundedAmount: r.refunded_amount,
      paymentMethod: r.payment_method,
      paymentSource: r.payment_source,
      accountingStatus: r.accounting_status,
      referenceNumber: r.reference_number,
      payerName: r.payer_name,
      payerRelation: r.payer_relation,
      paymentDate: dateStr(r.payment_date),
      status: r.status,
      financialAccountId: isExternalViewer ? null : r.financial_account_id,
      financialAccountCode: isExternalViewer ? null : r.financial_account_code,
      financialAccountName: isExternalViewer ? null : r.financial_account_name,
      financialAccountMasked: isExternalViewer ? null : r.financial_account_masked,
      receivedByName: isExternalViewer ? null : r.received_by_name,
      createdAt: r.created_at.toISOString(),
    })),
  };
}

export async function getPaymentDetail(
  paymentId: string,
  actor: { id: string; role: string },
) {
  const params: unknown[] = [paymentId];
  const ownership = buildFinanceOwnershipClause(actor.role, 2);
  let whereExtra = '';
  if (ownership) {
    params.push(actor.id);
    whereExtra = ` AND ${ownership}`;
  }

  const res = await query<{
    id: string;
    receipt_number: string;
    invoice_id: string | null;
    invoice_number: string | null;
    student_id: string;
    student_name: string;
    student_code: string;
    amount: string;
    unallocated_amount: string;
    credited_to_wallet_amount: string;
    refunded_amount: string;
    payment_method: PaymentMethod;
    payment_source: PaymentSource;
    accounting_status: AccountingStatus;
    financial_account_id: string | null;
    financial_account_code: string | null;
    financial_account_name: string | null;
    journal_entry_id: string | null;
    journal_entry_number: string | null;
    reference_number: string | null;
    payer_name: string | null;
    payer_relation: string | null;
    payment_date: Date | string;
    status: PaymentStatus;
    notes: string | null;
    reversal_reason: string | null;
    reversed_at: Date | null;
    received_by_name: string | null;
    created_at: Date;
  }>(
    `SELECT p.id, p.receipt_number, p.invoice_id, i.invoice_number,
            p.student_id, st.full_name AS student_name, st.student_code,
            p.amount::text, p.unallocated_amount::text,
            p.credited_to_wallet_amount::text, p.refunded_amount::text,
            p.payment_method, p.payment_source, p.accounting_status,
            p.financial_account_id, fa.code AS financial_account_code, fa.name AS financial_account_name,
            p.journal_entry_id, je.entry_number AS journal_entry_number,
            p.reference_number, p.payer_name, p.payer_relation,
            p.payment_date, p.status, p.notes,
            p.reversal_reason, p.reversed_at,
            u.full_name AS received_by_name, p.created_at
     FROM fee_payments p
     INNER JOIN students st ON st.id = p.student_id
     LEFT JOIN student_fee_invoices i ON i.id = p.invoice_id
     LEFT JOIN financial_accounts fa ON fa.id = p.financial_account_id
     LEFT JOIN journal_entries je ON je.id = p.journal_entry_id
     LEFT JOIN users u ON u.id = p.received_by
     WHERE p.id = $1${whereExtra}`,
    params,
  );
  const p = res.rows[0];
  if (!p) {
    throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment record not found.');
  }

  const allocations = await listPaymentAllocationsInternal(paymentId, actor);
  const activeAllocatedMinor = allocations
    .filter((a) => a.status === 'active')
    .reduce((acc, a) => acc + toMinorUnits(a.totalAllocatedAmount), 0n);

  const isLegacySingleDirect =
    p.payment_source === 'legacy_single' && p.accounting_status === 'legacy_unposted' && p.invoice_id;
  const allocatedForSummary =
    isLegacySingleDirect && p.status !== 'reversed' ? p.amount : fromMinorUnits(activeAllocatedMinor);

  const balanceSummary = computePaymentBalanceSummary({
    paymentAmount: p.amount,
    allocatedAmount: allocatedForSummary,
    unallocatedAmount: p.unallocated_amount,
    creditedToWalletAmount: p.credited_to_wallet_amount,
    refundedAmount: p.refunded_amount,
  });

  const isExternalViewer = actor.role === 'student' || actor.role === 'parent';

  return {
    payment: {
      id: p.id,
      receiptNumber: p.receipt_number,
      invoiceId: p.invoice_id,
      invoiceNumber: p.invoice_number,
      studentId: p.student_id,
      studentName: p.student_name,
      studentCode: p.student_code,
      amount: p.amount,
      paymentMethod: p.payment_method,
      paymentSource: p.payment_source,
      accountingStatus: p.accounting_status,
      financialAccountId: isExternalViewer ? null : p.financial_account_id,
      financialAccountCode: isExternalViewer ? null : p.financial_account_code,
      financialAccountName: isExternalViewer ? null : p.financial_account_name,
      journalEntryId: isExternalViewer ? null : p.journal_entry_id,
      journalEntryNumber: isExternalViewer ? null : p.journal_entry_number,
      referenceNumber: p.reference_number,
      payerName: p.payer_name,
      payerRelation: p.payer_relation,
      paymentDate: dateStr(p.payment_date),
      status: p.status,
      notes: p.notes,
      reversalReason: p.reversal_reason,
      reversedAt: p.reversed_at ? p.reversed_at.toISOString() : null,
      receivedByName: isExternalViewer ? null : p.received_by_name,
      createdAt: p.created_at.toISOString(),
    },
    balanceSummary,
    allocations,
  };
}

export async function getPaymentBalanceSummary(
  paymentId: string,
  actor: { id: string; role: string },
) {
  const detail = await getPaymentDetail(paymentId, actor);
  return {
    paymentId: detail.payment.id,
    receiptNumber: detail.payment.receiptNumber,
    status: detail.payment.status,
    accountingStatus: detail.payment.accountingStatus,
    ...detail.balanceSummary,
  };
}

async function listPaymentAllocationsInternal(
  paymentId: string,
  actor: { id: string; role: string },
) {
  const isExternalViewer = actor.role === 'student' || actor.role === 'parent';
  const allocRes = await query<{
    id: string;
    payment_id: string | null;
    student_id: string;
    source_type: string;
    total_allocated_amount: string;
    allocation_date: Date | string;
    status: string;
    journal_entry_id: string | null;
    journal_entry_number: string | null;
    reversal_reason: string | null;
    reversed_at: Date | null;
    created_at: Date;
  }>(
    `SELECT pa.id, pa.payment_id, pa.student_id, pa.source_type,
            pa.total_allocated_amount::text, pa.allocation_date, pa.status,
            pa.journal_entry_id, je.entry_number AS journal_entry_number,
            pa.reversal_reason, pa.reversed_at, pa.created_at
     FROM payment_allocations pa
     LEFT JOIN journal_entries je ON je.id = pa.journal_entry_id
     WHERE pa.payment_id = $1
     ORDER BY pa.allocation_date DESC, pa.created_at DESC`,
    [paymentId],
  );

  const allocIds = allocRes.rows.map((r) => r.id);
  const itemsByAlloc = new Map<
    string,
    Array<{
      id: string;
      invoiceId: string;
      invoiceNumber: string;
      invoiceItemId: string;
      description: string;
      feeCategoryId: string | null;
      feeCategoryName: string | null;
      allocatedAmount: string;
      status: string;
    }>
  >();

  if (allocIds.length > 0) {
    const itemsRes = await query<{
      id: string;
      allocation_id: string;
      invoice_id: string;
      invoice_number: string;
      invoice_item_id: string;
      description: string;
      fee_category_id: string | null;
      fee_category_name: string | null;
      allocated_amount: string;
      status: string;
    }>(
      `SELECT pai.id, pai.allocation_id, pai.invoice_id, i.invoice_number,
              pai.invoice_item_id, ii.description,
              pai.fee_category_id, fc.name AS fee_category_name,
              pai.allocated_amount::text, pai.status
       FROM payment_allocation_items pai
       INNER JOIN student_fee_invoices i ON i.id = pai.invoice_id
       INNER JOIN student_fee_invoice_items ii ON ii.id = pai.invoice_item_id
       LEFT JOIN fee_categories fc ON fc.id = pai.fee_category_id
       WHERE pai.allocation_id = ANY($1::uuid[])
       ORDER BY i.invoice_number ASC, pai.id ASC`,
      [allocIds],
    );
    for (const r of itemsRes.rows) {
      const list = itemsByAlloc.get(r.allocation_id) ?? [];
      list.push({
        id: r.id,
        invoiceId: r.invoice_id,
        invoiceNumber: r.invoice_number,
        invoiceItemId: r.invoice_item_id,
        description: r.description,
        feeCategoryId: r.fee_category_id,
        feeCategoryName: r.fee_category_name,
        allocatedAmount: r.allocated_amount,
        status: r.status,
      });
      itemsByAlloc.set(r.allocation_id, list);
    }
  }

  return allocRes.rows.map((a) => ({
    id: a.id,
    paymentId: a.payment_id,
    studentId: a.student_id,
    sourceType: a.source_type,
    totalAllocatedAmount: a.total_allocated_amount,
    allocationDate: dateStr(a.allocation_date),
    status: a.status,
    journalEntryId: isExternalViewer ? null : a.journal_entry_id,
    journalEntryNumber: isExternalViewer ? null : a.journal_entry_number,
    reversalReason: a.reversal_reason,
    reversedAt: a.reversed_at ? a.reversed_at.toISOString() : null,
    createdAt: a.created_at.toISOString(),
    items: itemsByAlloc.get(a.id) ?? [],
  }));
}

export async function listPaymentAllocations(
  paymentId: string,
  actor: { id: string; role: string },
) {
  const detail = await getPaymentDetail(paymentId, actor);
  return {
    paymentId: detail.payment.id,
    receiptNumber: detail.payment.receiptNumber,
    items: detail.allocations,
  };
}

export async function listAllocations(filters: {
  studentId?: string;
  paymentId?: string;
  invoiceId?: string;
  status?: 'active' | 'reversed';
  from?: string;
  to?: string;
  page: number;
  pageSize: number;
}) {
  const clauses: string[] = [];
  const params: unknown[] = [];

  if (filters.studentId) {
    params.push(filters.studentId);
    clauses.push(`pa.student_id = $${params.length}`);
  }
  if (filters.paymentId) {
    params.push(filters.paymentId);
    clauses.push(`pa.payment_id = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    clauses.push(`pa.status = $${params.length}`);
  }
  if (filters.from) {
    params.push(filters.from);
    clauses.push(`pa.allocation_date >= $${params.length}::date`);
  }
  if (filters.to) {
    params.push(filters.to);
    clauses.push(`pa.allocation_date <= $${params.length}::date`);
  }
  if (filters.invoiceId) {
    params.push(filters.invoiceId);
    clauses.push(
      `EXISTS (SELECT 1 FROM payment_allocation_items pai WHERE pai.allocation_id = pa.id AND pai.invoice_id = $${params.length})`,
    );
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const countRes = await query<{ total: number }>(
    `SELECT COUNT(*)::int AS total FROM payment_allocations pa ${whereSql}`,
    params,
  );
  const total = countRes.rows[0]?.total ?? 0;

  const limitParam = params.length + 1;
  const offsetParam = params.length + 2;
  const res = await query<{
    id: string;
    payment_id: string | null;
    receipt_number: string | null;
    student_id: string;
    student_name: string;
    student_code: string;
    source_type: string;
    total_allocated_amount: string;
    allocation_date: Date | string;
    status: string;
    journal_entry_number: string | null;
    item_count: number;
    created_at: Date;
  }>(
    `SELECT pa.id, pa.payment_id, p.receipt_number,
            pa.student_id, st.full_name AS student_name, st.student_code,
            pa.source_type, pa.total_allocated_amount::text, pa.allocation_date,
            pa.status, je.entry_number AS journal_entry_number,
            COUNT(pai.id)::int AS item_count,
            pa.created_at
     FROM payment_allocations pa
     INNER JOIN students st ON st.id = pa.student_id
     LEFT JOIN fee_payments p ON p.id = pa.payment_id
     LEFT JOIN journal_entries je ON je.id = pa.journal_entry_id
     LEFT JOIN payment_allocation_items pai ON pai.allocation_id = pa.id
     ${whereSql}
     GROUP BY pa.id, p.receipt_number, st.full_name, st.student_code, je.entry_number
     ORDER BY pa.allocation_date DESC, pa.created_at DESC
     LIMIT $${limitParam} OFFSET $${offsetParam}`,
    [...params, filters.pageSize, (filters.page - 1) * filters.pageSize],
  );

  return {
    total,
    page: filters.page,
    pageSize: filters.pageSize,
    items: res.rows.map((r) => ({
      id: r.id,
      paymentId: r.payment_id,
      receiptNumber: r.receipt_number,
      studentId: r.student_id,
      studentName: r.student_name,
      studentCode: r.student_code,
      sourceType: r.source_type,
      totalAllocatedAmount: r.total_allocated_amount,
      allocationDate: dateStr(r.allocation_date),
      status: r.status,
      journalEntryNumber: r.journal_entry_number,
      itemCount: r.item_count,
      createdAt: r.created_at.toISOString(),
    })),
  };
}

export async function getAllocationDetail(
  allocationId: string,
  actor: { id: string; role: string },
) {
  const params: unknown[] = [allocationId];
  const ownership = buildFinanceOwnershipClause(actor.role, 2);
  let whereExtra = '';
  if (ownership) {
    params.push(actor.id);
    whereExtra = ` AND ${ownership}`;
  }

  const headRes = await query<{
    id: string;
    payment_id: string | null;
    receipt_number: string | null;
    student_id: string;
    student_name: string;
    student_code: string;
    source_type: string;
    total_allocated_amount: string;
    allocation_date: Date | string;
    status: string;
    journal_entry_id: string | null;
    journal_entry_number: string | null;
    reversal_reason: string | null;
    reversed_at: Date | null;
    created_at: Date;
  }>(
    `SELECT pa.id, pa.payment_id, p.receipt_number,
            pa.student_id, st.full_name AS student_name, st.student_code,
            pa.source_type, pa.total_allocated_amount::text, pa.allocation_date,
            pa.status, pa.journal_entry_id, je.entry_number AS journal_entry_number,
            pa.reversal_reason, pa.reversed_at, pa.created_at
     FROM payment_allocations pa
     INNER JOIN students st ON st.id = pa.student_id
     LEFT JOIN fee_payments p ON p.id = pa.payment_id
     LEFT JOIN journal_entries je ON je.id = pa.journal_entry_id
     WHERE pa.id = $1${whereExtra}`,
    params,
  );
  const a = headRes.rows[0];
  if (!a) {
    throw new AppError(404, 'ALLOCATION_NOT_FOUND', 'Payment allocation not found.');
  }

  const itemsRes = await query<{
    id: string;
    invoice_id: string;
    invoice_number: string;
    invoice_item_id: string;
    description: string;
    fee_category_id: string | null;
    fee_category_name: string | null;
    allocated_amount: string;
    status: string;
  }>(
    `SELECT pai.id, pai.invoice_id, i.invoice_number,
            pai.invoice_item_id, ii.description,
            pai.fee_category_id, fc.name AS fee_category_name,
            pai.allocated_amount::text, pai.status
     FROM payment_allocation_items pai
     INNER JOIN student_fee_invoices i ON i.id = pai.invoice_id
     INNER JOIN student_fee_invoice_items ii ON ii.id = pai.invoice_item_id
     LEFT JOIN fee_categories fc ON fc.id = pai.fee_category_id
     WHERE pai.allocation_id = $1
     ORDER BY i.invoice_number ASC, pai.id ASC`,
    [allocationId],
  );

  const isExternalViewer = actor.role === 'student' || actor.role === 'parent';
  const itemSumMinor = itemsRes.rows.reduce((acc, r) => acc + toMinorUnits(r.allocated_amount), 0n);
  const headerMinor = toMinorUnits(a.total_allocated_amount);
  const unallocatedCategoryMinor = headerMinor > itemSumMinor ? headerMinor - itemSumMinor : 0n;

  return {
    allocation: {
      id: a.id,
      paymentId: a.payment_id,
      receiptNumber: a.receipt_number,
      studentId: a.student_id,
      studentName: a.student_name,
      studentCode: a.student_code,
      sourceType: a.source_type,
      totalAllocatedAmount: a.total_allocated_amount,
      allocationDate: dateStr(a.allocation_date),
      status: a.status,
      journalEntryId: isExternalViewer ? null : a.journal_entry_id,
      journalEntryNumber: isExternalViewer ? null : a.journal_entry_number,
      reversalReason: a.reversal_reason,
      reversedAt: a.reversed_at ? a.reversed_at.toISOString() : null,
      createdAt: a.created_at.toISOString(),
      categoryBreakdownStatus: unallocatedCategoryMinor === 0n ? 'complete' : 'unallocated',
      unallocatedCategoryAmount: fromMinorUnits(unallocatedCategoryMinor),
      items: itemsRes.rows.map((r) => ({
        id: r.id,
        invoiceId: r.invoice_id,
        invoiceNumber: r.invoice_number,
        invoiceItemId: r.invoice_item_id,
        description: r.description,
        feeCategoryId: r.fee_category_id,
        feeCategoryName: r.fee_category_name,
        allocatedAmount: r.allocated_amount,
        status: r.status,
      })),
    },
  };
}
