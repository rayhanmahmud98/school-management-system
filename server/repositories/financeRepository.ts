import type { PoolClient } from 'pg';
import type { PaymentMethod, WaiverType } from '../../shared/schemas/finance.ts';
import { query, withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import {
  addMoney,
  fromMinorUnits,
  minorUnitsToNumber,
  subtractMoney,
  sumMoney,
  toMinorUnits,
} from '../lib/money.ts';
import { createApprovalRequestTx, type ActorAuthContext } from './accountingRepository.ts';
import {
  collectPayment,
  recognizeInvoiceInGlTx,
  reverseInvoiceRecognitionOnCancelTx,
} from '../services/financePaymentService.ts';
import { writeAuditLog } from './userRepository.ts';

export interface FinanceMeta {
  actorUserId: string;
  ipAddress: string | null;
  userAgent: string | null;
}

function roundMoney(n: number | string): number {
  return minorUnitsToNumber(toMinorUnits(n));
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

async function assertValidRevenueLedgerAccount(
  client: PoolClient,
  ledgerAccountId: string | null | undefined,
): Promise<void> {
  if (!ledgerAccountId) return;
  const res = await client.query<{ id: string; account_type: string; is_active: boolean }>(
    `SELECT id, account_type, is_active FROM ledger_accounts WHERE id = $1`,
    [ledgerAccountId],
  );
  const acc = res.rows[0];
  if (!acc) {
    throw new AppError(400, 'LEDGER_ACCOUNT_NOT_FOUND', 'Selected ledger account does not exist.');
  }
  if (!acc.is_active) {
    throw new AppError(409, 'LEDGER_ACCOUNT_INACTIVE', 'Selected ledger account is inactive.');
  }
  if (acc.account_type !== 'revenue') {
    throw new AppError(400, 'INVALID_REVENUE_ACCOUNT', 'Fee categories may only map to revenue ledger accounts.');
  }
}

export async function listFeeCategories(includeArchived = false) {
  const whereSql = includeArchived ? '' : `WHERE fc.status = 'active'`;
  const res = await query<{
    id: string;
    name: string;
    code: string;
    frequency: string;
    description: string | null;
    status: string;
    ledger_account_id: string | null;
    ledger_account_code: string | null;
    ledger_account_name: string | null;
  }>(
    `SELECT fc.id, fc.name, fc.code, fc.frequency, fc.description, fc.status,
            fc.ledger_account_id,
            la.code AS ledger_account_code,
            la.name AS ledger_account_name
     FROM fee_categories fc
     LEFT JOIN ledger_accounts la ON la.id = fc.ledger_account_id
     ${whereSql}
     ORDER BY (fc.status = 'archived') ASC, LOWER(fc.name) ASC`,
  );
  return res.rows.map((r) => ({
    id: r.id,
    name: r.name,
    code: r.code,
    frequency: r.frequency,
    description: r.description,
    status: r.status,
    ledgerAccountId: r.ledger_account_id,
    ledgerAccountCode: r.ledger_account_code,
    ledgerAccountName: r.ledger_account_name,
  }));
}

export async function createFeeCategory(
  input: {
    name: string;
    code: string;
    frequency: string;
    description: string | null;
    ledgerAccountId?: string | null;
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const ledgerAccountId = input.ledgerAccountId ?? null;
    await assertValidRevenueLedgerAccount(client, ledgerAccountId);
    const ins = await client.query<{ id: string }>(
      `INSERT INTO fee_categories (name, code, frequency, description, ledger_account_id, created_by)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
      [input.name, input.code, input.frequency, input.description, ledgerAccountId, meta.actorUserId],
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
      metadata: { name: input.name, code: input.code, ledgerAccountId },
    });
    return id;
  });
}

export async function updateFeeCategory(
  id: string,
  input: {
    name?: string;
    frequency?: string;
    description?: string | null;
    ledgerAccountId?: string | null;
    status?: 'active' | 'archived';
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const existingRes = await client.query<{ id: string; code: string; status: string }>(
      `SELECT id, code, status FROM fee_categories WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new AppError(404, 'FEE_CATEGORY_NOT_FOUND', 'Fee category not found.');
    }

    if (input.ledgerAccountId !== undefined) {
      await assertValidRevenueLedgerAccount(client, input.ledgerAccountId);
    }

    const sets: string[] = [];
    const params: unknown[] = [id];
    const add = (col: string, val: unknown) => {
      params.push(val);
      sets.push(`${col} = $${params.length}`);
    };

    if (input.name !== undefined) add('name', input.name);
    if (input.frequency !== undefined) add('frequency', input.frequency);
    if (input.description !== undefined) add('description', input.description);
    if (input.ledgerAccountId !== undefined) add('ledger_account_id', input.ledgerAccountId);
    if (input.status !== undefined) add('status', input.status);
    sets.push('updated_at = NOW()');

    await client.query(`UPDATE fee_categories SET ${sets.join(', ')} WHERE id = $1`, params);

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: input.status === 'archived' ? 'fee_category_archived' : 'fee_category_updated',
      targetType: 'fee_category',
      targetId: id,
      severity: input.status === 'archived' ? 'warning' : 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { code: existing.code, changes: input },
    });
  });
}

export async function listFeeStructures(academicYearId?: string, includeArchived = false) {
  const params: unknown[] = [];
  const clauses: string[] = [];
  if (!includeArchived) {
    clauses.push(`fs.status = 'active'`);
  }
  if (academicYearId) {
    params.push(academicYearId);
    clauses.push(`fs.academic_year_id = $${params.length}`);
  }
  const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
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
    status: string;
  }>(
    `SELECT fs.id, fs.academic_year_id, y.name AS academic_year_name,
            fs.class_id, c.name AS class_name, fs.category_id, fc.name AS category_name,
            fc.frequency, fs.amount, fs.due_day, fs.description, fs.status
     FROM fee_structures fs
     INNER JOIN academic_years y ON y.id = fs.academic_year_id
     INNER JOIN school_classes c ON c.id = fs.class_id
     INNER JOIN fee_categories fc ON fc.id = fs.category_id
     ${whereSql}
     ORDER BY (fs.status = 'archived') ASC, c.display_order ASC, LOWER(fc.name) ASC`,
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
    status: r.status,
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

export async function updateFeeStructure(
  id: string,
  input: {
    amount?: number;
    dueDay?: number;
    description?: string | null;
    status?: 'active' | 'archived';
  },
  meta: FinanceMeta,
) {
  return withTransaction(async (client) => {
    const existingRes = await client.query<{ id: string; status: string }>(
      `SELECT id, status FROM fee_structures WHERE id = $1 FOR UPDATE`,
      [id],
    );
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new AppError(404, 'FEE_STRUCTURE_NOT_FOUND', 'Fee structure not found.');
    }

    const sets: string[] = [];
    const params: unknown[] = [id];
    const add = (col: string, val: unknown) => {
      params.push(val);
      sets.push(`${col} = $${params.length}`);
    };

    if (input.amount !== undefined) add('amount', roundMoney(input.amount));
    if (input.dueDay !== undefined) add('due_day', input.dueDay);
    if (input.description !== undefined) add('description', input.description);
    if (input.status !== undefined) add('status', input.status);
    sets.push('updated_at = NOW()');

    await client.query(`UPDATE fee_structures SET ${sets.join(', ')} WHERE id = $1`, params);

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: input.status === 'archived' ? 'fee_structure_archived' : 'fee_structure_updated',
      targetType: 'fee_structure',
      targetId: id,
      severity: input.status === 'archived' ? 'warning' : 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: { changes: input },
    });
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
    actor?: ActorAuthContext;
  },
  meta: FinanceMeta,
) {
  const subtotalStr = sumMoney(input.items.map((item) => item.amount));
  const subtotalMinor = toMinorUnits(subtotalStr);
  if (subtotalMinor <= 0n) {
    throw new AppError(400, 'INVALID_INVOICE_AMOUNT', 'Invoice subtotal must be greater than zero.');
  }
  const subtotal = minorUnitsToNumber(subtotalMinor);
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

  const formattedItems: Array<{ categoryId: string | null; description: string; amount: string }> = [];
  for (const item of input.items) {
    const itemAmt = fromMinorUnits(toMinorUnits(item.amount));
    await client.query(
      `INSERT INTO student_fee_invoice_items (invoice_id, category_id, description, amount)
       VALUES ($1, $2, $3, $4::numeric)`,
      [invoiceId, item.categoryId, item.description, itemAmt],
    );
    formattedItems.push({ categoryId: item.categoryId, description: item.description, amount: itemAmt });
  }

  // Stage 6C Part 3: Recognize newly created invoice into the double-entry GL atomically.
  // Historical legacy_unposted invoices are never retroactively journalized.
  const recognition = await recognizeInvoiceInGlTx(
    client,
    {
      invoiceId,
      invoiceNumber,
      studentId: input.studentId,
      issueDate: input.issueDate,
      items: formattedItems,
      actor: input.actor,
    },
    meta,
  );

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
    metadata: {
      invoiceNumber,
      studentId: input.studentId,
      subtotal,
      billingPeriod: input.billingPeriod,
      accountingStatus: 'gl_posted',
      recognitionJournalEntryId: recognition.journalEntryId,
      recognitionEntryNumber: recognition.entryNumber,
    },
  });

  return {
    id: invoiceId,
    invoiceNumber,
    accountingStatus: 'gl_posted' as const,
    recognitionJournalEntryId: recognition.journalEntryId,
    recognitionEntryNumber: recognition.entryNumber,
  };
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
  actor?: ActorAuthContext,
) {
  return withTransaction(async (client) => {
    const enrollRes = await client.query<{ class_id: string; academic_year_id: string }>(
      `SELECT sec.class_id, sec.academic_year_id
       FROM student_enrollments e
       INNER JOIN class_sections sec ON sec.id = e.section_id
       WHERE e.student_id = $1 AND e.is_current = TRUE
       LIMIT 1`,
      [input.studentId],
    );
    const activePlacement = enrollRes.rows[0];
    if (!activePlacement) {
      throw new AppError(400, 'STUDENT_NOT_PLACED', 'Student must have an active class placement before invoicing.');
    }
    if (activePlacement.academic_year_id !== input.academicYearId) {
      throw new AppError(
        400,
        'ACADEMIC_YEAR_MISMATCH',
        'Invoice academic year must match the student\'s current active enrollment academic year.',
      );
    }
    return createInvoiceTx(
      client,
      {
        studentId: input.studentId,
        academicYearId: activePlacement.academic_year_id,
        classId: activePlacement.class_id,
        billingPeriod: input.billingPeriod,
        issueDate: input.issueDate,
        dueDate: input.dueDate,
        notes: input.notes,
        items: input.items.map((i) => ({
          categoryId: i.categoryId ?? null,
          description: i.description,
          amount: i.amount,
        })),
        actor,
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
  actor?: ActorAuthContext,
) {
  return withTransaction(async (client) => {
    // Serialize concurrent bulk invoicing runs for the same academic year and billing period.
    await client.query(
      `SELECT pg_advisory_xact_lock(hashtext('bulk_inv:' || $1::text || ':' || LOWER($2::text)))`,
      [input.academicYearId, input.billingPeriod],
    );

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
      amount: roundMoney(s.amount),
    }));

    let createdCount = 0;
    let skippedCount = 0;
    for (const s of students.rows) {
      if (existingSet.has(s.student_id)) {
        skippedCount += 1;
        continue;
      }
      await client.query('SAVEPOINT bulk_inv_sp');
      try {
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
            actor,
          },
          meta,
        );
        await client.query('RELEASE SAVEPOINT bulk_inv_sp');
        createdCount += 1;
      } catch (err) {
        await client.query('ROLLBACK TO SAVEPOINT bulk_inv_sp');
        await client.query('RELEASE SAVEPOINT bulk_inv_sp');
        if (err && typeof err === 'object' && (err as { code?: string }).code === '23505') {
          skippedCount += 1;
          continue;
        }
        throw err;
      }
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
    accounting_status: string;
    recognition_journal_entry_id: string | null;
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

  const isExternalViewer = actor.role === 'student' || actor.role === 'parent';

  const [itemsRes, waiversRes, paymentsRes, allocPaymentsRes] = await Promise.all([
    query<{
      id: string;
      category_id: string | null;
      category_name: string | null;
      description: string;
      amount: string;
      active_allocated_amount: string;
    }>(
      `SELECT ii.id, ii.category_id, fc.name AS category_name, ii.description, ii.amount::text,
              COALESCE(SUM(pai.allocated_amount) FILTER (WHERE pai.status = 'active'), 0)::NUMERIC(14,2)::text AS active_allocated_amount
       FROM student_fee_invoice_items ii
       LEFT JOIN fee_categories fc ON fc.id = ii.category_id
       LEFT JOIN payment_allocation_items pai ON pai.invoice_item_id = ii.id
       WHERE ii.invoice_id = $1
       GROUP BY ii.id, ii.category_id, fc.name, ii.description, ii.amount
       ORDER BY ii.id ASC`,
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
      accounting_status: string;
    }>(
      `SELECT p.id, p.receipt_number, p.amount, p.payment_method, p.reference_number,
              p.payment_date, p.status, p.reversal_reason, u.full_name AS received_by_name,
              p.accounting_status
       FROM fee_payments p LEFT JOIN users u ON u.id = p.received_by
       WHERE p.invoice_id = $1 ORDER BY p.created_at DESC`,
      [invoiceId],
    ),
    query<{
      allocation_id: string;
      payment_id: string | null;
      receipt_number: string | null;
      allocated_amount: string;
      allocation_date: Date | string;
      status: string;
      payment_method: string | null;
    }>(
      `SELECT pa.id AS allocation_id, pa.payment_id, p.receipt_number,
              SUM(pai.allocated_amount)::NUMERIC(14,2)::text AS allocated_amount,
              pa.allocation_date, pa.status, p.payment_method
       FROM payment_allocation_items pai
       INNER JOIN payment_allocations pa ON pa.id = pai.allocation_id
       LEFT JOIN fee_payments p ON p.id = pa.payment_id
       WHERE pai.invoice_id = $1
         AND (p.invoice_id IS NULL OR p.invoice_id <> $1)
       GROUP BY pa.id, pa.payment_id, p.receipt_number, pa.allocation_date, pa.status, p.payment_method
       ORDER BY pa.allocation_date DESC, pa.id DESC`,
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
    accountingStatus: inv.accounting_status,
    recognitionJournalEntryId: isExternalViewer ? null : inv.recognition_journal_entry_id,
    items: itemsRes.rows.map((i) => ({
      id: i.id,
      categoryId: i.category_id,
      categoryName: i.category_name,
      description: i.description,
      amount: Number(i.amount),
      activeAllocatedAmount: i.active_allocated_amount,
      remainingItemAmount: fromMinorUnits(
        toMinorUnits(i.amount) - toMinorUnits(i.active_allocated_amount),
      ),
    })),
    waivers: waiversRes.rows.map((w) => ({
      id: w.id,
      waiverType: w.waiver_type,
      amount: Number(w.amount),
      reason: w.reason,
      approvedByName: w.approved_by_name,
      createdAt: w.created_at.toISOString(),
    })),
    payments: [
      ...paymentsRes.rows.map((p) => ({
        id: p.id,
        receiptNumber: p.receipt_number,
        amount: Number(p.amount),
        paymentMethod: p.payment_method,
        referenceNumber: p.reference_number,
        paymentDate: dateStr(p.payment_date),
        status: p.status,
        accountingStatus: p.accounting_status,
        reversalReason: p.reversal_reason,
        receivedByName: isExternalViewer ? null : p.received_by_name,
      })),
      ...allocPaymentsRes.rows.map((ap) => ({
        id: ap.payment_id ?? ap.allocation_id,
        receiptNumber: ap.receipt_number ?? `ALLOC-${ap.allocation_id.slice(0, 8)}`,
        amount: Number(ap.allocated_amount),
        paymentMethod: ap.payment_method ?? 'wallet',
        referenceNumber: null,
        paymentDate: dateStr(ap.allocation_date),
        status: ap.status === 'active' ? 'completed' : 'reversed',
        accountingStatus: 'gl_posted',
        reversalReason: null,
        receivedByName: null,
      })),
    ],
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
      accounting_status: string;
    }>(
      `SELECT student_id, invoice_number, subtotal_amount, discount_amount, paid_amount, balance_amount, status, accounting_status
       FROM student_fee_invoices WHERE id = $1 FOR UPDATE`,
      [invoiceId],
    );
    const inv = invRes.rows[0];
    if (!inv) throw new AppError(404, 'INVOICE_NOT_FOUND', 'Invoice not found.');
    if (inv.status === 'cancelled') {
      throw new AppError(409, 'INVOICE_CANCELLED', 'Cannot apply waiver to a cancelled invoice.');
    }
    const amtMinor = toMinorUnits(input.amount);
    const balanceMinor = toMinorUnits(inv.balance_amount);
    if (amtMinor <= 0n || amtMinor > balanceMinor) {
      throw new AppError(
        400,
        'WAIVER_EXCEEDS_BALANCE',
        `Waiver cannot exceed remaining balance (${minorUnitsToNumber(balanceMinor).toFixed(2)}).`,
      );
    }

    const formattedAmt = fromMinorUnits(amtMinor);

    // GL-recognized invoices MUST go through maker/checker approval so DR 5900 / CR 1100
    // is posted atomically only after a second distinct authorized user approves.
    if (inv.accounting_status === 'gl_posted') {
      const waiverDate = new Date().toISOString().slice(0, 10);
      const approval = await createApprovalRequestTx(
        client,
        {
          requestType: 'waiver',
          targetType: 'fee_invoice',
          targetId: invoiceId,
          amount: formattedAmt,
          reason: input.reason,
          payload: {
            invoiceId,
            invoiceNumber: inv.invoice_number,
            studentId: inv.student_id,
            waiverType: input.waiverType,
            amount: formattedAmt,
            waiverDate,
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
        invoiceId,
        amount: formattedAmt,
      };
    }

    const nextDiscountStr = addMoney(inv.discount_amount, input.amount);
    const nextNetStr = subtractMoney(inv.subtotal_amount, nextDiscountStr);
    const paidMinor = toMinorUnits(inv.paid_amount);
    const nextBalanceStr = subtractMoney(nextNetStr, inv.paid_amount);
    const nextBalanceMinor = toMinorUnits(nextBalanceStr);
    const amt = minorUnitsToNumber(amtMinor);
    const nextDiscount = Number(nextDiscountStr);
    const nextNet = Number(nextNetStr);
    const nextBalance = Number(nextBalanceStr);
    const nextStatus = nextBalanceMinor === 0n ? 'paid' : paidMinor > 0n ? 'partial' : 'unpaid';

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

    if (nextBalanceMinor === 0n) {
      await client.query(
        `UPDATE library_fines
         SET status = 'settled', updated_at = NOW()
         WHERE finance_invoice_id = $1 AND status = 'invoiced'`,
        [invoiceId],
      );
    }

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

    return {
      approvalRequired: false as const,
      waiverId: waiverIns.rows[0]!.id,
      nextBalance,
      nextStatus,
    };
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
    financialAccountId?: string | null;
    payerName?: string | null;
    payerRelation?: string | null;
    idempotencyKey?: string | null;
  },
  meta: FinanceMeta,
  actor?: ActorAuthContext,
) {
  // Inspect invoice accounting status before selecting GL-backed vs legacy sub-ledger treatment.
  const preCheck = await query<{
    student_id: string;
    invoice_number: string;
    accounting_status: string;
    status: string;
  }>(
    `SELECT student_id, invoice_number, accounting_status, status
     FROM student_fee_invoices WHERE id = $1`,
    [input.invoiceId],
  );
  const preInv = preCheck.rows[0];
  if (!preInv) {
    throw new AppError(404, 'INVOICE_NOT_FOUND', 'Invoice not found.');
  }
  if (preInv.status === 'cancelled') {
    throw new AppError(409, 'INVOICE_CANCELLED', 'Cannot record payment against a cancelled invoice.');
  }

  // GL-recognized invoices MUST collect through an active financial account and post DR Cash / CR 2100 -> DR 2100 / CR 1100.
  if (preInv.accounting_status === 'gl_posted') {
    if (!input.financialAccountId) {
      throw new AppError(
        400,
        'FINANCIAL_ACCOUNT_REQUIRED',
        `Invoice ${preInv.invoice_number} is GL-recognized. Select an active cash, bank, or MFS financial account to record payment.`,
      );
    }
    const result = await collectPayment(
      {
        studentId: preInv.student_id,
        financialAccountId: input.financialAccountId,
        amount: input.amount,
        paymentMethod: input.paymentMethod,
        referenceNumber: input.referenceNumber,
        paymentDate: input.paymentDate,
        payerName: input.payerName ?? null,
        payerRelation: input.payerRelation ?? null,
        notes: input.notes,
        idempotencyKey: input.idempotencyKey ?? null,
        allocations: [{ invoiceId: input.invoiceId, amount: input.amount }],
        creditExcessToWallet: false,
        singleInvoiceId: input.invoiceId,
        paymentSource: 'direct_multi',
      },
      actor ?? { userId: meta.actorUserId, role: 'accountant', permissions: ['finance.payments.record'] },
      meta,
    );
    const invUpdate = result.allocation?.invoiceUpdates[0];
    return {
      paymentId: result.paymentId,
      receiptNumber: result.receiptNumber,
      receipts: result.receipts,
      accountingStatus: result.accountingStatus,
      journalEntryId: result.journalEntryId,
      nextBalance: invUpdate ? Number(invUpdate.nextBalanceAmount) : 0,
      nextStatus: invUpdate?.nextStatus ?? 'paid',
    };
  }

  // Legacy unposted invoices preserve existing out-of-GL sub-ledger behavior (never credit unrecognized 1100 AR!).
  return withTransaction(async (client) => {
    const invRes = await client.query<{
      student_id: string;
      invoice_number: string;
      net_amount: string;
      paid_amount: string;
      balance_amount: string;
      status: string;
      accounting_status: string;
    }>(
      `SELECT student_id, invoice_number, net_amount, paid_amount, balance_amount, status, accounting_status
       FROM student_fee_invoices WHERE id = $1 FOR UPDATE`,
      [input.invoiceId],
    );
    const inv = invRes.rows[0];
    if (!inv) throw new AppError(404, 'INVOICE_NOT_FOUND', 'Invoice not found.');
    if (inv.status === 'cancelled') {
      throw new AppError(409, 'INVOICE_CANCELLED', 'Cannot record payment against a cancelled invoice.');
    }
    if (inv.accounting_status === 'gl_posted') {
      throw new AppError(
        409,
        'FINANCIAL_ACCOUNT_REQUIRED',
        'Invoice accounting status changed concurrently. Retry with an active financial account.',
      );
    }
    const amtMinor = toMinorUnits(input.amount);
    const balanceMinor = toMinorUnits(inv.balance_amount);
    if (amtMinor <= 0n || amtMinor > balanceMinor) {
      throw new AppError(
        400,
        'PAYMENT_EXCEEDS_BALANCE',
        `Payment amount must be greater than 0 and not exceed remaining balance (${minorUnitsToNumber(balanceMinor).toFixed(2)}).`,
      );
    }
    const amt = minorUnitsToNumber(amtMinor);

    const receiptNumber = await nextSequence(client, 'RCP');
    const payIns = await client.query<{ id: string }>(
      `INSERT INTO fee_payments (
         receipt_number, invoice_id, student_id, amount, payment_method,
         reference_number, payment_date, notes, received_by,
         payment_source, payer_name, payer_relation, idempotency_key, accounting_status
       ) VALUES ($1, $2, $3, $4, $5, $6, $7::date, $8, $9, 'legacy_single', $10, $11, $12, 'legacy_unposted')
       RETURNING id`,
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
        input.payerName ?? null,
        input.payerRelation ?? null,
        input.idempotencyKey ?? null,
      ],
    );

    const nextPaidStr = addMoney(inv.paid_amount, input.amount);
    const nextBalanceStr = subtractMoney(inv.net_amount, nextPaidStr);
    const nextBalanceMinor = toMinorUnits(nextBalanceStr);
    const nextPaid = Number(nextPaidStr);
    const nextBalance = Number(nextBalanceStr);
    const nextStatus = nextBalanceMinor === 0n ? 'paid' : 'partial';

    await client.query(
      `UPDATE student_fee_invoices
       SET paid_amount = $2, balance_amount = $3, status = $4, updated_at = NOW()
       WHERE id = $1`,
      [input.invoiceId, nextPaid, nextBalance, nextStatus],
    );

    if (nextBalanceMinor === 0n) {
      await client.query(
        `UPDATE library_fines
         SET status = 'settled', updated_at = NOW()
         WHERE finance_invoice_id = $1 AND status = 'invoiced'`,
        [input.invoiceId],
      );
    }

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
        `Receipt ${receiptNumber} for ${inv.invoice_number} (${input.paymentMethod}) [legacy out-of-GL]`,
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
      metadata: {
        receiptNumber,
        invoiceNumber: inv.invoice_number,
        amount: amt,
        method: input.paymentMethod,
        accountingStatus: 'legacy_unposted',
      },
    });

    return {
      paymentId: payIns.rows[0]!.id,
      receiptNumber,
      accountingStatus: 'legacy_unposted' as const,
      journalEntryId: null,
      nextBalance,
      nextStatus,
    };
  });
}

/**
 * Direct one-step payment reversal is permanently disabled under Stage 6A/6C maker/checker policy.
 * All payment reversals must be submitted via requestPaymentReversal() and approved by a second distinct user.
 */
export async function reverseFeePayment(_paymentId: string, _reason: string, _meta: FinanceMeta): Promise<never> {
  throw new AppError(
    409,
    'APPROVAL_REQUIRED',
    'Direct payment reversals are disabled. Submit a payment reversal request for second-user maker/checker approval.',
  );
}

export async function cancelInvoice(
  invoiceId: string,
  reason: string,
  meta: FinanceMeta,
  actor?: ActorAuthContext,
) {
  return withTransaction(async (client) => {
    const invRes = await client.query<{
      student_id: string;
      invoice_number: string;
      paid_amount: string;
      balance_amount: string;
      status: string;
      accounting_status: string;
      recognition_journal_entry_id: string | null;
    }>(
      `SELECT student_id, invoice_number, paid_amount, balance_amount, status,
              accounting_status, recognition_journal_entry_id
       FROM student_fee_invoices WHERE id = $1 FOR UPDATE`,
      [invoiceId],
    );
    const inv = invRes.rows[0];
    if (!inv) throw new AppError(404, 'INVOICE_NOT_FOUND', 'Invoice not found.');
    if (inv.status === 'cancelled') {
      throw new AppError(409, 'ALREADY_CANCELLED', 'Invoice is already cancelled.');
    }
    if (toMinorUnits(inv.paid_amount) > 0n) {
      throw new AppError(409, 'INVOICE_HAS_PAYMENTS', 'Reverse all payments before cancelling this invoice.');
    }
    const cancelBalanceMinor = toMinorUnits(inv.balance_amount);
    if (cancelBalanceMinor <= 0n) {
      throw new AppError(
        409,
        'INVOICE_ZERO_BALANCE',
        'Invoices with zero remaining balance cannot be cancelled into the ledger.',
      );
    }

    let reversalJournalEntryId: string | null = null;
    if (inv.accounting_status === 'gl_posted' && inv.recognition_journal_entry_id) {
      const cancelDate = new Date().toISOString().slice(0, 10);
      const rev = await reverseInvoiceRecognitionOnCancelTx(
        client,
        {
          invoiceId,
          invoiceNumber: inv.invoice_number,
          recognitionJournalEntryId: inv.recognition_journal_entry_id,
          cancelDate,
          reason,
          actor,
        },
        meta,
      );
      reversalJournalEntryId = rev.journalEntryId;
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
        fromMinorUnits(cancelBalanceMinor),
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
      metadata: {
        invoiceNumber: inv.invoice_number,
        reason,
        accountingStatus: inv.accounting_status,
        reversalJournalEntryId,
      },
    });
  });
}

export async function getFinanceSummaryReport() {
  const [totalsRes, glPostedRes, methodsRes, ledgerRes] = await Promise.all([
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
       WHERE status <> 'cancelled'
         AND accounting_status = 'legacy_unposted'`,
    ),
    query<{
      total_invoices: number;
      total_net: string;
      total_collected: string;
      total_outstanding: string;
    }>(
      `SELECT
         COUNT(*)::int AS total_invoices,
         COALESCE(SUM(net_amount), 0)::text AS total_net,
         COALESCE(SUM(paid_amount), 0)::text AS total_collected,
         COALESCE(SUM(balance_amount), 0)::text AS total_outstanding
       FROM student_fee_invoices
       WHERE status <> 'cancelled'
         AND accounting_status = 'gl_posted'`,
    ),
    query<{ payment_method: string; total_amount: string; payment_count: number }>(
      `SELECT payment_method, SUM(amount)::text AS total_amount, COUNT(*)::int AS payment_count
       FROM fee_payments
       WHERE status = 'completed'
         AND accounting_status = 'legacy_unposted'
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
       LEFT JOIN student_fee_invoices inv ON inv.id = l.invoice_id
       LEFT JOIN fee_payments pay ON pay.id = l.payment_id
       LEFT JOIN users u ON u.id = l.recorded_by
       WHERE (inv.id IS NULL OR inv.accounting_status = 'legacy_unposted')
         AND (pay.id IS NULL OR pay.accounting_status = 'legacy_unposted')
       ORDER BY l.created_at DESC
       LIMIT 100`,
    ),
  ]);

  const t = totalsRes.rows[0]!;
  const gl = glPostedRes.rows[0]!;
  return {
    accountingBasis: 'legacy_unposted' as const,
    summary: {
      totalInvoices: t.total_invoices,
      totalBilled: Number(t.total_billed),
      totalWaivers: Number(t.total_waivers),
      totalNet: Number(t.total_net),
      totalCollected: Number(t.total_collected),
      totalOutstanding: Number(t.total_outstanding),
      overdueCount: t.overdue_count,
    },
    glPostedSeparateSummary: {
      accountingBasis: 'gl_posted' as const,
      totalInvoices: gl.total_invoices,
      totalNet: Number(gl.total_net),
      totalCollected: Number(gl.total_collected),
      totalOutstanding: Number(gl.total_outstanding),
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
