import type { PoolClient } from 'pg';
import { query, withTransaction } from '../db/pool.ts';
import { fromMinorUnits, toMinorUnits } from '../lib/money.ts';
import { AppError } from '../lib/errors.ts';
import {
  buildDualReceiptSnapshots,
  buildReceiptSequenceKey,
  computeNextPrintMetadata,
  evaluateReceiptAccess,
  formatReceiptNumber,
  type ReceiptAllocationInvoiceSnapshot,
  type ReceiptPrintType,
  type ReceiptSchoolSnapshot,
  type ReceiptSnapshot,
  type ReceiptStatus,
  type ReceiptStudentSnapshot,
  type ReceiptType,
} from '../lib/financeReceipts.ts';
import type { ActorAuthContext } from '../repositories/accountingRepository.ts';
import { buildFinanceOwnershipClause, type FinanceMeta } from '../repositories/financeRepository.ts';
import { writeAuditLog } from '../repositories/userRepository.ts';

function toIsoDate(value: string | Date | null | undefined): string {
  if (!value) return '';
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10);
}

function toIsoTimestamp(value: string | Date | null | undefined): string {
  if (!value) return '';
  return value instanceof Date ? value.toISOString() : String(value);
}

async function nextReceiptTypeSequence(
  client: PoolClient,
  receiptType: ReceiptType,
  isoDate: string,
): Promise<string> {
  const { prefix, key, year } = buildReceiptSequenceKey(receiptType, isoDate);
  await client.query(
    `INSERT INTO finance_sequences (seq_key, last_value) VALUES ($1, 0) ON CONFLICT (seq_key) DO NOTHING`,
    [key],
  );
  const res = await client.query<{ last_value: string }>(
    `UPDATE finance_sequences SET last_value = last_value + 1 WHERE seq_key = $1 RETURNING last_value`,
    [key],
  );
  const seq = Number(res.rows[0]!.last_value);
  return formatReceiptNumber(prefix, year, seq);
}

async function loadSchoolSnapshotTx(client: PoolClient): Promise<ReceiptSchoolSnapshot> {
  const res = await client.query<{
    school_name: string;
    school_code: string | null;
    tagline: string | null;
    address: string | null;
    phone: string | null;
    email: string | null;
    website: string | null;
    logo_url: string | null;
    currency_code: string;
    currency_symbol: string;
    report_footer_text: string | null;
  }>(
    `SELECT school_name, school_code, tagline, address, phone, email, website,
            logo_url, currency_code, currency_symbol, report_footer_text
     FROM school_settings
     WHERE id = 1`,
  );
  const row = res.rows[0];
  return {
    schoolName: row?.school_name ?? 'School Monitor',
    schoolCode: row?.school_code ?? null,
    tagline: row?.tagline ?? null,
    address: row?.address ?? null,
    phone: row?.phone ?? null,
    email: row?.email ?? null,
    website: row?.website ?? null,
    logoUrl: row?.logo_url ?? null,
    currencyCode: row?.currency_code ?? 'USD',
    currencySymbol: row?.currency_symbol ?? '$',
    reportFooterText: row?.report_footer_text ?? null,
  };
}

async function loadStudentSnapshotTx(
  client: PoolClient,
  studentId: string,
): Promise<ReceiptStudentSnapshot> {
  const res = await client.query<{
    id: string;
    student_code: string;
    full_name: string;
    academic_year: string | null;
    class_name: string | null;
    section_name: string | null;
    roll_number: string | null;
  }>(
    `SELECT st.id, st.student_code, st.full_name,
            en.academic_year, en.class_name, en.section_name, en.roll_number
     FROM students st
     LEFT JOIN student_enrollments en
       ON en.student_id = st.id AND en.is_current = TRUE
     WHERE st.id = $1`,
    [studentId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError(404, 'STUDENT_NOT_FOUND', 'Student not found for receipt generation.');
  }
  return {
    id: row.id,
    studentCode: row.student_code,
    fullName: row.full_name,
    academicYear: row.academic_year ?? null,
    className: row.class_name ?? null,
    sectionName: row.section_name ?? null,
    rollNumber: row.roll_number ?? null,
  };
}

async function loadPaymentAllocationSnapshotsTx(
  client: PoolClient,
  paymentId: string,
): Promise<ReceiptAllocationInvoiceSnapshot[]> {
  const res = await client.query<{
    invoice_id: string;
    invoice_number: string;
    billing_period: string;
    academic_year_name: string | null;
    class_name: string | null;
    invoice_net_amount: string;
    invoice_balance_amount: string;
    invoice_item_id: string;
    fee_category_id: string | null;
    category_name: string | null;
    item_description: string;
    allocated_amount: string;
  }>(
    `SELECT pai.invoice_id,
            inv.invoice_number,
            inv.billing_period,
            ay.name AS academic_year_name,
            cls.name AS class_name,
            inv.net_amount::text AS invoice_net_amount,
            inv.balance_amount::text AS invoice_balance_amount,
            pai.invoice_item_id,
            pai.fee_category_id,
            fc.name AS category_name,
            ii.description AS item_description,
            pai.allocated_amount::text
     FROM payment_allocations pa
     INNER JOIN payment_allocation_items pai
       ON pai.allocation_id = pa.id AND pai.status = 'active'
     INNER JOIN student_fee_invoices inv ON inv.id = pai.invoice_id
     INNER JOIN student_fee_invoice_items ii ON ii.id = pai.invoice_item_id
     LEFT JOIN fee_categories fc ON fc.id = pai.fee_category_id
     LEFT JOIN academic_years ay ON ay.id = inv.academic_year_id
     LEFT JOIN school_classes cls ON cls.id = inv.class_id
     WHERE pa.payment_id = $1
       AND pa.status = 'active'
     ORDER BY inv.invoice_number ASC, ii.description ASC`,
    [paymentId],
  );

  const byInvoice = new Map<
    string,
    {
      invoiceId: string;
      invoiceNumber: string;
      billingPeriod: string;
      academicYearName: string | null;
      className: string | null;
      invoiceNetAmount: string;
      remainingBalanceAfter: string;
      allocatedMinor: bigint;
      items: ReceiptAllocationInvoiceSnapshot['items'];
    }
  >();

  for (const row of res.rows) {
    let entry = byInvoice.get(row.invoice_id);
    if (!entry) {
      entry = {
        invoiceId: row.invoice_id,
        invoiceNumber: row.invoice_number,
        billingPeriod: row.billing_period,
        academicYearName: row.academic_year_name,
        className: row.class_name,
        invoiceNetAmount: fromMinorUnits(toMinorUnits(row.invoice_net_amount)),
        remainingBalanceAfter: fromMinorUnits(toMinorUnits(row.invoice_balance_amount)),
        allocatedMinor: 0n,
        items: [],
      };
      byInvoice.set(row.invoice_id, entry);
    }
    const itemMinor = toMinorUnits(row.allocated_amount);
    entry.allocatedMinor += itemMinor;
    entry.items.push({
      invoiceItemId: row.invoice_item_id,
      categoryId: row.fee_category_id,
      categoryName: row.category_name ?? 'General Fee',
      description: row.item_description,
      allocatedAmount: fromMinorUnits(itemMinor),
    });
  }

  return Array.from(byInvoice.values()).map((e) => ({
    invoiceId: e.invoiceId,
    invoiceNumber: e.invoiceNumber,
    billingPeriod: e.billingPeriod,
    academicYearName: e.academicYearName,
    className: e.className,
    invoiceNetAmount: e.invoiceNetAmount,
    allocatedAmount: fromMinorUnits(e.allocatedMinor),
    remainingBalanceAfter: e.remainingBalanceAfter,
    items: e.items,
  }));
}

export interface IssuedReceiptSummary {
  id: string;
  paymentId: string;
  receiptType: ReceiptType;
  receiptNumber: string;
  status: ReceiptStatus;
  createdAt: string;
}

/**
 * Fetches existing active receipts for a payment inside a transaction.
 * Used for idempotency replays in collectPayment().
 */
export async function getPaymentReceiptSummariesTx(
  client: PoolClient,
  paymentId: string,
): Promise<IssuedReceiptSummary[]> {
  const res = await client.query<{
    id: string;
    payment_id: string;
    receipt_type: ReceiptType;
    receipt_number: string;
    status: ReceiptStatus;
    created_at: Date | string;
  }>(
    `SELECT id, payment_id, receipt_type, receipt_number, status, created_at
     FROM receipts
     WHERE payment_id = $1 AND status = 'active'
     ORDER BY CASE WHEN receipt_type = 'student_guardian' THEN 0 ELSE 1 END`,
    [paymentId],
  );
  return res.rows.map((r) => ({
    id: r.id,
    paymentId: r.payment_id,
    receiptType: r.receipt_type,
    receiptNumber: r.receipt_number,
    status: r.status,
    createdAt: toIsoTimestamp(r.created_at),
  }));
}

/**
 * Atomically generates and persists the EXACT TWO distinct receipt records for a newly
 * confirmed payment inside the SAME transaction as payment confirmation:
 *   1. student_guardian  (RCP-SG-YYYY-NNNNNN)
 *   2. institutional_office (RCP-IO-YYYY-NNNNNN)
 *
 * Idempotent: if active receipts already exist for paymentId, returns them without duplicating.
 * If anything throws here, the caller's payment transaction rolls back completely.
 */
export async function issueDualReceiptsForPaymentTx(
  client: PoolClient,
  params: {
    paymentId: string;
    studentId: string;
    legacyReceiptNumber: string;
    paymentDate: string;
    paymentMethod: string;
    paymentSource: string;
    referenceNumber: string | null;
    payerName: string | null;
    payerRelation: string | null;
    notes: string | null;
    amount: string;
    allocatedAmount: string;
    unallocatedAmount: string;
    creditedToWalletAmount: string;
    financialAccountId: string;
    journalEntryId: string | null;
    journalEntryNumber: string | null;
    allocationJournalEntryId: string | null;
    allocationJournalEntryNumber: string | null;
    walletJournalEntryId: string | null;
    walletJournalEntryNumber: string | null;
    idempotencyKeyBase?: string | null;
  },
  meta: FinanceMeta,
): Promise<IssuedReceiptSummary[]> {
  // Serialize per-payment receipt issuance to guarantee zero duplicates under concurrency.
  await client.query(
    `SELECT pg_advisory_xact_lock(hashtext('dual_receipts:' || $1::text))`,
    [params.paymentId],
  );

  const existing = await getPaymentReceiptSummariesTx(client, params.paymentId);
  if (existing.length === 2) {
    return existing;
  }
  if (existing.length > 0) {
    throw new AppError(
      409,
      'INCOMPLETE_RECEIPT_PAIR',
      'Payment already has a partial receipt record. Manual reconciliation required before issuing receipts.',
    );
  }

  const [school, student, allocations, finAccRes, collectorRes] = await Promise.all([
    loadSchoolSnapshotTx(client),
    loadStudentSnapshotTx(client, params.studentId),
    loadPaymentAllocationSnapshotsTx(client, params.paymentId),
    client.query<{
      id: string;
      code: string;
      name: string;
      account_type: string;
      provider_name: string | null;
      account_number_masked: string | null;
      branch_name: string | null;
    }>(
      `SELECT id, code, name, account_type, provider_name, account_number_masked, branch_name
       FROM financial_accounts
       WHERE id = $1`,
      [params.financialAccountId],
    ),
    client.query<{ full_name: string }>(
      `SELECT full_name FROM users WHERE id = $1`,
      [meta.actorUserId],
    ),
  ]);

  const finAcc = finAccRes.rows[0];
  if (!finAcc) {
    throw new AppError(
      404,
      'FINANCIAL_ACCOUNT_NOT_FOUND',
      'Financial account not found while building receipt snapshot.',
    );
  }
  const collectorName = collectorRes.rows[0]?.full_name ?? 'Authorized Staff';

  const [studentReceiptNumber, institutionalReceiptNumber] = [
    await nextReceiptTypeSequence(client, 'student_guardian', params.paymentDate),
    await nextReceiptTypeSequence(client, 'institutional_office', params.paymentDate),
  ];

  const issuedAt = new Date().toISOString();
  const { studentGuardianSnapshot, institutionalOfficeSnapshot } = buildDualReceiptSnapshots({
    studentReceiptNumber,
    institutionalReceiptNumber,
    issuedAt,
    school,
    student,
    payer: {
      name: params.payerName,
      relation: params.payerRelation,
    },
    payment: {
      method: params.paymentMethod,
      referenceNumber: params.referenceNumber,
      paymentDate: params.paymentDate,
      paymentSource: params.paymentSource,
      amount: params.amount,
      allocatedAmount: params.allocatedAmount,
      unallocatedAmount: params.unallocatedAmount,
      creditedToWalletAmount: params.creditedToWalletAmount,
      legacyReceiptNumber: params.legacyReceiptNumber,
      notes: params.notes,
    },
    financialAccount: {
      id: finAcc.id,
      code: finAcc.code,
      name: finAcc.name,
      accountType: finAcc.account_type,
      providerName: finAcc.provider_name,
      accountNumberMasked: finAcc.account_number_masked,
      branchName: finAcc.branch_name,
    },
    allocations,
    institutional: {
      paymentId: params.paymentId,
      journalEntryId: params.journalEntryId,
      journalEntryNumber: params.journalEntryNumber,
      walletJournalEntryId: params.walletJournalEntryId,
      walletJournalEntryNumber: params.walletJournalEntryNumber,
      allocationJournalEntryId: params.allocationJournalEntryId,
      allocationJournalEntryNumber: params.allocationJournalEntryNumber,
      collectorUserId: meta.actorUserId,
      collectorName,
    },
  });

  const sgIdemKey = params.idempotencyKeyBase ? `${params.idempotencyKeyBase}:rcp:sg` : `rcp:sg:${params.paymentId}`;
  const ioIdemKey = params.idempotencyKeyBase ? `${params.idempotencyKeyBase}:rcp:io` : `rcp:io:${params.paymentId}`;

  const insSg = await client.query<{
    id: string;
    payment_id: string;
    receipt_type: ReceiptType;
    receipt_number: string;
    status: ReceiptStatus;
    created_at: Date | string;
  }>(
    `INSERT INTO receipts (
       payment_id, receipt_type, receipt_number, snapshot_json, status, idempotency_key, created_by
     ) VALUES ($1, 'student_guardian', $2, $3::jsonb, 'active', $4, $5)
     RETURNING id, payment_id, receipt_type, receipt_number, status, created_at`,
    [params.paymentId, studentReceiptNumber, JSON.stringify(studentGuardianSnapshot), sgIdemKey, meta.actorUserId],
  );

  const insIo = await client.query<{
    id: string;
    payment_id: string;
    receipt_type: ReceiptType;
    receipt_number: string;
    status: ReceiptStatus;
    created_at: Date | string;
  }>(
    `INSERT INTO receipts (
       payment_id, receipt_type, receipt_number, snapshot_json, status, idempotency_key, created_by
     ) VALUES ($1, 'institutional_office', $2, $3::jsonb, 'active', $4, $5)
     RETURNING id, payment_id, receipt_type, receipt_number, status, created_at`,
    [params.paymentId, institutionalReceiptNumber, JSON.stringify(institutionalOfficeSnapshot), ioIdemKey, meta.actorUserId],
  );

  const sgRow = insSg.rows[0]!;
  const ioRow = insIo.rows[0]!;

  await writeAuditLog(client, {
    actorUserId: meta.actorUserId,
    eventType: 'dual_receipts_issued',
    targetType: 'fee_payment',
    targetId: params.paymentId,
    severity: 'info',
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    metadata: {
      paymentId: params.paymentId,
      studentReceiptId: sgRow.id,
      studentReceiptNumber: sgRow.receipt_number,
      institutionalReceiptId: ioRow.id,
      institutionalReceiptNumber: ioRow.receipt_number,
      amount: params.amount,
      allocationCount: allocations.length,
    },
  });

  return [
    {
      id: sgRow.id,
      paymentId: sgRow.payment_id,
      receiptType: sgRow.receipt_type,
      receiptNumber: sgRow.receipt_number,
      status: sgRow.status,
      createdAt: toIsoTimestamp(sgRow.created_at),
    },
    {
      id: ioRow.id,
      paymentId: ioRow.payment_id,
      receiptType: ioRow.receipt_type,
      receiptNumber: ioRow.receipt_number,
      status: ioRow.status,
      createdAt: toIsoTimestamp(ioRow.created_at),
    },
  ];
}

// =============================================================================
// RECEIPT QUERY SERVICES (RBAC + OWNERSHIP SCOPED)
// =============================================================================

async function checkStudentOwnership(studentId: string, actor: ActorAuthContext): Promise<boolean> {
  if (actor.role !== 'student' && actor.role !== 'parent') {
    return true;
  }
  const clause = buildFinanceOwnershipClause(actor.role, 2);
  if (!clause) return false;
  const res = await query<{ ok: number }>(
    `SELECT 1 AS ok FROM students st WHERE st.id = $1 AND (${clause})`,
    [studentId, actor.userId],
  );
  return Boolean(res.rows[0]);
}

export async function listReceipts(
  filters: {
    studentId?: string;
    paymentId?: string;
    receiptType?: ReceiptType;
    status?: ReceiptStatus;
    from?: string;
    to?: string;
    search?: string;
    page: number;
    pageSize: number;
  },
  actor: ActorAuthContext,
) {
  const isFamily = actor.role === 'student' || actor.role === 'parent';
  if (isFamily && filters.receiptType === 'institutional_office') {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Institutional/Office receipt copies are restricted to authorized finance staff.',
    );
  }

  const conditions: string[] = [];
  const params: unknown[] = [];

  if (isFamily) {
    conditions.push(`r.receipt_type = 'student_guardian'`);
    params.push(actor.userId);
    const ownershipClause = buildFinanceOwnershipClause(actor.role, params.length);
    if (ownershipClause) {
      conditions.push(`(${ownershipClause})`);
    }
  } else if (filters.receiptType) {
    params.push(filters.receiptType);
    conditions.push(`r.receipt_type = $${params.length}`);
  }

  if (filters.studentId) {
    params.push(filters.studentId);
    conditions.push(`fp.student_id = $${params.length}`);
  }
  if (filters.paymentId) {
    params.push(filters.paymentId);
    conditions.push(`r.payment_id = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    conditions.push(`r.status = $${params.length}`);
  }
  if (filters.from) {
    params.push(filters.from);
    conditions.push(`fp.payment_date >= $${params.length}::date`);
  }
  if (filters.to) {
    params.push(filters.to);
    conditions.push(`fp.payment_date <= $${params.length}::date`);
  }
  if (filters.search) {
    params.push(`%${filters.search.toLowerCase()}%`);
    const p = `$${params.length}`;
    conditions.push(
      `(LOWER(r.receipt_number) LIKE ${p} OR LOWER(fp.receipt_number) LIKE ${p} OR LOWER(st.full_name) LIKE ${p} OR LOWER(st.student_code) LIKE ${p})`,
    );
  }

  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const countRes = await query<{ total: string }>(
    `SELECT COUNT(*)::text AS total
     FROM receipts r
     INNER JOIN fee_payments fp ON fp.id = r.payment_id
     INNER JOIN students st ON st.id = fp.student_id
     ${whereSql}`,
    params,
  );
  const total = Number(countRes.rows[0]?.total ?? 0);

  const offset = (filters.page - 1) * filters.pageSize;
  const rowsRes = await query<{
    id: string;
    payment_id: string;
    receipt_type: ReceiptType;
    receipt_number: string;
    legacy_receipt_number: string;
    status: ReceiptStatus;
    student_id: string;
    student_name: string;
    student_code: string;
    payment_date: Date | string;
    payment_method: string;
    amount: string;
    print_count: string;
    last_printed_at: Date | string | null;
    created_at: Date | string;
  }>(
    `SELECT r.id,
            r.payment_id,
            r.receipt_type,
            r.receipt_number,
            fp.receipt_number AS legacy_receipt_number,
            r.status,
            st.id AS student_id,
            st.full_name AS student_name,
            st.student_code,
            fp.payment_date,
            fp.payment_method,
            fp.amount::text,
            COALESCE(pl.print_count, 0)::text AS print_count,
            pl.last_printed_at,
            r.created_at
     FROM receipts r
     INNER JOIN fee_payments fp ON fp.id = r.payment_id
     INNER JOIN students st ON st.id = fp.student_id
     LEFT JOIN LATERAL (
       SELECT COUNT(*) AS print_count, MAX(printed_at) AS last_printed_at
       FROM receipt_print_logs l
       WHERE l.receipt_id = r.id
     ) pl ON TRUE
     ${whereSql}
     ORDER BY r.created_at DESC, r.receipt_type ASC
     LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
    [...params, filters.pageSize, offset],
  );

  return {
    items: rowsRes.rows.map((row) => ({
      id: row.id,
      paymentId: row.payment_id,
      receiptType: row.receipt_type,
      receiptNumber: row.receipt_number,
      legacyReceiptNumber: row.legacy_receipt_number,
      status: row.status,
      studentId: row.student_id,
      studentName: row.student_name,
      studentCode: row.student_code,
      paymentDate: toIsoDate(row.payment_date),
      paymentMethod: row.payment_method,
      amount: fromMinorUnits(toMinorUnits(row.amount)),
      printCount: Number(row.print_count),
      lastPrintedAt: row.last_printed_at ? toIsoTimestamp(row.last_printed_at) : null,
      createdAt: toIsoTimestamp(row.created_at),
    })),
    page: filters.page,
    pageSize: filters.pageSize,
    total,
  };
}

export async function listPaymentReceipts(paymentId: string, actor: ActorAuthContext) {
  const payRes = await query<{ id: string; student_id: string; receipt_number: string }>(
    `SELECT id, student_id, receipt_number FROM fee_payments WHERE id = $1`,
    [paymentId],
  );
  const payment = payRes.rows[0];
  if (!payment) {
    throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment not found.');
  }

  const ownsStudent = await checkStudentOwnership(payment.student_id, actor);
  if (!ownsStudent) {
    throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment not found.');
  }

  const isFamily = actor.role === 'student' || actor.role === 'parent';
  const typeFilter = isFamily ? `AND r.receipt_type = 'student_guardian'` : '';

  const res = await query<{
    id: string;
    payment_id: string;
    receipt_type: ReceiptType;
    receipt_number: string;
    status: ReceiptStatus;
    snapshot_json: ReceiptSnapshot;
    print_count: string;
    last_printed_at: Date | string | null;
    created_at: Date | string;
  }>(
    `SELECT r.id, r.payment_id, r.receipt_type, r.receipt_number, r.status, r.snapshot_json,
            COALESCE(pl.print_count, 0)::text AS print_count,
            pl.last_printed_at,
            r.created_at
     FROM receipts r
     LEFT JOIN LATERAL (
       SELECT COUNT(*) AS print_count, MAX(printed_at) AS last_printed_at
       FROM receipt_print_logs l
       WHERE l.receipt_id = r.id
     ) pl ON TRUE
     WHERE r.payment_id = $1 ${typeFilter}
     ORDER BY CASE WHEN r.receipt_type = 'student_guardian' THEN 0 ELSE 1 END`,
    [paymentId],
  );

  return {
    paymentId: payment.id,
    legacyReceiptNumber: payment.receipt_number,
    hasDualReceipts: res.rows.some((r) => r.receipt_type === 'student_guardian') &&
      (isFamily || res.rows.some((r) => r.receipt_type === 'institutional_office')),
    receipts: res.rows.map((row) => ({
      id: row.id,
      paymentId: row.payment_id,
      receiptType: row.receipt_type,
      receiptNumber: row.receipt_number,
      status: row.status,
      printCount: Number(row.print_count),
      lastPrintedAt: row.last_printed_at ? toIsoTimestamp(row.last_printed_at) : null,
      isReprintNext: Number(row.print_count) > 0,
      createdAt: toIsoTimestamp(row.created_at),
      snapshot: row.snapshot_json,
    })),
  };
}

export async function getInstitutionalReceiptForPayment(paymentId: string, actor: ActorAuthContext) {
  const access = evaluateReceiptAccess({
    role: actor.role,
    permissions: actor.permissions,
    receiptType: 'institutional_office',
    ownsStudent: true,
    action: 'view_receipt',
  });
  if (!access.allowed) {
    throw new AppError(403, access.code ?? 'FORBIDDEN', access.message ?? 'Access denied.');
  }

  const res = await query<{
    id: string;
    payment_id: string;
    receipt_type: ReceiptType;
    receipt_number: string;
    status: ReceiptStatus;
    void_reason: string | null;
    voided_at: Date | string | null;
    snapshot_json: ReceiptSnapshot;
    print_count: string;
    last_printed_at: Date | string | null;
    created_at: Date | string;
  }>(
    `SELECT r.id, r.payment_id, r.receipt_type, r.receipt_number, r.status,
            r.void_reason, r.voided_at, r.snapshot_json,
            COALESCE(pl.print_count, 0)::text AS print_count,
            pl.last_printed_at,
            r.created_at
     FROM receipts r
     LEFT JOIN LATERAL (
       SELECT COUNT(*) AS print_count, MAX(printed_at) AS last_printed_at
       FROM receipt_print_logs l
       WHERE l.receipt_id = r.id
     ) pl ON TRUE
     WHERE r.payment_id = $1
       AND r.receipt_type = 'institutional_office'
     ORDER BY r.created_at DESC
     LIMIT 1`,
    [paymentId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError(
      404,
      'RECEIPT_NOT_FOUND',
      'No institutional receipt exists for this payment (historical payments are not fabricated).',
    );
  }
  return {
    id: row.id,
    paymentId: row.payment_id,
    receiptType: row.receipt_type,
    receiptNumber: row.receipt_number,
    status: row.status,
    voidReason: row.void_reason,
    voidedAt: row.voided_at ? toIsoTimestamp(row.voided_at) : null,
    printCount: Number(row.print_count),
    lastPrintedAt: row.last_printed_at ? toIsoTimestamp(row.last_printed_at) : null,
    isReprintNext: Number(row.print_count) > 0,
    createdAt: toIsoTimestamp(row.created_at),
    snapshot: row.snapshot_json,
  };
}

export async function listStudentReceipts(studentId: string, actor: ActorAuthContext) {
  const ownsStudent = await checkStudentOwnership(studentId, actor);
  if (!ownsStudent) {
    throw new AppError(404, 'STUDENT_NOT_FOUND', 'Student not found.');
  }
  return listReceipts({ studentId, page: 1, pageSize: 100 }, actor);
}

export async function getReceiptDetail(receiptId: string, actor: ActorAuthContext) {
  const res = await query<{
    id: string;
    payment_id: string;
    student_id: string;
    receipt_type: ReceiptType;
    receipt_number: string;
    status: ReceiptStatus;
    void_reason: string | null;
    voided_at: Date | string | null;
    snapshot_json: ReceiptSnapshot;
    print_count: string;
    last_printed_at: Date | string | null;
    created_at: Date | string;
  }>(
    `SELECT r.id, r.payment_id, fp.student_id, r.receipt_type, r.receipt_number, r.status,
            r.void_reason, r.voided_at, r.snapshot_json,
            COALESCE(pl.print_count, 0)::text AS print_count,
            pl.last_printed_at,
            r.created_at
     FROM receipts r
     INNER JOIN fee_payments fp ON fp.id = r.payment_id
     LEFT JOIN LATERAL (
       SELECT COUNT(*) AS print_count, MAX(printed_at) AS last_printed_at
       FROM receipt_print_logs l
       WHERE l.receipt_id = r.id
     ) pl ON TRUE
     WHERE r.id = $1`,
    [receiptId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new AppError(404, 'RECEIPT_NOT_FOUND', 'Receipt not found.');
  }

  const ownsStudent = await checkStudentOwnership(row.student_id, actor);
  const access = evaluateReceiptAccess({
    role: actor.role,
    permissions: actor.permissions,
    receiptType: row.receipt_type,
    ownsStudent,
    action: 'view_receipt',
  });
  if (!access.allowed) {
    throw new AppError(
      access.code === 'RECEIPT_NOT_FOUND' ? 404 : 403,
      access.code ?? 'FORBIDDEN',
      access.message ?? 'Access denied.',
    );
  }

  const printCount = Number(row.print_count);
  return {
    id: row.id,
    paymentId: row.payment_id,
    studentId: row.student_id,
    receiptType: row.receipt_type,
    receiptNumber: row.receipt_number,
    status: row.status,
    voidReason: row.void_reason,
    voidedAt: row.voided_at ? toIsoTimestamp(row.voided_at) : null,
    printCount,
    lastPrintedAt: row.last_printed_at ? toIsoTimestamp(row.last_printed_at) : null,
    isReprintNext: printCount > 0,
    createdAt: toIsoTimestamp(row.created_at),
    snapshot: row.snapshot_json,
  };
}

export async function getReceiptPrintHistory(receiptId: string, actor: ActorAuthContext) {
  const access = evaluateReceiptAccess({
    role: actor.role,
    permissions: actor.permissions,
    receiptType: 'institutional_office',
    ownsStudent: true,
    action: 'view_print_history',
  });
  if (!access.allowed) {
    throw new AppError(403, access.code ?? 'FORBIDDEN', access.message ?? 'Access denied.');
  }

  const receiptExists = await query<{ id: string; receipt_number: string; receipt_type: ReceiptType }>(
    `SELECT id, receipt_number, receipt_type FROM receipts WHERE id = $1`,
    [receiptId],
  );
  if (!receiptExists.rows[0]) {
    throw new AppError(404, 'RECEIPT_NOT_FOUND', 'Receipt not found.');
  }

  const logsRes = await query<{
    id: string;
    receipt_id: string;
    printed_by: string;
    printed_by_name: string;
    printed_at: Date | string;
    print_type: ReceiptPrintType;
    copy_number: number;
    reprint_reason: string | null;
  }>(
    `SELECT l.id, l.receipt_id, l.printed_by, u.full_name AS printed_by_name,
            l.printed_at, l.print_type, l.copy_number, l.reprint_reason
     FROM receipt_print_logs l
     INNER JOIN users u ON u.id = l.printed_by
     WHERE l.receipt_id = $1
     ORDER BY l.copy_number DESC`,
    [receiptId],
  );

  return {
    receiptId,
    receiptNumber: receiptExists.rows[0].receipt_number,
    receiptType: receiptExists.rows[0].receipt_type,
    printCount: logsRes.rows.length,
    logs: logsRes.rows.map((l) => ({
      id: l.id,
      receiptId: l.receipt_id,
      printedBy: l.printed_by,
      printedByName: l.printed_by_name,
      printedAt: toIsoTimestamp(l.printed_at),
      printType: l.print_type,
      copyNumber: l.copy_number,
      reprintReason: l.reprint_reason,
    })),
  };
}

/**
 * Records an immutable print or reprint event on a receipt under a row-level lock.
 * - Does NOT duplicate receipts.
 * - Enforces 'original' strictly for copy_number 1.
 * - Enforces 'reprint' with mandatory reason (>= 3 chars) for subsequent copies.
 * - Returns snapshot + printLog + showDuplicateWatermark.
 */
export async function recordReceiptPrint(
  receiptId: string,
  input: { mode: ReceiptPrintType; reason?: string | null },
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const receiptRes = await client.query<{
      id: string;
      payment_id: string;
      student_id: string;
      receipt_type: ReceiptType;
      receipt_number: string;
      status: ReceiptStatus;
      snapshot_json: ReceiptSnapshot;
    }>(
      `SELECT r.id, r.payment_id, fp.student_id, r.receipt_type, r.receipt_number, r.status, r.snapshot_json
       FROM receipts r
       INNER JOIN fee_payments fp ON fp.id = r.payment_id
       WHERE r.id = $1
       FOR UPDATE OF r`,
      [receiptId],
    );
    const receipt = receiptRes.rows[0];
    if (!receipt) {
      throw new AppError(404, 'RECEIPT_NOT_FOUND', 'Receipt not found.');
    }

    let ownsStudent = true;
    if (actor.role === 'student' || actor.role === 'parent') {
      const clause = buildFinanceOwnershipClause(actor.role, 2);
      if (!clause) {
        ownsStudent = false;
      } else {
        const ownRes = await client.query<{ ok: number }>(
          `SELECT 1 AS ok FROM students st WHERE st.id = $1 AND (${clause})`,
          [receipt.student_id, actor.userId],
        );
        ownsStudent = Boolean(ownRes.rows[0]);
      }
    }

    const access = evaluateReceiptAccess({
      role: actor.role,
      permissions: actor.permissions,
      receiptType: receipt.receipt_type,
      ownsStudent,
      action: input.mode === 'original' ? 'print_original' : 'reprint',
    });
    if (!access.allowed) {
      throw new AppError(
        access.code === 'RECEIPT_NOT_FOUND' ? 404 : 403,
        access.code ?? 'FORBIDDEN',
        access.message ?? 'Access denied.',
      );
    }

    const countRes = await client.query<{ cnt: string }>(
      `SELECT COUNT(*)::text AS cnt FROM receipt_print_logs WHERE receipt_id = $1`,
      [receipt.id],
    );
    const existingPrintCount = Number(countRes.rows[0]?.cnt ?? 0);

    const nextMeta = computeNextPrintMetadata({
      existingPrintCount,
      requestedMode: input.mode,
      reason: input.reason,
    });

    const ins = await client.query<{
      id: string;
      receipt_id: string;
      printed_by: string;
      printed_at: Date | string;
      print_type: ReceiptPrintType;
      copy_number: number;
      reprint_reason: string | null;
    }>(
      `INSERT INTO receipt_print_logs (
         receipt_id, printed_by, print_type, copy_number, reprint_reason
       ) VALUES ($1, $2, $3, $4, $5)
       RETURNING id, receipt_id, printed_by, printed_at, print_type, copy_number, reprint_reason`,
      [receipt.id, meta.actorUserId, nextMeta.printType, nextMeta.copyNumber, nextMeta.reprintReason],
    );
    const log = ins.rows[0]!;

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: nextMeta.printType === 'original' ? 'receipt_printed' : 'receipt_reprinted',
      targetType: 'receipt',
      targetId: receipt.id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        receiptId: receipt.id,
        receiptNumber: receipt.receipt_number,
        receiptType: receipt.receipt_type,
        paymentId: receipt.payment_id,
        printType: nextMeta.printType,
        copyNumber: nextMeta.copyNumber,
        reprintReason: nextMeta.reprintReason,
      },
    });

    return {
      receiptId: receipt.id,
      receiptNumber: receipt.receipt_number,
      receiptType: receipt.receipt_type,
      status: receipt.status,
      showDuplicateWatermark: nextMeta.showDuplicateWatermark,
      printLog: {
        id: log.id,
        receiptId: log.receipt_id,
        printedBy: log.printed_by,
        printedAt: toIsoTimestamp(log.printed_at),
        printType: log.print_type,
        copyNumber: log.copy_number,
        reprintReason: log.reprint_reason,
      },
      snapshot: receipt.snapshot_json,
    };
  });
}
