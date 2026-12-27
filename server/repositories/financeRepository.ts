import type { PoolClient } from 'pg';
import type { PaymentMethod, WaiverType } from '../../shared/schemas/finance.ts';
import { query, withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import { writeAuditLog } from './userRepository.ts';

export interface FinanceMeta {
  actorUserId: string;
  ipAddress: string | null;
  userAgent: string | null;
}

function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

function dateStr(v: Date | string | null): string {
  if (!v) return '';
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

async function nextSequence(client: PoolClient, prefix: 'INV' | 'RCP'): Promise<string> {
  const year = new Date().getUTCFullYear();
  const key = `${prefix}:${year}`;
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

export function buildFinanceOwnershipClause(role: string, userIdParamIndex: number): string | null {
  if (role === 'student') {
    return `st.user_id = $${userIdParamIndex}`;
  }
  if (role === 'parent') {
    return `EXISTS (
      SELECT 1 FROM student_guardians sg
      INNER JOIN guardians g ON g.id = sg.guardian_id
      WHERE sg.student_id = st.id AND g.user_id = $${userIdParamIndex}
    )`;
  }
  return null;
}

export async function listFeeCategories() {
  const res = await query<{
    id: string;
    name: string;
    code: string;
    frequency: string;
    description: string | null;
    status: string;
  }>(
    `SELECT id, name, code, frequency, description, status
     FROM fee_categories WHERE status = 'active' ORDER BY LOWER(name) ASC`,
  );
  return res.rows;
}

export async function createFeeCategory(
  input: { name: string; code: string; frequency: string; description: string | null },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const ins = await client.query<{ id: string }>(
      `INSERT INTO fee_categories (name, code, frequency, description, created_by)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [input.name, input.code, input.frequency, input.description, meta.actorUserId],
    );
    const id = ins.rows[0]!.id;
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'fee_category_created',
      targetType: 'fee_category',
      targetId: id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { name: input.name, code: input.code },
    });
    return id;
  });
}

export async function listFeeStructures(academicYearId?: string) {
  const params: unknown[] = [];
  const whereExtra = academicYearId
    ? ((params.push(academicYearId)), ` AND fs.academic_year_id = $1`)
    : '';
  const res = await query<{
    id: string;
    academic_year_id: string;
    academic_year_name: string;
    class_id: string;
    class_name: string;
    category_id: string;
    category_name: string;
    frequency: string;
    amount: string;
    due_day: number;
    description: string | null;
  }>(
    `SELECT fs.id, fs.academic_year_id, y.name AS academic_year_name,
            fs.class_id, c.name AS class_name, fs.category_id, fc.name AS category_name,
            fc.frequency, fs.amount, fs.due_day, fs.description
     FROM fee_structures fs
     INNER JOIN academic_years y ON y.id = fs.academic_year_id
     INNER JOIN school_classes c ON c.id = fs.class_id
     INNER JOIN fee_categories fc ON fc.id = fs.category_id
     WHERE fs.status = 'active'${whereExtra}
     ORDER BY c.display_order ASC, LOWER(fc.name) ASC`,
    params,
  );
  return res.rows.map((r) => ({
    id: r.id,
    academicYearId: r.academic_year_id,
    academicYearName: r.academic_year_name,
    classId: r.class_id,
    className: r.class_name,
    categoryId: r.category_id,
    categoryName: r.category_name,
    frequency: r.frequency,
    amount: Number(r.amount),
    dueDay: r.due_day,
    description: r.description,
  }));
}

export async function createFeeStructure(
  input: {
    academicYearId: string;
    classId: string;
    categoryId: string;
    amount: number;
    dueDay: number;
    description: string | null;
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const ins = await client.query<{ id: string }>(
      `INSERT INTO fee_structures (academic_year_id, class_id, category_id, amount, due_day, description, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [
        input.academicYearId,
        input.classId,
        input.categoryId,
        roundMoney(input.amount),
        input.dueDay,
        input.description,
        meta.actorUserId,
      ],
    );
    const id = ins.rows[0]!.id;
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'fee_structure_created',
      targetType: 'fee_structure',
      targetId: id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { classId: input.classId, categoryId: input.categoryId, amount: roundMoney(input.amount) },
    });
    return id;
  });
}

export async function createInvoiceTx(
  client: PoolClient,
  input: {
    studentId: string;
    academicYearId: string;
    classId: string;
    billingPeriod: string;
    issueDate: string;
    dueDate: string;
    notes: string | null;
    items: Array<{ categoryId: string | null; description: string; amount: number }>;
  },
  meta: FinanceMeta,
) {
  const subtotal = roundMoney(input.items.reduce((acc, item) => acc + roundMoney(item.amount), 0));
  if (subtotal <= 0) {
    throw new AppError(400, 'INVALID_INVOICE_AMOUNT', 'Invoice subtotal must be greater than zero.');
  }
  const invoiceNumber = await nextSequence(client, 'INV');
  const ins = await client.query<{ id: string }>(
    `INSERT INTO student_fee_invoices (
       invoice_number, student_id, academic_year_id, class_id, billing_period,
       issue_date, due_date, subtotal_amount, discount_amount, net_amount,
       paid_amount, balance_amount, status, notes, created_by
     ) VALUES ($1, $2, $3, $4, $5, $6::date, $7::date, $8, 0, $8, 0, $8, 'unpaid', $9, $10)
     RETURNING id`,
    [
      invoiceNumber,
      input.studentId,
      input.academicYearId,
      input.classId,
      input.billingPeriod,
      input.issueDate,
      input.dueDate,
      subtotal,
      input.notes,
      meta.actorUserId,
    ],
  );
  const invoiceId = ins.rows[0]!.id;

  for (const item of input.items) {
    await client.query(
      `INSERT INTO student_fee_invoice_items (invoice_id, category_id, description, amount)
       VALUES ($1, $2, $3, $4)`,
      [invoiceId, item.categoryId, item.description, roundMoney(item.amount)],
    );
  }

  await client.query(
    `INSERT INTO finance_ledger_entries (
       entry_date, student_id, invoice_id, entry_type, debit_amount, credit_amount, description, recorded_by
     ) VALUES ($1::date, $2, $3, 'invoice_issued', $4, 0, $5, $6)`,
    [
      input.issueDate,
      input.studentId,
      invoiceId,
      subtotal,
      `Invoice ${invoiceNumber} issued (${input.billingPeriod})`,
      meta.actorUserId,
    ],
  );

  await writeAuditLog(client, {
    actorUserId: meta.actorUserId,
    eventType: 'fee_invoice_issued',
    targetType: 'fee_invoice',
    targetId: invoiceId,
    severity: 'info',
    ipAddress: meta.ipAddress,
    userAgent: meta.userAgent,
    metadata: { invoiceNumber, studentId: input.studentId, subtotal, billingPeriod: input.billingPeriod },
  });

  return { id: invoiceId, invoiceNumber };
}

export async function createSingleInvoice(
  input: {
    studentId: string;
    academicYearId: string;
    billingPeriod: string;
    issueDate: string;
    dueDate: string;
    notes: string | null;
    items: Array<{ categoryId?: string | null; description: string; amount: number }>;
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const enrollRes = await client.query<{ class_id: string }>(
      `SELECT sec.class_id
       FROM student_enrollments e
       INNER JOIN class_sections sec ON sec.id = e.section_id
       WHERE e.student_id = $1 AND e.is_current = TRUE
       LIMIT 1`,
      [input.studentId],
    );
    if (!enrollRes.rows[0]) {
      throw new AppError(400, 'STUDENT_NOT_PLACED', 'Student must have an active class placement before invoicing.');
    }
    return createInvoiceTx(
      client,
      {
        studentId: input.studentId,
        academicYearId: input.academicYearId,
        classId: enrollRes.rows[0].class_id,
        billingPeriod: input.billingPeriod,
        issueDate: input.issueDate,
        dueDate: input.dueDate,
        notes: input.notes,
        items: input.items.map((i) => ({
          categoryId: i.categoryId ?? null,
          description: i.description,
          amount: i.amount,
        })),
      },
      meta,
    );
  });
}

export async function generateBulkClassInvoices(
  input: {
    academicYearId: string;
    classId: string;
    billingPeriod: string;
    issueDate: string;
    dueDate: string;
    notes: string | null;
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const structures = await client.query<{
      category_id: string;
      category_name: string;
      amount: string;
    }>(
      `SELECT fs.category_id, fc.name AS category_name, fs.amount
       FROM fee_structures fs
       INNER JOIN fee_categories fc ON fc.id = fs.category_id
       WHERE fs.academic_year_id = $1 AND fs.class_id = $2 AND fs.status = 'active'`,
      [input.academicYearId, input.classId],
    );
    if (structures.rows.length === 0) {
      throw new AppError(400, 'NO_FEE_STRUCTURES', 'No active fee structures configured for this class and academic year.');
    }

    const students = await client.query<{ student_id: string }>(
      `SELECT DISTINCT e.student_id
       FROM student_enrollments e
       INNER JOIN class_sections sec ON sec.id = e.section_id
       INNER JOIN students st ON st.id = e.student_id AND st.status = 'active'
       WHERE sec.class_id = $1 AND sec.academic_year_id = $2 AND e.is_current = TRUE`,
      [input.classId, input.academicYearId],
    );

    const existing = await client.query<{ student_id: string }>(
      `SELECT student_id FROM student_fee_invoices
       WHERE academic_year_id = $1 AND LOWER(billing_period) = LOWER($2) AND status <> 'cancelled'`,
      [input.academicYearId, input.billingPeriod],
    );
    const existingSet = new Set(existing.rows.map((r) => r.student_id));

    const items = structures.rows.map((s) => ({
      categoryId: s.category_id,
      description: s.category_name,
      amount: Number(s.amount),
    }));

    let createdCount = 0;
    let skippedCount = 0;
    for (const s of students.rows) {
      if (existingSet.has(s.student_id)) {
        skippedCount += 1;
        continue;
      }
      await createInvoiceTx(
        client,
        {
          studentId: s.student_id,
          academicYearId: input.academicYearId,
          classId: input.classId,
          billingPeriod: input.billingPeriod,
          issueDate: input.issueDate,
          dueDate: input.dueDate,
          notes: input.notes,
          items,
        },
        meta,
      );
      createdCount += 1;
    }

    return { createdCount, skippedCount };
  });
}

export async function listInvoices(
  filters: {
    status?: string;
    search?: string;
    academicYearId?: string;
    studentId?: string;
    page: number;
    pageSize: number;
  },
  actor: { id: string; role: string },
) {
  const clauses: string[] = [];
  const params: unknown[] = [];

  const ownership = buildFinanceOwnershipClause(actor.role, params.length + 1);
  if (ownership) {
    params.push(actor.id);
    clauses.push(ownership);
  }
  if (filters.status) {
    params.push(filters.status);
    clauses.push(`inv.status = $${params.length}`);
  }
  if (filters.academicYearId) {
    params.push(filters.academicYearId);
    clauses.push(`inv.academic_year_id = $${params.length}`);
  }
  if (filters.studentId) {
    params.push(filters.studentId);
    clauses.push(`inv.student_id = $${params.length}`);
  }
  if (filters.search) {
    params.push(`%${filters.search}%`);
    clauses.push(
      `(inv.invoice_number ILIKE $${params.length} OR st.full_name ILIKE $${params.length} OR st.student_code ILIKE $${params.length})`,
    );
  }

  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const countRes = await query<{ total: number }>(
    `SELECT COUNT(*)::int AS total
     FROM student_fee_invoices inv
     INNER JOIN students st ON st.id = inv.student_id
     ${whereSql}`,
    params,
  );
  const total = countRes.rows[0]?.total ?? 0;

  const limitParam = params.length + 1;
  const offsetParam = params.length + 2;
  const rowsRes = await query<{
    id: string;
    invoice_number: string;
    student_id: string;
    student_name: string;
    student_code: string;
    class_name: string;
    academic_year_name: string;
    billing_period: string;
    issue_date: Date | string;
    due_date: Date | string;
    subtotal_amount: string;
    discount_amount: string;
    net_amount: string;
    paid_amount: string;
    balance_amount: string;
    status: string;
  }>(
    `SELECT inv.id, inv.invoice_number, inv.student_id, st.full_name AS student_name, st.student_code,
            c.name AS class_name, y.name AS academic_year_name, inv.billing_period,
            inv.issue_date, inv.due_date, inv.subtotal_amount, inv.discount_amount,
            inv.net_amount, inv.paid_amount, inv.balance_amount, inv.status
     FROM student_fee_invoices inv
     INNER JOIN students st ON st.id = inv.student_id
     INNER JOIN school_classes c ON c.id = inv.class_id
     INNER JOIN academic_years y ON y.id = inv.academic_year_id
     ${whereSql}
     ORDER BY inv.created_at DESC
     LIMIT $${limitParam} OFFSET $${offsetParam}`,
    [...params, filters.pageSize, (filters.page - 1) * filters.pageSize],
  );

  return {
    total,
    page: filters.page,
    pageSize: filters.pageSize,
    items: rowsRes.rows.map((r) => ({
      id: r.id,
      invoiceNumber: r.invoice_number,
      studentId: r.student_id,
      studentName: r.student_name,
      studentCode: r.student_code,
      className: r.class_name,
      academicYearName: r.academic_year_name,
      billingPeriod: r.billing_period,
      issueDate: dateStr(r.issue_date),
      dueDate: dateStr(r.due_date),
      subtotalAmount: Number(r.subtotal_amount),
      discountAmount: Number(r.discount_amount),
      netAmount: Number(r.net_amount),
      paidAmount: Number(r.paid_amount),
      balanceAmount: Number(r.balance_amount),
      status: r.status,
    })),
  };
}

export async function getInvoiceDetail(invoiceId: string, actor: { id: string; role: string }) {
  const params: unknown[] = [invoiceId];
  const ownership = buildFinanceOwnershipClause(actor.role, 2);
  let whereExtra = '';
  if (ownership) {
    params.push(actor.id);
    whereExtra = ` AND ${ownership}`;
  }
  const invRes = await query<{
    id: string;
    invoice_number: string;
    student_id: string;
    student_name: string;
    student_code: string;
    class_name: string;
    academic_year_name: string;
    billing_period: string;
    issue_date: Date | string;
    due_date: Date | string;
    subtotal_amount: string;
    discount_amount: string;
    net_amount: string;
    paid_amount: string;
    balance_amount: string;
    status: string;
    notes: string | null;
  }>(
    `SELECT inv.*, st.full_name AS student_name, st.student_code, c.name AS class_name, y.name AS academic_year_name
     FROM student_fee_invoices inv
     INNER JOIN students st ON st.id = inv.student_id
     INNER JOIN school_classes c ON c.id = inv.class_id
     INNER JOIN academic_years y ON y.id = inv.academic_year_id
     WHERE inv.id = $1${whereExtra}`,
    params,
  );
  const inv = invRes.rows[0];
  if (!inv) throw new AppError(404, 'INVOICE_NOT_FOUND', 'Invoice not found.');

  const [itemsRes, waiversRes, paymentsRes] = await Promise.all([
    query<{ id: string; description: string; amount: string }>(
      `SELECT id, description, amount FROM student_fee_invoice_items WHERE invoice_id = $1 ORDER BY id ASC`,
      [invoiceId],
    ),
    query<{ id: string; waiver_type: string; amount: string; reason: string; approved_by_name: string | null; created_at: Date }>(
      `SELECT w.id, w.waiver_type, w.amount, w.reason, u.full_name AS approved_by_name, w.created_at
       FROM fee_waivers w LEFT JOIN users u ON u.id = w.approved_by
       WHERE w.invoice_id = $1 ORDER BY w.created_at DESC`,
      [invoiceId],
    ),
    query<{
      id: string;
      receipt_number: string;
      amount: string;
      payment_method: string;
      reference_number: string | null;
      payment_date: Date | string;
      status: string;
      reversal_reason: string | null;
      received_by_name: string | null;
    }>(
      `SELECT p.id, p.receipt_number, p.amount, p.payment_method, p.reference_number,
              p.payment_date, p.status, p.reversal_reason, u.full_name AS received_by_name
       FROM fee_payments p LEFT JOIN users u ON u.id = p.received_by
       WHERE p.invoice_id = $1 ORDER BY p.created_at DESC`,
      [invoiceId],
    ),
  ]);

  return {
    id: inv.id,
    invoiceNumber: inv.invoice_number,
    studentId: inv.student_id,
    studentName: inv.student_name,
    studentCode: inv.student_code,
    className: inv.class_name,
    academicYearName: inv.academic_year_name,
    billingPeriod: inv.billing_period,
    issueDate: dateStr(inv.issue_date),
    dueDate: dateStr(inv.due_date),
    subtotalAmount: Number(inv.subtotal_amount),
    discountAmount: Number(inv.discount_amount),
    netAmount: Number(inv.net_amount),
    paidAmount: Number(inv.paid_amount),
    balanceAmount: Number(inv.balance_amount),
    status: inv.status,
    notes: inv.notes,
    items: itemsRes.rows.map((i) => ({ id: i.id, description: i.description, amount: Number(i.amount) })),
    waivers: waiversRes.rows.map((w) => ({
      id: w.id,
      waiverType: w.waiver_type,
      amount: Number(w.amount),
      reason: w.reason,
      approvedByName: w.approved_by_name,
      createdAt: w.created_at.toISOString(),
    })),
    payments: paymentsRes.rows.map((p) => ({
      id: p.id,
      receiptNumber: p.receipt_number,
      amount: Number(p.amount),
      paymentMethod: p.payment_method,
      referenceNumber: p.reference_number,
      paymentDate: dateStr(p.payment_date),
      status: p.status,
      reversalReason: p.reversal_reason,
      receivedByName: p.received_by_name,
    })),
  };
}

export async function applyFeeWaiver(
  invoiceId: string,
  input: { waiverType: WaiverType; amount: number; reason: string },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const invRes = await client.query<{
      student_id: string;
      invoice_number: string;
      subtotal_amount: string;
      discount_amount: string;
      paid_amount: string;
      balance_amount: string;
      status: string;
    }>(
      `SELECT student_id, invoice_number, subtotal_amount, discount_amount, paid_amount, balance_amount, status
       FROM student_fee_invoices WHERE id = $1 FOR UPDATE`,
      [invoiceId],
    );
    const inv = invRes.rows[0];
    if (!inv) throw new AppError(404, 'INVOICE_NOT_FOUND', 'Invoice not found.');
    if (inv.status === 'cancelled') {
      throw new AppError(409, 'INVOICE_CANCELLED', 'Cannot apply waiver to a cancelled invoice.');
    }
    const amt = roundMoney(input.amount);
    const balance = Number(inv.balance_amount);
    if (amt > balance) {
      throw new AppError(400, 'WAIVER_EXCEEDS_BALANCE', `Waiver cannot exceed remaining balance (${balance.toFixed(2)}).`);
    }

    const nextDiscount = roundMoney(Number(inv.discount_amount) + amt);
    const nextNet = roundMoney(Number(inv.subtotal_amount) - nextDiscount);
    const paid = Number(inv.paid_amount);
    const nextBalance = roundMoney(nextNet - paid);
    const nextStatus = nextBalance === 0 ? 'paid' : paid > 0 ? 'partial' : 'unpaid';

    const waiverIns = await client.query<{ id: string }>(
      `INSERT INTO fee_waivers (invoice_id, student_id, waiver_type, amount, reason, approved_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [invoiceId, inv.student_id, input.waiverType, amt, input.reason, meta.actorUserId],
    );

    await client.query(
      `UPDATE student_fee_invoices
       SET discount_amount = $2, net_amount = $3, balance_amount = $4, status = $5, updated_at = NOW()
       WHERE id = $1`,
      [invoiceId, nextDiscount, nextNet, nextBalance, nextStatus],
    );

    await client.query(
      `INSERT INTO finance_ledger_entries (
         student_id, invoice_id, waiver_id, entry_type, debit_amount, credit_amount, description, recorded_by
       ) VALUES ($1, $2, $3, 'waiver_applied', 0, $4, $5, $6)`,
      [
        inv.student_id,
        invoiceId,
        waiverIns.rows[0]!.id,
        amt,
        `Waiver (${input.waiverType}) on ${inv.invoice_number}: ${input.reason}`,
        meta.actorUserId,
      ],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'fee_waiver_applied',
      targetType: 'fee_invoice',
      targetId: invoiceId,
      severity: 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { waiverType: input.waiverType, amount: amt, reason: input.reason },
    });

    return { waiverId: waiverIns.rows[0]!.id, nextBalance, nextStatus };
  });
}

export async function recordFeePayment(
  input: {
    invoiceId: string;
    amount: number;
    paymentMethod: PaymentMethod;
    referenceNumber: string | null;
    paymentDate: string;
    notes: string | null;
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const invRes = await client.query<{
      student_id: string;
      invoice_number: string;
      net_amount: string;
      paid_amount: string;
      balance_amount: string;
      status: string;
    }>(
      `SELECT student_id, invoice_number, net_amount, paid_amount, balance_amount, status
       FROM student_fee_invoices WHERE id = $1 FOR UPDATE`,
      [input.invoiceId],
    );
    const inv = invRes.rows[0];
    if (!inv) throw new AppError(404, 'INVOICE_NOT_FOUND', 'Invoice not found.');
    if (inv.status === 'cancelled') {
      throw new AppError(409, 'INVOICE_CANCELLED', 'Cannot record payment against a cancelled invoice.');
    }
    const amt = roundMoney(input.amount);
    const balance = Number(inv.balance_amount);
    if (amt <= 0 || amt > balance) {
      throw new AppError(
        400,
        'PAYMENT_EXCEEDS_BALANCE',
        `Payment amount must be greater than 0 and not exceed remaining balance (${balance.toFixed(2)}).`,
      );
    }

    const receiptNumber = await nextSequence(client, 'RCP');
    const payIns = await client.query<{ id: string }>(
      `INSERT INTO fee_payments (
         receipt_number, invoice_id, student_id, amount, payment_method,
         reference_number, payment_date, notes, received_by
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8, $9) RETURNING id`,
      [
        receiptNumber,
        input.invoiceId,
        inv.student_id,
        amt,
        input.paymentMethod,
        input.referenceNumber,
        input.paymentDate,
        input.notes,
        meta.actorUserId,
      ],
    );

    const nextPaid = roundMoney(Number(inv.paid_amount) + amt);
    const nextBalance = roundMoney(Number(inv.net_amount) - nextPaid);
    const nextStatus = nextBalance === 0 ? 'paid' : 'partial';

    await client.query(
      `UPDATE student_fee_invoices
       SET paid_amount = $2, balance_amount = $3, status = $4, updated_at = NOW()
       WHERE id = $1`,
      [input.invoiceId, nextPaid, nextBalance, nextStatus],
    );

    await client.query(
      `INSERT INTO finance_ledger_entries (
         entry_date, student_id, invoice_id, payment_id, entry_type, debit_amount, credit_amount, description, recorded_by
       ) VALUES ($1::date, $2, $3, $4, 'payment_received', 0, $5, $6, $7)`,
      [
        input.paymentDate,
        inv.student_id,
        input.invoiceId,
        payIns.rows[0]!.id,
        amt,
        `Receipt ${receiptNumber} for ${inv.invoice_number} (${input.paymentMethod})`,
        meta.actorUserId,
      ],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'fee_payment_recorded',
      targetType: 'fee_payment',
      targetId: payIns.rows[0]!.id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { receiptNumber, invoiceNumber: inv.invoice_number, amount: amt, method: input.paymentMethod },
    });

    return { paymentId: payIns.rows[0]!.id, receiptNumber, nextBalance, nextStatus };
  });
}

export async function reverseFeePayment(paymentId: string, reason: string, meta: FinanceMeta) {
  return withTransaction(async (client) => {
    const payRes = await client.query<{
      id: string;
      invoice_id: string;
      student_id: string;
      receipt_number: string;
      amount: string;
      status: string;
    }>(
      `SELECT id, invoice_id, student_id, receipt_number, amount, status
       FROM fee_payments WHERE id = $1 FOR UPDATE`,
      [paymentId],
    );
    const pay = payRes.rows[0];
    if (!pay) throw new AppError(404, 'PAYMENT_NOT_FOUND', 'Payment record not found.');
    if (pay.status === 'reversed') {
      throw new AppError(409, 'ALREADY_REVERSED', 'This payment has already been reversed.');
    }

    const invRes = await client.query<{ net_amount: string; paid_amount: string; invoice_number: string }>(
      `SELECT net_amount, paid_amount, invoice_number FROM student_fee_invoices WHERE id = $1 FOR UPDATE`,
      [pay.invoice_id],
    );
    const inv = invRes.rows[0]!;
    const amt = Number(pay.amount);
    const nextPaid = roundMoney(Math.max(0, Number(inv.paid_amount) - amt));
    const nextBalance = roundMoney(Number(inv.net_amount) - nextPaid);
    const nextStatus = nextPaid === 0 ? 'unpaid' : 'partial';

    await client.query(
      `UPDATE fee_payments
       SET status = 'reversed', reversal_reason = $2, reversed_by = $3, reversed_at = NOW()
       WHERE id = $1`,
      [paymentId, reason, meta.actorUserId],
    );

    await client.query(
      `UPDATE student_fee_invoices
       SET paid_amount = $2, balance_amount = $3, status = $4, updated_at = NOW()
       WHERE id = $1`,
      [pay.invoice_id, nextPaid, nextBalance, nextStatus],
    );

    await client.query(
      `INSERT INTO finance_ledger_entries (
         student_id, invoice_id, payment_id, entry_type, debit_amount, credit_amount, description, recorded_by
       ) VALUES ($1, $2, $3, 'payment_reversed', $4, 0, $5, $6)`,
      [
        pay.student_id,
        pay.invoice_id,
        paymentId,
        amt,
        `Reversal of receipt ${pay.receipt_number} (${inv.invoice_number}): ${reason}`,
        meta.actorUserId,
      ],
    );

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'fee_payment_reversed',
      targetType: 'fee_payment',
      targetId: paymentId,
      severity: 'critical',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { receiptNumber: pay.receipt_number, amount: amt, reason },
    });
  });
}

export async function cancelInvoice(invoiceId: string, reason: string, meta: FinanceMeta) {
  return withTransaction(async (client) => {
    const invRes = await client.query<{
      student_id: string;
      invoice_number: string;
      paid_amount: string;
      balance_amount: string;
      status: string;
    }>(
      `SELECT student_id, invoice_number, paid_amount, balance_amount, status
       FROM student_fee_invoices WHERE id = $1 FOR UPDATE`,
      [invoiceId],
    );
    const inv = invRes.rows[0];
    if (!inv) throw new AppError(404, 'INVOICE_NOT_FOUND', 'Invoice not found.');
    if (inv.status === 'cancelled') {
      throw new AppError(409, 'ALREADY_CANCELLED', 'Invoice is already cancelled.');
    }
    if (Number(inv.paid_amount) > 0) {
      throw new AppError(409, 'INVOICE_HAS_PAYMENTS', 'Reverse all payments before cancelling this invoice.');
    }

    await client.query(
      `UPDATE student_fee_invoices SET status = 'cancelled', notes = COALESCE($2, notes), updated_at = NOW() WHERE id = $1`,
      [invoiceId, reason],
    );
    await client.query(
      `INSERT INTO finance_ledger_entries (
         student_id, invoice_id, entry_type, debit_amount, credit_amount, description, recorded_by
       ) VALUES ($1, $2, 'invoice_cancelled', 0, $3, $4, $5)`,
      [
        inv.student_id,
        invoiceId,
        Number(inv.balance_amount),
        `Invoice ${inv.invoice_number} cancelled: ${reason}`,
        meta.actorUserId,
      ],
    );
    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'fee_invoice_cancelled',
      targetType: 'fee_invoice',
      targetId: invoiceId,
      severity: 'warning',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { invoiceNumber: inv.invoice_number, reason },
    });
  });
}

export async function getFinanceSummaryReport() {
  const [totalsRes, methodsRes, ledgerRes] = await Promise.all([
    query<{
      total_invoices: number;
      total_billed: string;
      total_waivers: string;
      total_net: string;
      total_collected: string;
      total_outstanding: string;
      overdue_count: number;
    }>(
      `SELECT
         COUNT(*)::int AS total_invoices,
         COALESCE(SUM(subtotal_amount), 0)::text AS total_billed,
         COALESCE(SUM(discount_amount), 0)::text AS total_waivers,
         COALESCE(SUM(net_amount), 0)::text AS total_net,
         COALESCE(SUM(paid_amount), 0)::text AS total_collected,
         COALESCE(SUM(balance_amount), 0)::text AS total_outstanding,
         COUNT(*) FILTER (WHERE balance_amount > 0 AND due_date < CURRENT_DATE)::int AS overdue_count
       FROM student_fee_invoices
       WHERE status <> 'cancelled'`,
    ),
    query<{ payment_method: string; total_amount: string; payment_count: number }>(
      `SELECT payment_method, SUM(amount)::text AS total_amount, COUNT(*)::int AS payment_count
       FROM fee_payments
       WHERE status = 'completed'
       GROUP BY payment_method
       ORDER BY SUM(amount) DESC`,
    ),
    query<{
      id: string;
      entry_date: Date | string;
      student_name: string;
      entry_type: string;
      debit_amount: string;
      credit_amount: string;
      description: string;
      recorded_by_name: string | null;
      created_at: Date;
    }>(
      `SELECT l.id, l.entry_date, st.full_name AS student_name, l.entry_type,
              l.debit_amount, l.credit_amount, l.description, u.full_name AS recorded_by_name, l.created_at
       FROM finance_ledger_entries l
       INNER JOIN students st ON st.id = l.student_id
       LEFT JOIN users u ON u.id = l.recorded_by
       ORDER BY l.created_at DESC
       LIMIT 100`,
    ),
  ]);

  const t = totalsRes.rows[0]!;
  return {
    summary: {
      totalInvoices: t.total_invoices,
      totalBilled: Number(t.total_billed),
      totalWaivers: Number(t.total_waivers),
      totalNet: Number(t.total_net),
      totalCollected: Number(t.total_collected),
      totalOutstanding: Number(t.total_outstanding),
      overdueCount: t.overdue_count,
    },
    byMethod: methodsRes.rows.map((m) => ({
      paymentMethod: m.payment_method,
      totalAmount: Number(m.total_amount),
      paymentCount: m.payment_count,
    })),
    recentLedger: ledgerRes.rows.map((l) => ({
      id: l.id,
      entryDate: dateStr(l.entry_date),
      studentName: l.student_name,
      entryType: l.entry_type,
      debitAmount: Number(l.debit_amount),
      creditAmount: Number(l.credit_amount),
      description: l.description,
      recordedByName: l.recorded_by_name,
      createdAt: l.created_at.toISOString(),
    })),
  };
}
