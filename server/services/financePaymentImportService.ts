import type { PoolClient } from 'pg';
import type {
  CancelPaymentImportBatchInput,
  ExecutePaymentImportInput,
  ListPaymentImportBatchesQuery,
  ListPaymentImportRowsQuery,
  PaymentImportBatchStatus,
  PaymentImportRowProcessingStatus,
  PaymentImportRowValidationStatus,
  PaymentMethod,
  PreviewPaymentImportInput,
} from '../../shared/schemas/finance.ts';
import { query, withTransaction } from '../db/pool.ts';
import { AppError } from '../lib/errors.ts';
import { fromMinorUnits, toMinorUnits } from '../lib/money.ts';
import {
  buildImportBatchResultSummary,
  describeExistingPaymentReferenceConflict,
  evaluateBatchExecutionReadiness,
  formatImportBatchNumber,
  hasStage6fImportPermission,
  mapPaymentImportExecutionError,
  normalizeExternalReference,
  normalizeStudentIdentifier,
  parsePaymentImportCsv,
  validatePaymentImportCsvUpload,
  type ExistingPaymentReferenceSnapshot,
  type Stage6fImportPermission,
} from '../lib/paymentImportCsv.ts';
import type { ActorAuthContext } from '../repositories/accountingRepository.ts';
import type { FinanceMeta } from '../repositories/financeRepository.ts';
import { writeAuditLog } from '../repositories/userRepository.ts';
import { collectPaymentTx } from './financePaymentService.ts';

function assertStaffImportActor(actor: ActorAuthContext, required: Stage6fImportPermission): void {
  if (actor.role === 'student' || actor.role === 'parent') {
    throw new AppError(
      403,
      'FORBIDDEN',
      'Students and parents do not have access to payment import workflows.',
    );
  }
  if (!hasStage6fImportPermission(actor.role, actor.permissions, required)) {
    throw new AppError(403, 'FORBIDDEN', `Missing required permission: ${required}.`);
  }
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function dateStr(v: Date | string | null | undefined): string | null {
  if (!v) return null;
  return v instanceof Date ? v.toISOString().slice(0, 10) : String(v).slice(0, 10);
}

function isoTs(v: Date | string | null | undefined): string | null {
  if (!v) return null;
  return v instanceof Date ? v.toISOString() : String(v);
}

async function nextImportBatchSequence(client: PoolClient, isoDate: string): Promise<string> {
  const year = /^\d{4}/.test(isoDate) ? isoDate.slice(0, 4) : String(new Date().getUTCFullYear());
  const key = `IMP:${year}`;
  await client.query(
    `INSERT INTO finance_sequences (seq_key, last_value) VALUES ($1, 0) ON CONFLICT (seq_key) DO NOTHING`,
    [key],
  );
  const res = await client.query<{ last_value: string }>(
    `UPDATE finance_sequences SET last_value = last_value + 1 WHERE seq_key = $1 RETURNING last_value`,
    [key],
  );
  const seq = Number(res.rows[0]!.last_value);
  return formatImportBatchNumber(year, seq);
}

async function resolveFiscalPeriodCode(
  client: PoolClient,
  importDate: string,
): Promise<string | null> {
  const res = await client.query<{ code: string }>(
    `SELECT code
     FROM fiscal_periods
     WHERE $1::date BETWEEN start_date AND end_date
     ORDER BY start_date DESC
     LIMIT 1`,
    [importDate],
  );
  return res.rows[0]?.code ?? null;
}

interface BatchRowDb {
  id: string;
  batch_number: string;
  original_filename: string;
  csv_sha256: string;
  uploaded_by: string | null;
  uploaded_by_name?: string | null;
  uploaded_at: Date | string;
  financial_account_id: string;
  financial_account_code?: string | null;
  financial_account_name?: string | null;
  import_date: Date | string;
  fiscal_period_code: string | null;
  default_payment_method: PaymentMethod;
  total_rows: number;
  valid_rows: number;
  invalid_rows: number;
  duplicate_rows: number;
  total_valid_amount: string;
  status: PaymentImportBatchStatus;
  processing_summary: Record<string, unknown> | null;
  idempotency_key: string | null;
  failure_reason: string | null;
  executed_by: string | null;
  executed_by_name?: string | null;
  executed_at: Date | string | null;
  completed_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

interface ImportRowDb {
  id: string;
  batch_id: string;
  row_number: number;
  raw_data: Record<string, string>;
  student_identifier: string | null;
  resolved_student_id: string | null;
  resolved_student_name?: string | null;
  resolved_student_code?: string | null;
  payment_amount: string | null;
  payment_date: Date | string | null;
  payment_method: PaymentMethod | null;
  external_reference: string | null;
  payer_name: string | null;
  payer_relation: string | null;
  notes: string | null;
  validation_status: PaymentImportRowValidationStatus;
  validation_errors: string[] | null;
  duplicate_fingerprint: string | null;
  processing_status: PaymentImportRowProcessingStatus;
  payment_id: string | null;
  receipt_number: string | null;
  created_at: Date | string;
  updated_at: Date | string;
}

function mapBatchDto(row: BatchRowDb) {
  const readiness = evaluateBatchExecutionReadiness({
    status: row.status,
    totalRows: Number(row.total_rows),
    validRows: Number(row.valid_rows),
    invalidRows: Number(row.invalid_rows),
    duplicateRows: Number(row.duplicate_rows),
  });
  return {
    id: row.id,
    batchNumber: row.batch_number,
    originalFilename: row.original_filename,
    csvSha256: row.csv_sha256,
    uploadedBy: row.uploaded_by,
    uploadedByName: row.uploaded_by_name ?? null,
    uploadedAt: isoTs(row.uploaded_at),
    financialAccountId: row.financial_account_id,
    financialAccountCode: row.financial_account_code ?? null,
    financialAccountName: row.financial_account_name ?? null,
    importDate: dateStr(row.import_date),
    fiscalPeriodCode: row.fiscal_period_code,
    defaultPaymentMethod: row.default_payment_method,
    totalRows: Number(row.total_rows),
    validRows: Number(row.valid_rows),
    invalidRows: Number(row.invalid_rows),
    duplicateRows: Number(row.duplicate_rows),
    totalValidAmount: fromMinorUnits(toMinorUnits(row.total_valid_amount ?? '0')),
    status: row.status,
    processingSummary: row.processing_summary ?? {},
    failureReason: row.failure_reason,
    executedBy: row.executed_by,
    executedByName: row.executed_by_name ?? null,
    executedAt: isoTs(row.executed_at),
    completedAt: isoTs(row.completed_at),
    createdAt: isoTs(row.created_at),
    updatedAt: isoTs(row.updated_at),
    canExecute: readiness.canExecute,
    blockers: readiness.blockers,
  };
}

function mapImportRowDto(row: ImportRowDb) {
  return {
    id: row.id,
    batchId: row.batch_id,
    rowNumber: Number(row.row_number),
    rawData: row.raw_data ?? {},
    studentIdentifier: row.student_identifier,
    resolvedStudentId: row.resolved_student_id,
    resolvedStudentName: row.resolved_student_name ?? null,
    resolvedStudentCode: row.resolved_student_code ?? null,
    paymentAmount: row.payment_amount ? fromMinorUnits(toMinorUnits(row.payment_amount)) : null,
    paymentDate: dateStr(row.payment_date),
    paymentMethod: row.payment_method,
    externalReference: row.external_reference,
    payerName: row.payer_name,
    payerRelation: row.payer_relation,
    notes: row.notes,
    validationStatus: row.validation_status,
    validationErrors: Array.isArray(row.validation_errors) ? row.validation_errors : [],
    duplicateFingerprint: row.duplicate_fingerprint,
    processingStatus: row.processing_status,
    paymentId: row.payment_id,
    receiptNumber: row.receipt_number,
    createdAt: isoTs(row.created_at),
    updatedAt: isoTs(row.updated_at),
  };
}

interface StudentLookupMatch {
  id: string;
  student_code: string | null;
  admission_number: string | null;
  full_name: string;
}

async function resolveStudentsByIdentifiersTx(
  client: PoolClient,
  identifiers: ReadonlyArray<string>,
): Promise<Map<string, StudentLookupMatch[]>> {
  const uniqueNorm = [...new Set(identifiers.map(normalizeStudentIdentifier).filter(Boolean))];
  const result = new Map<string, StudentLookupMatch[]>();
  if (uniqueNorm.length === 0) return result;

  const uuidCandidates = uniqueNorm.filter((val) => UUID_REGEX.test(val));
  const textCandidates = uniqueNorm;

  const res = await client.query<StudentLookupMatch>(
    `SELECT id, student_code, admission_number, full_name
     FROM students
     WHERE ($1::uuid[] IS NOT NULL AND id = ANY($1::uuid[]))
        OR (student_code IS NOT NULL AND LOWER(btrim(student_code)) = ANY($2::text[]))
        OR (admission_number IS NOT NULL AND LOWER(btrim(admission_number)) = ANY($2::text[]))`,
    [uuidCandidates.length > 0 ? uuidCandidates : null, textCandidates],
  );

  const byKey = new Map<string, Map<string, StudentLookupMatch>>();
  const addMatch = (key: string | null, student: StudentLookupMatch) => {
    if (!key) return;
    const norm = normalizeStudentIdentifier(key);
    if (!norm) return;
    let bucket = byKey.get(norm);
    if (!bucket) {
      bucket = new Map<string, StudentLookupMatch>();
      byKey.set(norm, bucket);
    }
    bucket.set(student.id, student);
  };

  for (const student of res.rows) {
    addMatch(student.id, student);
    addMatch(student.student_code, student);
    addMatch(student.admission_number, student);
  }

  for (const key of uniqueNorm) {
    const bucket = byKey.get(key);
    result.set(key, bucket ? [...bucket.values()] : []);
  }
  return result;
}

async function loadExistingPaymentReferencesTx(
  client: PoolClient,
  references: ReadonlyArray<string>,
): Promise<Map<string, ExistingPaymentReferenceSnapshot[]>> {
  const uniqueRefs = [...new Set(references.map(normalizeExternalReference).filter(Boolean))];
  const map = new Map<string, ExistingPaymentReferenceSnapshot[]>();
  if (uniqueRefs.length === 0) return map;

  const res = await client.query<{
    id: string;
    receipt_number: string;
    financial_account_id: string;
    student_id: string;
    amount: string;
    payment_date: Date | string;
    norm_ref: string;
  }>(
    `SELECT id,
            receipt_number,
            financial_account_id,
            student_id,
            amount::text,
            payment_date,
            LOWER(regexp_replace(btrim(reference_number), '\\s+', ' ', 'g')) AS norm_ref
     FROM fee_payments
     WHERE reference_number IS NOT NULL
       AND btrim(reference_number) <> ''
       AND status <> 'reversed'
       AND LOWER(regexp_replace(btrim(reference_number), '\\s+', ' ', 'g')) = ANY($1::text[])
     ORDER BY created_at ASC`,
    [uniqueRefs],
  );

  for (const row of res.rows) {
    const snapshot: ExistingPaymentReferenceSnapshot = {
      paymentId: row.id,
      receiptNumber: row.receipt_number,
      financialAccountId: row.financial_account_id,
      studentId: row.student_id,
      amount: row.amount,
      paymentDate: dateStr(row.payment_date) ?? '',
    };
    const bucket = map.get(row.norm_ref);
    if (bucket) {
      bucket.push(snapshot);
    } else {
      map.set(row.norm_ref, [snapshot]);
    }
  }
  return map;
}

function noRefDuplicateKey(
  studentId: string,
  amount: string,
  paymentDate: string,
): string {
  return `${studentId.toLowerCase()}|${fromMinorUnits(toMinorUnits(amount))}|${paymentDate}`;
}

async function loadExistingNoRefPaymentsTx(
  client: PoolClient,
  financialAccountId: string,
  studentIds: ReadonlyArray<string>,
  dates: ReadonlyArray<string>,
): Promise<Map<string, { paymentId: string; receiptNumber: string }>> {
  const uniqueStudents = [...new Set(studentIds.filter(Boolean))];
  const uniqueDates = [...new Set(dates.filter(Boolean))];
  const map = new Map<string, { paymentId: string; receiptNumber: string }>();
  if (uniqueStudents.length === 0 || uniqueDates.length === 0) return map;

  const res = await client.query<{
    id: string;
    receipt_number: string;
    student_id: string;
    amount: string;
    payment_date: Date | string;
  }>(
    `SELECT id, receipt_number, student_id, amount::text, payment_date
     FROM fee_payments
     WHERE financial_account_id = $1
       AND status <> 'reversed'
       AND student_id = ANY($2::uuid[])
       AND payment_date = ANY($3::date[])
       AND (reference_number IS NULL OR btrim(reference_number) = '')`,
    [financialAccountId, uniqueStudents, uniqueDates],
  );

  for (const row of res.rows) {
    const key = noRefDuplicateKey(row.student_id, row.amount, dateStr(row.payment_date) ?? '');
    if (!map.has(key)) {
      map.set(key, { paymentId: row.id, receiptNumber: row.receipt_number });
    }
  }
  return map;
}

function safeFailureMessage(err: unknown): string {
  const mapped = mapPaymentImportExecutionError(err);
  return `${mapped.code}: ${mapped.message}`.slice(0, 500);
}

/**
 * Dry-run CSV validation & preview.
 * Persists ONLY payment_import_batches and payment_import_rows + audit log.
 * NEVER creates fee_payments, receipts, journal entries, or wallet/account balance mutations.
 */
export async function previewPaymentImportBatch(
  input: PreviewPaymentImportInput,
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
  assertStaffImportActor(actor, 'finance.imports.create');
  const { csvText, safeFilename, csvSha256 } = validatePaymentImportCsvUpload({
    contentBase64: input.contentBase64,
    originalFilename: input.originalFilename,
  });

  const parsed = parsePaymentImportCsv({
    csvContent: csvText,
    financialAccountId: input.financialAccountId,
    defaultPaymentMethod: input.defaultPaymentMethod,
  });

  return withTransaction(async (client) => {
    // Handle idempotent preview retry safely.
    if (input.idempotencyKey) {
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtext('pay_import_preview_idem:' || $1::text))`,
        [input.idempotencyKey],
      );
      const existingBatchRes = await client.query<BatchRowDb>(
        `SELECT b.*,
                fa.code AS financial_account_code,
                fa.name AS financial_account_name,
                u1.full_name AS uploaded_by_name,
                u2.full_name AS executed_by_name
         FROM payment_import_batches b
         INNER JOIN financial_accounts fa ON fa.id = b.financial_account_id
         LEFT JOIN users u1 ON u1.id = b.uploaded_by
         LEFT JOIN users u2 ON u2.id = b.executed_by
         WHERE b.idempotency_key = $1`,
        [input.idempotencyKey],
      );
      const existingBatch = existingBatchRes.rows[0];
      if (existingBatch) {
        if (
          existingBatch.financial_account_id !== input.financialAccountId ||
          existingBatch.csv_sha256 !== csvSha256
        ) {
          throw new AppError(
            409,
            'IDEMPOTENCY_KEY_CONFLICT',
            'This idempotency key was already used for a different CSV import batch.',
          );
        }
        const existingRowsRes = await client.query<ImportRowDb>(
          `SELECT r.*, s.full_name AS resolved_student_name, s.student_code AS resolved_student_code
           FROM payment_import_rows r
           LEFT JOIN students s ON s.id = r.resolved_student_id
           WHERE r.batch_id = $1
           ORDER BY r.row_number ASC`,
          [existingBatch.id],
        );
        return {
          batch: mapBatchDto(existingBatch),
          rows: existingRowsRes.rows.map(mapImportRowDto),
          alreadyExisted: true,
        };
      }
    }

    // Validate selected financial account exists and is active.
    const accRes = await client.query<{ id: string; code: string; name: string; status: string }>(
      `SELECT id, code, name, status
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
        `Financial account ${finAcc.code} is ${finAcc.status} and cannot receive payment imports.`,
      );
    }

    // Check if this exact CSV hash was already executed for this account.
    const priorExecRes = await client.query<{ id: string; batch_number: string; executed_at: Date | string | null }>(
      `SELECT id, batch_number, executed_at
       FROM payment_import_batches
       WHERE financial_account_id = $1
         AND csv_sha256 = $2
         AND status = 'executed'
       LIMIT 1`,
      [finAcc.id, csvSha256],
    );
    const priorExecutedBatch = priorExecRes.rows[0] ?? null;

    // Resolve students & check existing payment references/potential duplicates in batch.
    const studentMap = await resolveStudentsByIdentifiersTx(
      client,
      parsed.rows.map((r) => r.studentIdentifier ?? '').filter(Boolean),
    );
    const existingRefMap = await loadExistingPaymentReferencesTx(
      client,
      parsed.rows.map((r) => r.externalReference ?? '').filter(Boolean),
    );

    const resolvedForNoRef: Array<{ studentId: string; date: string }> = [];
    for (const row of parsed.rows) {
      if (row.validationStatus === 'valid' && !row.externalReference && row.studentIdentifier && row.paymentDate) {
        const matches = studentMap.get(normalizeStudentIdentifier(row.studentIdentifier)) ?? [];
        if (matches.length === 1) {
          resolvedForNoRef.push({ studentId: matches[0]!.id, date: row.paymentDate });
        }
      }
    }
    const existingNoRefMap = await loadExistingNoRefPaymentsTx(
      client,
      finAcc.id,
      resolvedForNoRef.map((x) => x.studentId),
      resolvedForNoRef.map((x) => x.date),
    );

    const enrichedRows = parsed.rows.map((row) => {
      const errors = [...row.validationErrors];
      let validationStatus: PaymentImportRowValidationStatus = row.validationStatus;
      let resolvedStudentId: string | null = null;
      let resolvedStudentName: string | null = null;
      let resolvedStudentCode: string | null = null;

      if (row.studentIdentifier) {
        const matches = studentMap.get(normalizeStudentIdentifier(row.studentIdentifier)) ?? [];
        if (matches.length === 1) {
          resolvedStudentId = matches[0]!.id;
          resolvedStudentName = matches[0]!.full_name;
          resolvedStudentCode = matches[0]!.student_code;
        } else if (matches.length === 0) {
          if (!errors.some((e) => e.toLowerCase().includes('student identifier is required'))) {
            errors.push(`Student identifier '${row.studentIdentifier}' was not found.`);
          }
          validationStatus = 'invalid';
        } else {
          errors.push(
            `Student identifier '${row.studentIdentifier}' matched multiple students (${matches.length}). Use a unique student_code or admission_number.`,
          );
          validationStatus = 'invalid';
        }
      }

      if (validationStatus === 'valid' && row.externalReference) {
        const normRef = normalizeExternalReference(row.externalReference);
        const existingMatches = existingRefMap.get(normRef) ?? [];
        const sameAccountMatch = existingMatches.find((m) => m.financialAccountId === finAcc.id);
        const crossAccountMatch = existingMatches.find((m) => m.financialAccountId !== finAcc.id);
        if (sameAccountMatch) {
          const conflict = describeExistingPaymentReferenceConflict({
            externalReference: row.externalReference,
            incomingFinancialAccountId: finAcc.id,
            incomingStudentId: resolvedStudentId,
            incomingAmount: row.paymentAmount,
            incomingPaymentDate: row.paymentDate,
            existing: sameAccountMatch,
          });
          errors.push(conflict.message);
          validationStatus = 'duplicate';
        } else if (crossAccountMatch) {
          const conflict = describeExistingPaymentReferenceConflict({
            externalReference: row.externalReference,
            incomingFinancialAccountId: finAcc.id,
            incomingStudentId: resolvedStudentId,
            incomingAmount: row.paymentAmount,
            incomingPaymentDate: row.paymentDate,
            existing: crossAccountMatch,
          });
          errors.push(conflict.message);
          validationStatus = 'duplicate';
        }
      } else if (
        validationStatus === 'valid' &&
        !row.externalReference &&
        resolvedStudentId &&
        row.paymentAmount &&
        row.paymentDate
      ) {
        const noRefMatch = existingNoRefMap.get(
          noRefDuplicateKey(resolvedStudentId, row.paymentAmount, row.paymentDate),
        );
        if (noRefMatch) {
          errors.push(
            `Potential duplicate: an unreferenced payment of ${row.paymentAmount} for this student on ${row.paymentDate} already exists on receipt ${noRefMatch.receiptNumber}. Supply a unique external_reference if this is a distinct payment.`,
          );
          validationStatus = 'duplicate';
        }
      }

      return {
        ...row,
        resolvedStudentId,
        resolvedStudentName,
        resolvedStudentCode,
        validationStatus,
        validationErrors: errors,
      };
    });

    let validRows = 0;
    let invalidRows = 0;
    let duplicateRows = 0;
    let totalValidMinor = 0n;
    for (const row of enrichedRows) {
      if (row.validationStatus === 'valid') {
        validRows += 1;
        totalValidMinor += toMinorUnits(row.paymentAmount!);
      } else if (row.validationStatus === 'duplicate') {
        duplicateRows += 1;
      } else {
        invalidRows += 1;
      }
    }

    const totalRows = enrichedRows.length;
    const totalValidAmount = fromMinorUnits(totalValidMinor);
    const hasFileDuplicateBlocker = Boolean(priorExecutedBatch);
    const batchStatus: PaymentImportBatchStatus =
      invalidRows === 0 && duplicateRows === 0 && validRows > 0 && !hasFileDuplicateBlocker
        ? 'previewed'
        : 'blocked';

    const batchBlockers: string[] = [];
    if (hasFileDuplicateBlocker && priorExecutedBatch) {
      batchBlockers.push(
        `Identical CSV file was already executed in batch ${priorExecutedBatch.batch_number}.`,
      );
    }
    if (invalidRows > 0) {
      batchBlockers.push(`${invalidRows} invalid row(s) block all-or-nothing execution.`);
    }
    if (duplicateRows > 0) {
      batchBlockers.push(`${duplicateRows} duplicate row(s) block all-or-nothing execution.`);
    }
    if (validRows === 0) {
      batchBlockers.push('No valid payment rows found.');
    }

    const batchNumber = await nextImportBatchSequence(client, input.importDate);
    const fiscalPeriodCode = await resolveFiscalPeriodCode(client, input.importDate);

    const processingSummary: Record<string, unknown> = {
      headers: parsed.headers,
      previewedAt: new Date().toISOString(),
      dryRunOnly: true,
      allOrNothingPolicy: true,
      blockers: batchBlockers,
      ...(priorExecutedBatch ? { alreadyExecutedBatchNumber: priorExecutedBatch.batch_number } : {}),
    };

    const batchIns = await client.query<BatchRowDb>(
      `INSERT INTO payment_import_batches (
         batch_number, original_filename, csv_sha256, uploaded_by,
         financial_account_id, import_date, fiscal_period_code, default_payment_method,
         total_rows, valid_rows, invalid_rows, duplicate_rows, total_valid_amount,
         status, processing_summary, idempotency_key
       ) VALUES (
         $1, $2, $3, $4,
         $5, $6::date, $7, $8,
         $9, $10, $11, $12, $13::numeric,
         $14, $15::jsonb, $16
       ) RETURNING *`,
      [
        batchNumber,
        safeFilename,
        csvSha256,
        meta.actorUserId,
        finAcc.id,
        input.importDate,
        fiscalPeriodCode,
        input.defaultPaymentMethod,
        totalRows,
        validRows,
        invalidRows,
        duplicateRows,
        totalValidAmount,
        batchStatus,
        JSON.stringify(processingSummary),
        input.idempotencyKey ?? null,
      ],
    );
    const insertedBatch = batchIns.rows[0]!;
    insertedBatch.financial_account_code = finAcc.code;
    insertedBatch.financial_account_name = finAcc.name;

    const initialRowProcessingStatus: PaymentImportRowProcessingStatus =
      batchStatus === 'previewed' ? 'pending' : 'skipped_blocked';

    const persistedRows: ImportRowDb[] = [];
    for (const row of enrichedRows) {
      const rowIns = await client.query<ImportRowDb>(
        `INSERT INTO payment_import_rows (
           batch_id, row_number, raw_data, student_identifier, resolved_student_id,
           payment_amount, payment_date, payment_method, external_reference,
           payer_name, payer_relation, notes,
           validation_status, validation_errors, duplicate_fingerprint,
           processing_status
         ) VALUES (
           $1, $2, $3::jsonb, $4, $5,
           $6::numeric, $7::date, $8, $9,
           $10, $11, $12,
           $13, $14::jsonb, $15,
           $16
         ) RETURNING *`,
        [
          insertedBatch.id,
          row.rowNumber,
          JSON.stringify(row.rawData),
          row.studentIdentifier,
          row.resolvedStudentId,
          row.paymentAmount,
          row.paymentDate,
          row.paymentMethod,
          row.externalReference,
          row.payerName,
          row.payerRelation,
          row.notes,
          row.validationStatus,
          JSON.stringify(row.validationErrors),
          row.duplicateFingerprint,
          initialRowProcessingStatus,
        ],
      );
      const saved = rowIns.rows[0]!;
      saved.resolved_student_name = row.resolvedStudentName;
      saved.resolved_student_code = row.resolvedStudentCode;
      persistedRows.push(saved);
    }

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'payment_import_previewed',
      targetType: 'payment_import_batch',
      targetId: insertedBatch.id,
      severity: batchStatus === 'blocked' ? 'warning' : 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        batchNumber,
        originalFilename: safeFilename,
        csvSha256,
        financialAccountId: finAcc.id,
        importDate: input.importDate,
        status: batchStatus,
        totalRows,
        validRows,
        invalidRows,
        duplicateRows,
        totalValidAmount,
        blockers: batchBlockers,
      },
    });

    return {
      batch: mapBatchDto(insertedBatch),
      rows: persistedRows.map(mapImportRowDto),
      alreadyExisted: false,
    };
  });
}

/**
 * Atomic all-or-nothing execution of a validated payment import batch.
 * Reuses collectPaymentTx so every row posts its real GL journal entry,
 * financial_account_transactions row, dual receipts, and audit log inside
 * ONE shared PostgreSQL transaction.
 *
 * On ANY failure after preflight lock, PostgreSQL rolls back ALL financial writes
 * and a separate post-rollback transaction records failure history on the batch/rows.
 */
export async function executePaymentImportBatch(
  batchId: string,
  input: ExecutePaymentImportInput,
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
  assertStaffImportActor(actor, 'finance.imports.execute');

  let shouldRecordFailure = false;
  let failureBatchNumber: string | null = null;

  try {
    return await withTransaction(async (client) => {
      const batchRes = await client.query<BatchRowDb>(
        `SELECT b.*,
                fa.code AS financial_account_code,
                fa.name AS financial_account_name,
                u1.full_name AS uploaded_by_name,
                u2.full_name AS executed_by_name
         FROM payment_import_batches b
         INNER JOIN financial_accounts fa ON fa.id = b.financial_account_id
         LEFT JOIN users u1 ON u1.id = b.uploaded_by
         LEFT JOIN users u2 ON u2.id = b.executed_by
         WHERE b.id = $1
         FOR UPDATE OF b`,
        [batchId],
      );
      const batch = batchRes.rows[0];
      if (!batch) {
        throw new AppError(404, 'IMPORT_BATCH_NOT_FOUND', 'Payment import batch not found.');
      }

      // Idempotent already-executed retry check.
      const existingExecIdem =
        typeof batch.processing_summary?.executeIdempotencyKey === 'string'
          ? batch.processing_summary.executeIdempotencyKey
          : null;
      if (batch.status === 'executed') {
        if (input.idempotencyKey && existingExecIdem === input.idempotencyKey) {
          const rowsRes = await client.query<ImportRowDb>(
            `SELECT r.*, s.full_name AS resolved_student_name, s.student_code AS resolved_student_code
             FROM payment_import_rows r
             LEFT JOIN students s ON s.id = r.resolved_student_id
             WHERE r.batch_id = $1
             ORDER BY r.row_number ASC`,
            [batch.id],
          );
          return {
            batch: mapBatchDto(batch),
            rows: rowsRes.rows.map(mapImportRowDto),
            committedCount: rowsRes.rows.filter((r) => r.processing_status === 'committed').length,
            alreadyExecuted: true,
          };
        }
        throw new AppError(
          409,
          'BATCH_ALREADY_EXECUTED',
          `Import batch ${batch.batch_number} has already been executed.`,
        );
      }

      if (batch.csv_sha256 !== input.expectedCsvSha256) {
        throw new AppError(
          409,
          'CSV_HASH_MISMATCH',
          'Confirmation SHA-256 hash does not match the previewed import batch.',
        );
      }

      const readiness = evaluateBatchExecutionReadiness({
        status: batch.status,
        totalRows: Number(batch.total_rows),
        validRows: Number(batch.valid_rows),
        invalidRows: Number(batch.invalid_rows),
        duplicateRows: Number(batch.duplicate_rows),
      });
      if (!readiness.canExecute) {
        throw new AppError(
          409,
          'BATCH_NOT_EXECUTABLE',
          readiness.blockers.join(' '),
        );
      }

      // From here on, any runtime failure must leave failure history recorded post-rollback.
      shouldRecordFailure = true;
      failureBatchNumber = batch.batch_number;

      // Serialize concurrent executions for the exact same (account, CSV SHA-256).
      await client.query(
        `SELECT pg_advisory_xact_lock(hashtext('pay_import_exec:' || $1::text || ':' || $2::text))`,
        [batch.financial_account_id, batch.csv_sha256],
      );

      const priorExecRes = await client.query<{ batch_number: string }>(
        `SELECT batch_number
         FROM payment_import_batches
         WHERE financial_account_id = $1
           AND csv_sha256 = $2
           AND status = 'executed'
           AND id <> $3
         LIMIT 1`,
        [batch.financial_account_id, batch.csv_sha256, batch.id],
      );
      if (priorExecRes.rows[0]) {
        throw new AppError(
          409,
          'DUPLICATE_IMPORT_FILE',
          `Identical CSV file was already executed in batch ${priorExecRes.rows[0].batch_number}.`,
        );
      }

      // Re-verify account is still active under FOR SHARE lock.
      const accRes = await client.query<{ id: string; code: string; status: string }>(
        `SELECT id, code, status FROM financial_accounts WHERE id = $1 FOR SHARE`,
        [batch.financial_account_id],
      );
      const finAcc = accRes.rows[0];
      if (!finAcc || finAcc.status !== 'active') {
        throw new AppError(
          409,
          'FINANCIAL_ACCOUNT_INACTIVE',
          'Target financial account is no longer active.',
        );
      }

      // Load and lock all rows belonging to this batch.
      const rowsRes = await client.query<ImportRowDb>(
        `SELECT *
         FROM payment_import_rows
         WHERE batch_id = $1
         ORDER BY row_number ASC
         FOR UPDATE`,
        [batch.id],
      );
      const rows = rowsRes.rows;

      if (rows.length !== Number(batch.total_rows) || rows.length === 0) {
        throw new AppError(
          409,
          'IMPORT_ROW_COUNT_MISMATCH',
          'Stored import row count does not match batch header totals.',
        );
      }

      // Revalidate every single row strictly before committing any payment.
      for (const row of rows) {
        if (row.validation_status !== 'valid') {
          throw new AppError(
            409,
            'BATCH_HAS_INVALID_ROWS',
            `Row ${row.row_number} has validation status '${row.validation_status}'. All-or-nothing execution aborted.`,
          );
        }
        if (!row.resolved_student_id || !row.payment_amount || !row.payment_date || !row.payment_method) {
          throw new AppError(
            409,
            'IMPORT_ROW_INCOMPLETE',
            `Row ${row.row_number} is missing resolved student, amount, date, or payment method.`,
          );
        }
      }

      // Deterministically lock all referenced students FOR SHARE and verify they still exist.
      const distinctStudentIds = [...new Set(rows.map((r) => r.resolved_student_id!))].sort();
      const studentLockRes = await client.query<{
        id: string;
        full_name: string;
        student_code: string | null;
      }>(
        `SELECT id, full_name, student_code
         FROM students
         WHERE id = ANY($1::uuid[])
         ORDER BY id ASC
         FOR SHARE`,
        [distinctStudentIds],
      );
      const lockedStudents = new Map(studentLockRes.rows.map((s) => [s.id, s]));
      for (const row of rows) {
        if (!lockedStudents.has(row.resolved_student_id!)) {
          throw new AppError(
            409,
            'STUDENT_NOT_FOUND',
            `Row ${row.row_number} references a student record that no longer exists. All-or-nothing execution aborted.`,
          );
        }
      }

      // Re-check duplicate external references across all accounts (same-account or conflicting cross-account).
      const freshExistingRefs = await loadExistingPaymentReferencesTx(
        client,
        rows.map((r) => r.external_reference ?? '').filter(Boolean),
      );
      for (const row of rows) {
        if (row.external_reference) {
          const matches = freshExistingRefs.get(normalizeExternalReference(row.external_reference)) ?? [];
          if (matches.length > 0) {
            const preferred = matches.find((m) => m.financialAccountId === batch.financial_account_id) ?? matches[0]!;
            const conflict = describeExistingPaymentReferenceConflict({
              externalReference: row.external_reference,
              incomingFinancialAccountId: batch.financial_account_id,
              incomingStudentId: row.resolved_student_id,
              incomingAmount: row.payment_amount,
              incomingPaymentDate: dateStr(row.payment_date),
              existing: preferred,
            });
            throw new AppError(409, 'DUPLICATE_EXTERNAL_REFERENCE', `Row ${row.row_number}: ${conflict.message}`);
          }
        }
      }

      // Re-check unreferenced duplicate candidates right before inserting payments.
      const unrefRows = rows.filter((r) => !r.external_reference && r.resolved_student_id && r.payment_date && r.payment_amount);
      if (unrefRows.length > 0) {
        const freshNoRef = await loadExistingNoRefPaymentsTx(
          client,
          batch.financial_account_id,
          unrefRows.map((r) => r.resolved_student_id!),
          unrefRows.map((r) => dateStr(r.payment_date)!),
        );
        for (const row of unrefRows) {
          const dup = freshNoRef.get(
            noRefDuplicateKey(row.resolved_student_id!, row.payment_amount!, dateStr(row.payment_date)!),
          );
          if (dup) {
            throw new AppError(
              409,
              'DUPLICATE_PAYMENT_DETECTED',
              `Row ${row.row_number} matches existing unreferenced payment receipt ${dup.receiptNumber} (same student, amount, date, and account).`,
            );
          }
        }
      }

      // Commit every row sequentially inside the SAME atomic PostgreSQL transaction.
      let totalCommittedMinor = 0n;
      const committedPaymentIds: string[] = [];
      const updatedRows: ImportRowDb[] = [];

      for (const row of rows) {
        const payDate = dateStr(row.payment_date)!;
        const payResult = await collectPaymentTx(
          client,
          {
            studentId: row.resolved_student_id!,
            financialAccountId: batch.financial_account_id,
            amount: row.payment_amount!,
            paymentMethod: row.payment_method!,
            referenceNumber: row.external_reference,
            paymentDate: payDate,
            payerName: row.payer_name,
            payerRelation: row.payer_relation,
            notes: row.notes ?? `Imported via batch ${batch.batch_number} (row ${row.row_number})`,
            idempotencyKey: `import:${batch.id}:row:${row.row_number}`,
            allocations: [],
            creditExcessToWallet: false,
            paymentSource: 'batch_import',
            importBatchId: batch.id,
          },
          actor,
          meta,
        );

        const rowUpd = await client.query<ImportRowDb>(
          `UPDATE payment_import_rows
           SET processing_status = 'committed',
               payment_id = $2,
               receipt_number = $3
           WHERE id = $1
           RETURNING *`,
          [row.id, payResult.paymentId, payResult.receiptNumber],
        );
        const updatedRow = rowUpd.rows[0]!;
        const studentMeta = lockedStudents.get(updatedRow.resolved_student_id ?? '');
        updatedRow.resolved_student_name = studentMeta?.full_name ?? null;
        updatedRow.resolved_student_code = studentMeta?.student_code ?? null;
        totalCommittedMinor += toMinorUnits(row.payment_amount!);
        committedPaymentIds.push(payResult.paymentId);
        updatedRows.push(updatedRow);
      }

      const formattedCommittedTotal = fromMinorUnits(totalCommittedMinor);
      const summary: Record<string, unknown> = {
        ...(batch.processing_summary ?? {}),
        executedPaymentCount: committedPaymentIds.length,
        committedAmount: formattedCommittedTotal,
        paymentIdsSample: committedPaymentIds.slice(0, 25),
        receiptNumbersSample: updatedRows.map((r) => r.receipt_number).filter(Boolean).slice(0, 25),
        allOrNothingPolicy: true,
        ...(input.idempotencyKey ? { executeIdempotencyKey: input.idempotencyKey } : {}),
      };

      const batchUpd = await client.query<BatchRowDb>(
        `UPDATE payment_import_batches
         SET status = 'executed',
             executed_by = $2,
             executed_at = NOW(),
             completed_at = NOW(),
             failure_reason = NULL,
             processing_summary = $3::jsonb
         WHERE id = $1
         RETURNING *`,
        [batch.id, meta.actorUserId, JSON.stringify(summary)],
      );
      const executorUserRes = await client.query<{ full_name: string | null }>(
        `SELECT full_name FROM users WHERE id = $1`,
        [meta.actorUserId],
      );
      const executedBatch = batchUpd.rows[0]!;
      executedBatch.financial_account_code = batch.financial_account_code;
      executedBatch.financial_account_name = batch.financial_account_name;
      executedBatch.uploaded_by_name = batch.uploaded_by_name;
      executedBatch.executed_by_name = executorUserRes.rows[0]?.full_name ?? null;

      await writeAuditLog(client, {
        actorUserId: meta.actorUserId,
        eventType: 'payment_import_executed',
        targetType: 'payment_import_batch',
        targetId: batch.id,
        severity: 'info',
        ipAddress: meta.ipAddress,
        userAgent: meta.userAgent,
        metadata: {
          batchNumber: batch.batch_number,
          csvSha256: batch.csv_sha256,
          financialAccountId: batch.financial_account_id,
          committedCount: committedPaymentIds.length,
          committedAmount: formattedCommittedTotal,
        },
      });

      const mappedRows = updatedRows.map(mapImportRowDto);
      return {
        batch: mapBatchDto(executedBatch),
        rows: mappedRows,
        resultSummary: buildImportBatchResultSummary(executedBatch.status, mappedRows),
        committedCount: committedPaymentIds.length,
        alreadyExecuted: false,
      };
    });
  } catch (err) {
    // Separate post-rollback transaction preserves permanent failure history.
    if (shouldRecordFailure) {
      const safeReason = safeFailureMessage(err);
      try {
        await withTransaction(async (failClient) => {
          const failBatchRes = await failClient.query<{ id: string; status: string }>(
            `UPDATE payment_import_batches
             SET status = 'failed',
                 failure_reason = $2,
                 completed_at = NOW(),
                 processing_summary = COALESCE(processing_summary, '{}'::jsonb) || $3::jsonb
             WHERE id = $1
               AND status NOT IN ('executed', 'cancelled')
             RETURNING id, status`,
            [
              batchId,
              safeReason,
              JSON.stringify({
                failedAt: new Date().toISOString(),
                rolledBackAllFinancialWrites: true,
              }),
            ],
          );
          if (failBatchRes.rows[0]) {
            await failClient.query(
              `UPDATE payment_import_rows
               SET processing_status = 'rolled_back'
               WHERE batch_id = $1
                 AND processing_status = 'pending'`,
              [batchId],
            );
            await writeAuditLog(failClient, {
              actorUserId: meta.actorUserId,
              eventType: 'payment_import_failed',
              targetType: 'payment_import_batch',
              targetId: batchId,
              severity: 'warning',
              ipAddress: meta.ipAddress,
              userAgent: meta.userAgent,
              metadata: {
                batchNumber: failureBatchNumber,
                failureReason: safeReason,
                rolledBackAllFinancialWrites: true,
              },
            });
          }
        });
      } catch {
        // Never mask the original execution error if recording failure history also fails.
      }
    }
    throw mapPaymentImportExecutionError(err);
  }
}

export async function listPaymentImportBatches(
  filters: ListPaymentImportBatchesQuery,
  actor: ActorAuthContext,
) {
  assertStaffImportActor(actor, 'finance.imports.read');
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (filters.status) {
    params.push(filters.status);
    conditions.push(`b.status = $${params.length}`);
  }
  if (filters.financialAccountId) {
    params.push(filters.financialAccountId);
    conditions.push(`b.financial_account_id = $${params.length}`);
  }
  if (filters.from) {
    params.push(filters.from);
    conditions.push(`b.import_date >= $${params.length}::date`);
  }
  if (filters.to) {
    params.push(filters.to);
    conditions.push(`b.import_date <= $${params.length}::date`);
  }

  const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const countRes = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM payment_import_batches b ${whereClause}`,
    params,
  );
  const total = Number(countRes.rows[0]?.count ?? 0);

  const offset = (filters.page - 1) * filters.pageSize;
  const pageParams = [...params, filters.pageSize, offset];

  const rowsRes = await query<BatchRowDb>(
    `SELECT b.*,
            fa.code AS financial_account_code,
            fa.name AS financial_account_name,
            u1.full_name AS uploaded_by_name,
            u2.full_name AS executed_by_name
     FROM payment_import_batches b
     INNER JOIN financial_accounts fa ON fa.id = b.financial_account_id
     LEFT JOIN users u1 ON u1.id = b.uploaded_by
     LEFT JOIN users u2 ON u2.id = b.executed_by
     ${whereClause}
     ORDER BY b.created_at DESC
     LIMIT $${pageParams.length - 1} OFFSET $${pageParams.length}`,
    pageParams,
  );

  return {
    items: rowsRes.rows.map(mapBatchDto),
    pagination: {
      page: filters.page,
      pageSize: filters.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / filters.pageSize)),
    },
  };
}

export async function getPaymentImportBatchDetail(batchId: string, actor: ActorAuthContext) {
  assertStaffImportActor(actor, 'finance.imports.read');

  const batchRes = await query<BatchRowDb>(
    `SELECT b.*,
            fa.code AS financial_account_code,
            fa.name AS financial_account_name,
            u1.full_name AS uploaded_by_name,
            u2.full_name AS executed_by_name
     FROM payment_import_batches b
     INNER JOIN financial_accounts fa ON fa.id = b.financial_account_id
     LEFT JOIN users u1 ON u1.id = b.uploaded_by
     LEFT JOIN users u2 ON u2.id = b.executed_by
     WHERE b.id = $1`,
    [batchId],
  );
  const batch = batchRes.rows[0];
  if (!batch) {
    throw new AppError(404, 'IMPORT_BATCH_NOT_FOUND', 'Payment import batch not found.');
  }

  const rowsRes = await query<ImportRowDb>(
    `SELECT r.*,
            s.full_name AS resolved_student_name,
            s.student_code AS resolved_student_code
     FROM payment_import_rows r
     LEFT JOIN students s ON s.id = r.resolved_student_id
     WHERE r.batch_id = $1
     ORDER BY r.row_number ASC`,
    [batch.id],
  );

  const mappedRows = rowsRes.rows.map(mapImportRowDto);
  return {
    batch: mapBatchDto(batch),
    rows: mappedRows,
    resultSummary: buildImportBatchResultSummary(batch.status, mappedRows),
  };
}

export async function listPaymentImportBatchRows(
  batchId: string,
  filters: ListPaymentImportRowsQuery,
  actor: ActorAuthContext,
) {
  assertStaffImportActor(actor, 'finance.imports.read');

  const batchCheck = await query<{ id: string }>(
    `SELECT id FROM payment_import_batches WHERE id = $1`,
    [batchId],
  );
  if (!batchCheck.rows[0]) {
    throw new AppError(404, 'IMPORT_BATCH_NOT_FOUND', 'Payment import batch not found.');
  }

  const conditions: string[] = ['r.batch_id = $1'];
  const params: unknown[] = [batchId];

  if (filters.validationStatus) {
    params.push(filters.validationStatus);
    conditions.push(`r.validation_status = $${params.length}`);
  }
  if (filters.processingStatus) {
    params.push(filters.processingStatus);
    conditions.push(`r.processing_status = $${params.length}`);
  }

  const whereClause = `WHERE ${conditions.join(' AND ')}`;
  const countRes = await query<{ count: string }>(
    `SELECT COUNT(*)::text AS count FROM payment_import_rows r ${whereClause}`,
    params,
  );
  const total = Number(countRes.rows[0]?.count ?? 0);

  const offset = (filters.page - 1) * filters.pageSize;
  const pageParams = [...params, filters.pageSize, offset];

  const rowsRes = await query<ImportRowDb>(
    `SELECT r.*,
            s.full_name AS resolved_student_name,
            s.student_code AS resolved_student_code
     FROM payment_import_rows r
     LEFT JOIN students s ON s.id = r.resolved_student_id
     ${whereClause}
     ORDER BY r.row_number ASC
     LIMIT $${pageParams.length - 1} OFFSET $${pageParams.length}`,
    pageParams,
  );

  return {
    batchId,
    items: rowsRes.rows.map(mapImportRowDto),
    pagination: {
      page: filters.page,
      pageSize: filters.pageSize,
      total,
      totalPages: Math.max(1, Math.ceil(total / filters.pageSize)),
    },
  };
}

export async function getPaymentImportBatchRowDetail(
  batchId: string,
  rowNumber: number,
  actor: ActorAuthContext,
) {
  assertStaffImportActor(actor, 'finance.imports.read');

  const rowRes = await query<ImportRowDb>(
    `SELECT r.*,
            s.full_name AS resolved_student_name,
            s.student_code AS resolved_student_code
     FROM payment_import_rows r
     INNER JOIN payment_import_batches b ON b.id = r.batch_id
     LEFT JOIN students s ON s.id = r.resolved_student_id
     WHERE r.batch_id = $1 AND r.row_number = $2`,
    [batchId, rowNumber],
  );
  const row = rowRes.rows[0];
  if (!row) {
    throw new AppError(
      404,
      'IMPORT_ROW_NOT_FOUND',
      `Row ${rowNumber} was not found in the specified payment import batch.`,
    );
  }

  return { row: mapImportRowDto(row) };
}

export async function getPaymentImportBatchResults(
  batchId: string,
  actor: ActorAuthContext,
) {
  assertStaffImportActor(actor, 'finance.imports.read');

  const detail = await getPaymentImportBatchDetail(batchId, actor);
  return {
    batch: detail.batch,
    resultSummary: detail.resultSummary,
  };
}

export async function cancelPaymentImportBatch(
  batchId: string,
  input: CancelPaymentImportBatchInput,
  actor: ActorAuthContext,
  meta: FinanceMeta,
) {
  assertStaffImportActor(actor, 'finance.imports.create');

  return withTransaction(async (client) => {
    const batchRes = await client.query<BatchRowDb>(
      `SELECT b.*,
              fa.code AS financial_account_code,
              fa.name AS financial_account_name
       FROM payment_import_batches b
       INNER JOIN financial_accounts fa ON fa.id = b.financial_account_id
       WHERE b.id = $1
       FOR UPDATE OF b`,
      [batchId],
    );
    const batch = batchRes.rows[0];
    if (!batch) {
      throw new AppError(404, 'IMPORT_BATCH_NOT_FOUND', 'Payment import batch not found.');
    }
    if (batch.status !== 'previewed' && batch.status !== 'blocked') {
      throw new AppError(
        409,
        'BATCH_NOT_CANCELLABLE',
        `Import batch in status '${batch.status}' cannot be cancelled.`,
      );
    }

    const upd = await client.query<BatchRowDb>(
      `UPDATE payment_import_batches
       SET status = 'cancelled',
           failure_reason = $2,
           completed_at = NOW()
       WHERE id = $1
       RETURNING *`,
      [batch.id, input.reason],
    );
    await client.query(
      `UPDATE payment_import_rows
       SET processing_status = 'skipped_blocked'
       WHERE batch_id = $1
         AND processing_status = 'pending'`,
      [batch.id],
    );

    const cancelled = upd.rows[0]!;
    cancelled.financial_account_code = batch.financial_account_code;
    cancelled.financial_account_name = batch.financial_account_name;

    await writeAuditLog(client, {
      actorUserId: meta.actorUserId,
      eventType: 'payment_import_cancelled',
      targetType: 'payment_import_batch',
      targetId: batch.id,
      severity: 'info',
      ipAddress: meta.ipAddress,
      userAgent: meta.userAgent,
      metadata: {
        batchNumber: batch.batch_number,
        previousStatus: batch.status,
        reason: input.reason,
      },
    });

    return { batch: mapBatchDto(cancelled) };
  });
}
