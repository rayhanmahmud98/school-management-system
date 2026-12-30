import type { PaymentMethod } from '../../shared/schemas/finance.ts';
import { PAYMENT_METHODS } from '../../shared/schemas/finance.ts';
import { AppError } from './errors.ts';
import {
  assertSafeCsvBytes,
  computeReconSha256Hex,
  normalizeHeader,
  parseRfc4180Csv,
  parseStatementDateStrict,
  sanitizeStatementTextCell,
} from './financeReconciliation.ts';
import { fromMinorUnits, toMinorUnits } from './money.ts';
import { decodeBase64Strict, sanitizeDownloadFilename } from './uploadValidation.ts';

export const PAYMENT_IMPORT_MAX_CSV_BYTES = 2 * 1024 * 1024; // 2 MB
export const PAYMENT_IMPORT_MAX_ROWS = 2000;

export const STAGE6F_IMPORT_PERMISSIONS = [
  'finance.imports.read',
  'finance.imports.create',
  'finance.imports.execute',
] as const;

export type Stage6fImportPermission = (typeof STAGE6F_IMPORT_PERMISSIONS)[number];

/**
 * Exact granular Stage 6F payment import permission check.
 * Student and parent roles are unconditionally denied.
 */
export function hasStage6fImportPermission(
  role: string,
  permissions: ReadonlyArray<string>,
  required: Stage6fImportPermission,
): boolean {
  if (role === 'student' || role === 'parent') {
    return false;
  }
  if (role === 'admin') {
    return true;
  }
  return permissions.includes(required);
}

export function formatImportBatchNumber(year: string, seq: number): string {
  return `IMP-${year}-${String(seq).padStart(6, '0')}`;
}

export function normalizeExternalReference(value: string | null | undefined): string {
  if (!value) return '';
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

export function normalizeStudentIdentifier(value: string | null | undefined): string {
  if (!value) return '';
  return value.trim().toLowerCase();
}

/**
 * Strict positive money parser for payment imports (exact BigInt minor units).
 * Rejects zero, negative values, scientific notation, currency symbols,
 * malformed comma grouping, and more than 2 decimal places.
 */
export function parsePositiveMoneyStrict(raw: string): string | null {
  const cleaned = raw.trim();
  if (!cleaned) return null;
  // Disallow signs, parentheses, currency symbols, spaces, or scientific notation.
  if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?$/.test(cleaned)) {
    return null;
  }
  const normalized = cleaned.replace(/,/g, '');
  let minor: bigint;
  try {
    minor = toMinorUnits(normalized);
  } catch {
    return null;
  }
  if (minor <= 0n) return null;
  return fromMinorUnits(minor);
}

/**
 * Validates and decodes an uploaded base64 CSV payment file using shared byte-safety checks.
 */
export function validatePaymentImportCsvUpload(options: {
  contentBase64: string;
  originalFilename: string;
  maxBytes?: number;
}): {
  bytes: Buffer;
  csvText: string;
  safeFilename: string;
  csvSha256: string;
} {
  const maxBytes = options.maxBytes ?? PAYMENT_IMPORT_MAX_CSV_BYTES;
  const bytes = decodeBase64Strict(options.contentBase64);
  if (bytes.length > maxBytes) {
    const mb = Math.floor(maxBytes / (1024 * 1024));
    throw new AppError(400, 'FILE_TOO_LARGE', `Payment CSV file must be ${mb} MB or smaller.`);
  }
  const safeFilename = sanitizeDownloadFilename(options.originalFilename);
  assertSafeCsvBytes(bytes, safeFilename);
  const decoded = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const csvText = decoded.startsWith('\uFEFF') ? decoded.slice(1) : decoded;
  const csvSha256 = computeReconSha256Hex(csvText);
  return { bytes, csvText, safeFilename, csvSha256 };
}

/**
 * Deterministic duplicate fingerprint for payment import rows.
 * - When externalReference is present: keyed by (financialAccountId, normalized externalReference),
 *   mirroring PostgreSQL unique index idx_fee_payments_ref_unique.
 * - When externalReference is absent: keyed by (financialAccountId, normalized studentIdentifier,
 *   paymentAmount, paymentDate) to flag potential accidental duplicate entries in preview.
 */
export function computePaymentImportFingerprint(params: {
  financialAccountId: string;
  externalReference: string | null | undefined;
  studentIdentifier: string | null | undefined;
  paymentAmount: string | null | undefined;
  paymentDate: string | null | undefined;
}): string {
  const normRef = normalizeExternalReference(params.externalReference);
  const keyParts = normRef
    ? [params.financialAccountId.toLowerCase(), 'ref', normRef]
    : [
        params.financialAccountId.toLowerCase(),
        'sig',
        normalizeStudentIdentifier(params.studentIdentifier),
        params.paymentAmount ?? '',
        params.paymentDate ?? '',
      ];
  return computeReconSha256Hex(keyParts.join('|'));
}

const VALID_PAYMENT_METHOD_SET = new Set<string>(PAYMENT_METHODS);

const HEADER_ALIASES = {
  studentIdentifier: ['student_identifier', 'student_code', 'admission_number', 'student_id'],
  amount: ['amount', 'payment_amount', 'paid_amount'],
  paymentDate: ['payment_date', 'date', 'txn_date', 'transaction_date', 'paid_date'],
  externalReference: [
    'external_reference',
    'reference',
    'reference_number',
    'txn_ref',
    'transaction_ref',
    'trx_id',
    'tx_ref',
  ],
  paymentMethod: ['payment_method', 'method'],
  payerName: ['payer_name', 'payer', 'guardian_name'],
  payerRelation: ['payer_relation', 'relation'],
  notes: ['notes', 'memo', 'description', 'remarks'],
} as const;

export interface ParsedPaymentImportRow {
  rowNumber: number;
  rawData: Record<string, string>;
  studentIdentifier: string | null;
  paymentAmount: string | null;
  paymentDate: string | null;
  paymentMethod: PaymentMethod | null;
  externalReference: string | null;
  payerName: string | null;
  payerRelation: string | null;
  notes: string | null;
  validationStatus: 'valid' | 'invalid' | 'duplicate';
  validationErrors: string[];
  duplicateFingerprint: string | null;
}

export interface ParsedPaymentImportCsv {
  csvSha256: string;
  headers: string[];
  totalRows: number;
  validRows: number;
  invalidRows: number;
  duplicateRows: number;
  totalValidAmount: string;
  canExecute: boolean;
  rows: ParsedPaymentImportRow[];
}

function findAliasIndex(normalizedHeaders: string[], aliases: readonly string[]): number {
  for (const alias of aliases) {
    const idx = normalizedHeaders.indexOf(alias);
    if (idx !== -1) return idx;
  }
  return -1;
}

/**
 * Pure strict RFC-4180 payment CSV parser and row validator.
 * Preserves UTF-8 / Bengali Unicode text in names, references, and notes.
 * Does NOT trust any client-provided counts or totals.
 */
export function parsePaymentImportCsv(options: {
  csvContent: string;
  financialAccountId: string;
  defaultPaymentMethod: PaymentMethod;
  maxRows?: number;
  maxBytes?: number;
}): ParsedPaymentImportCsv {
  const maxBytes = options.maxBytes ?? PAYMENT_IMPORT_MAX_CSV_BYTES;
  const maxRows = options.maxRows ?? PAYMENT_IMPORT_MAX_ROWS;

  const byteLen = Buffer.byteLength(options.csvContent, 'utf8');
  if (byteLen === 0) {
    throw new AppError(400, 'EMPTY_CSV', 'Payment CSV file is empty.');
  }
  if (byteLen > maxBytes) {
    throw new AppError(
      400,
      'CSV_TOO_LARGE',
      `Payment CSV content exceeds the maximum allowed ${Math.floor(maxBytes / (1024 * 1024))} MB limit.`,
    );
  }
  if (options.csvContent.includes('\0')) {
    throw new AppError(400, 'INVALID_FILE_SIGNATURE', 'CSV content contains invalid null bytes.');
  }

  const text = options.csvContent.startsWith('\uFEFF')
    ? options.csvContent.slice(1)
    : options.csvContent;

  const csvSha256 = computeReconSha256Hex(text);
  const rawRows = parseRfc4180Csv(text);
  if (rawRows.length < 2) {
    throw new AppError(
      400,
      'INVALID_CSV',
      'Payment CSV must contain a header row and at least one payment row.',
    );
  }

  const dataRowCount = rawRows.length - 1;
  if (dataRowCount > maxRows) {
    throw new AppError(
      400,
      'CSV_TOO_MANY_ROWS',
      `Payment CSV exceeds the maximum allowed ${maxRows} data rows.`,
    );
  }

  const rawHeaders = rawRows[0]!.map((h) => sanitizeStatementTextCell(h));
  if (rawHeaders.some((h) => h.length === 0)) {
    throw new AppError(400, 'INVALID_CSV_HEADER', 'Payment CSV contains an empty header column.');
  }

  const normalizedHeaders = rawHeaders.map(normalizeHeader);
  const seenHeaders = new Set<string>();
  const duplicateHeaders: string[] = [];
  for (let i = 0; i < normalizedHeaders.length; i++) {
    const key = normalizedHeaders[i] || rawHeaders[i]!.toLowerCase();
    if (seenHeaders.has(key)) {
      duplicateHeaders.push(rawHeaders[i]!);
    }
    seenHeaders.add(key);
  }
  if (duplicateHeaders.length > 0) {
    throw new AppError(
      400,
      'DUPLICATE_CSV_HEADERS',
      `Payment CSV contains duplicate header column(s): ${[...new Set(duplicateHeaders)].join(', ')}.`,
    );
  }

  const idxStudent = findAliasIndex(normalizedHeaders, HEADER_ALIASES.studentIdentifier);
  const idxAmount = findAliasIndex(normalizedHeaders, HEADER_ALIASES.amount);
  const idxDate = findAliasIndex(normalizedHeaders, HEADER_ALIASES.paymentDate);
  const idxRef = findAliasIndex(normalizedHeaders, HEADER_ALIASES.externalReference);
  const idxMethod = findAliasIndex(normalizedHeaders, HEADER_ALIASES.paymentMethod);
  const idxPayerName = findAliasIndex(normalizedHeaders, HEADER_ALIASES.payerName);
  const idxPayerRelation = findAliasIndex(normalizedHeaders, HEADER_ALIASES.payerRelation);
  const idxNotes = findAliasIndex(normalizedHeaders, HEADER_ALIASES.notes);

  const missingColumns: string[] = [];
  if (idxStudent === -1) missingColumns.push('student_identifier (or student_code / admission_number)');
  if (idxAmount === -1) missingColumns.push('amount (or payment_amount)');
  if (idxDate === -1) missingColumns.push('payment_date (or date)');

  if (missingColumns.length > 0) {
    throw new AppError(
      400,
      'MISSING_REQUIRED_COLUMNS',
      `Payment CSV is missing required column(s): ${missingColumns.join(', ')}.`,
    );
  }

  const expectedColCount = rawHeaders.length;
  const seenFingerprints = new Map<string, number>();
  const rows: ParsedPaymentImportRow[] = [];
  let validCount = 0;
  let invalidCount = 0;
  let duplicateCount = 0;
  let totalValidMinor = 0n;

  for (let i = 1; i < rawRows.length; i++) {
    const rowCells = rawRows[i]!;
    const rowNumber = i + 1;
    const errors: string[] = [];

    const rawData: Record<string, string> = {};
    for (let c = 0; c < Math.max(expectedColCount, rowCells.length); c++) {
      const headerKey = rawHeaders[c] ?? `column_${c + 1}`;
      rawData[headerKey] = sanitizeStatementTextCell(rowCells[c] ?? '');
    }

    if (rowCells.length !== expectedColCount) {
      errors.push(
        `Malformed row: expected ${expectedColCount} column(s), found ${rowCells.length}.`,
      );
    }

    const rawStudent = sanitizeStatementTextCell(rowCells[idxStudent] ?? '');
    const rawAmount = sanitizeStatementTextCell(rowCells[idxAmount] ?? '');
    const rawDate = sanitizeStatementTextCell(rowCells[idxDate] ?? '');
    const rawRef = idxRef !== -1 ? sanitizeStatementTextCell(rowCells[idxRef] ?? '') : '';
    const rawMethod = idxMethod !== -1 ? sanitizeStatementTextCell(rowCells[idxMethod] ?? '') : '';
    const rawPayerName = idxPayerName !== -1 ? sanitizeStatementTextCell(rowCells[idxPayerName] ?? '') : '';
    const rawPayerRel = idxPayerRelation !== -1 ? sanitizeStatementTextCell(rowCells[idxPayerRelation] ?? '') : '';
    const rawNotes = idxNotes !== -1 ? sanitizeStatementTextCell(rowCells[idxNotes] ?? '') : '';

    const studentIdentifier = rawStudent || null;
    if (!studentIdentifier) {
      errors.push('Student identifier is required.');
    } else if (studentIdentifier.length > 100) {
      errors.push('Student identifier must be 100 characters or fewer.');
    }

    const paymentAmount = parsePositiveMoneyStrict(rawAmount);
    if (!paymentAmount) {
      errors.push('Amount must be a positive number with at most 2 decimal places.');
    }

    const paymentDate = parseStatementDateStrict(rawDate);
    if (!paymentDate) {
      errors.push('Payment date must be a valid calendar date (YYYY-MM-DD or DD/MM/YYYY).');
    }

    let paymentMethod: PaymentMethod | null = options.defaultPaymentMethod;
    if (rawMethod) {
      const normMethod = rawMethod.toLowerCase().replace(/\s+/g, '_');
      if (!VALID_PAYMENT_METHOD_SET.has(normMethod)) {
        errors.push(`Invalid payment method '${rawMethod}'.`);
        paymentMethod = null;
      } else {
        paymentMethod = normMethod as PaymentMethod;
      }
    }

    if (rawRef.length > 120) {
      errors.push('External reference must be 120 characters or fewer.');
    }
    if (rawPayerName.length > 160) {
      errors.push('Payer name must be 160 characters or fewer.');
    }
    if (rawPayerRel.length > 80) {
      errors.push('Payer relation must be 80 characters or fewer.');
    }
    if (rawNotes.length > 500) {
      errors.push('Notes must be 500 characters or fewer.');
    }

    let duplicateFingerprint: string | null = null;
    let validationStatus: 'valid' | 'invalid' | 'duplicate' = 'valid';

    if (errors.length > 0) {
      validationStatus = 'invalid';
      invalidCount += 1;
    } else {
      duplicateFingerprint = computePaymentImportFingerprint({
        financialAccountId: options.financialAccountId,
        externalReference: rawRef || null,
        studentIdentifier,
        paymentAmount,
        paymentDate,
      });

      const firstSeenRow = seenFingerprints.get(duplicateFingerprint);
      if (firstSeenRow !== undefined) {
        validationStatus = 'duplicate';
        errors.push(
          rawRef
            ? `Duplicate external reference '${rawRef}' matches row ${firstSeenRow} in this file.`
            : `Potential duplicate payment (same student, amount, and date) matches row ${firstSeenRow} in this file.`,
        );
        duplicateCount += 1;
      } else {
        seenFingerprints.set(duplicateFingerprint, rowNumber);
        validCount += 1;
        totalValidMinor += toMinorUnits(paymentAmount!);
      }
    }

    rows.push({
      rowNumber,
      rawData,
      studentIdentifier,
      paymentAmount,
      paymentDate,
      paymentMethod,
      externalReference: rawRef || null,
      payerName: rawPayerName || null,
      payerRelation: rawPayerRel || null,
      notes: rawNotes || null,
      validationStatus,
      validationErrors: errors,
      duplicateFingerprint,
    });
  }

  return {
    csvSha256,
    headers: rawHeaders,
    totalRows: dataRowCount,
    validRows: validCount,
    invalidRows: invalidCount,
    duplicateRows: duplicateCount,
    totalValidAmount: fromMinorUnits(totalValidMinor),
    canExecute: invalidCount === 0 && duplicateCount === 0 && validCount > 0,
    rows,
  };
}

/**
 * Pure all-or-nothing execution readiness check.
 * Never skips invalid or duplicate rows.
 */
export function evaluateBatchExecutionReadiness(params: {
  status: string;
  totalRows: number;
  validRows: number;
  invalidRows: number;
  duplicateRows: number;
}): { canExecute: boolean; blockers: string[] } {
  const blockers: string[] = [];
  if (params.status === 'executed') blockers.push('Batch has already been executed.');
  else if (params.status === 'cancelled') blockers.push('Batch has been cancelled.');
  else if (params.status === 'failed') blockers.push('Batch previously failed execution and must be re-uploaded.');
  else if (params.status !== 'previewed') blockers.push(`Batch status '${params.status}' is not executable.`);

  if (params.totalRows <= 0 || params.validRows <= 0) {
    blockers.push('Batch contains no valid payment rows.');
  }
  if (params.invalidRows > 0) {
    blockers.push(`${params.invalidRows} invalid row(s) block all-or-nothing execution.`);
  }
  if (params.duplicateRows > 0) {
    blockers.push(`${params.duplicateRows} duplicate row(s) block all-or-nothing execution.`);
  }
  return { canExecute: blockers.length === 0, blockers };
}

export interface ExistingPaymentReferenceSnapshot {
  paymentId: string;
  receiptNumber: string;
  financialAccountId: string;
  studentId: string;
  amount: string;
  paymentDate: string;
}

/**
 * Pure conflict analyzer comparing an incoming CSV row against an existing non-reversed payment
 * sharing the same normalized external reference.
 * Flags exact duplicates vs conflicting student, amount, date, or financial account data.
 */
export function describeExistingPaymentReferenceConflict(params: {
  externalReference: string;
  incomingFinancialAccountId: string;
  incomingStudentId: string | null;
  incomingAmount: string | null;
  incomingPaymentDate: string | null;
  existing: ExistingPaymentReferenceSnapshot;
}): { isSameAccount: boolean; conflictFields: string[]; message: string } {
  const conflictFields: string[] = [];
  const isSameAccount = params.existing.financialAccountId === params.incomingFinancialAccountId;
  if (!isSameAccount) conflictFields.push('financial_account');
  if (params.incomingStudentId && params.existing.studentId !== params.incomingStudentId) {
    conflictFields.push('student');
  }
  if (params.incomingAmount) {
    try {
      if (toMinorUnits(params.existing.amount) !== toMinorUnits(params.incomingAmount)) {
        conflictFields.push('amount');
      }
    } catch {
      conflictFields.push('amount');
    }
  }
  if (params.incomingPaymentDate && params.existing.paymentDate !== params.incomingPaymentDate) {
    conflictFields.push('payment_date');
  }

  if (isSameAccount) {
    const suffix =
      conflictFields.length > 0
        ? ` Conflicting field(s): ${conflictFields.join(', ')}.`
        : '';
    return {
      isSameAccount: true,
      conflictFields,
      message: `External reference '${params.externalReference}' already exists on payment receipt ${params.existing.receiptNumber}.${suffix}`,
    };
  }

  const suffix =
    conflictFields.length > 0
      ? ` Conflicting field(s): ${conflictFields.join(', ')}.`
      : '';
  return {
    isSameAccount: false,
    conflictFields,
    message: `External reference '${params.externalReference}' already exists on another financial account (receipt ${params.existing.receiptNumber}).${suffix}`,
  };
}

export interface ImportRowSummaryInput {
  rowNumber: number;
  studentIdentifier: string | null;
  resolvedStudentCode: string | null;
  externalReference: string | null;
  paymentAmount: string | null;
  paymentDate: string | null;
  validationStatus: 'valid' | 'invalid' | 'duplicate';
  validationErrors: string[];
  processingStatus: 'pending' | 'committed' | 'rolled_back' | 'skipped_blocked';
  paymentId: string | null;
  receiptNumber: string | null;
}

export interface ImportBatchResultSummary {
  committedCount: number;
  rolledBackCount: number;
  skippedBlockedCount: number;
  pendingCount: number;
  successfulPaymentReferences: Array<{
    rowNumber: number;
    paymentId: string;
    receiptNumber: string | null;
    externalReference: string | null;
    studentCode: string | null;
    amount: string | null;
    paymentDate: string | null;
  }>;
  failedRowReferences: Array<{
    rowNumber: number;
    studentIdentifier: string | null;
    externalReference: string | null;
    validationStatus: 'valid' | 'invalid' | 'duplicate';
    processingStatus: 'pending' | 'committed' | 'rolled_back' | 'skipped_blocked';
    errors: string[];
  }>;
  errorSummaries: Array<{ message: string; count: number }>;
}

/**
 * Pure deterministic summary builder for batch details & processing results endpoints.
 * Ensures a rolled-back or failed batch never reports committed payments.
 */
export function buildImportBatchResultSummary(
  batchStatus: string,
  rows: ReadonlyArray<ImportRowSummaryInput>,
): ImportBatchResultSummary {
  let committedCount = 0;
  let rolledBackCount = 0;
  let skippedBlockedCount = 0;
  let pendingCount = 0;
  const successfulPaymentReferences: ImportBatchResultSummary['successfulPaymentReferences'] = [];
  const failedRowReferences: ImportBatchResultSummary['failedRowReferences'] = [];
  const errorCounts = new Map<string, number>();

  for (const row of rows) {
    if (row.processingStatus === 'committed' && batchStatus === 'executed' && row.paymentId) {
      committedCount += 1;
      successfulPaymentReferences.push({
        rowNumber: row.rowNumber,
        paymentId: row.paymentId,
        receiptNumber: row.receiptNumber,
        externalReference: row.externalReference,
        studentCode: row.resolvedStudentCode,
        amount: row.paymentAmount,
        paymentDate: row.paymentDate,
      });
    } else if (row.processingStatus === 'rolled_back') {
      rolledBackCount += 1;
      failedRowReferences.push({
        rowNumber: row.rowNumber,
        studentIdentifier: row.studentIdentifier,
        externalReference: row.externalReference,
        validationStatus: row.validationStatus,
        processingStatus: row.processingStatus,
        errors: row.validationErrors,
      });
    } else if (row.processingStatus === 'skipped_blocked') {
      skippedBlockedCount += 1;
      if (row.validationStatus !== 'valid' || row.validationErrors.length > 0) {
        failedRowReferences.push({
          rowNumber: row.rowNumber,
          studentIdentifier: row.studentIdentifier,
          externalReference: row.externalReference,
          validationStatus: row.validationStatus,
          processingStatus: row.processingStatus,
          errors: row.validationErrors,
        });
      }
    } else {
      pendingCount += 1;
      if (row.validationStatus !== 'valid' || row.validationErrors.length > 0) {
        failedRowReferences.push({
          rowNumber: row.rowNumber,
          studentIdentifier: row.studentIdentifier,
          externalReference: row.externalReference,
          validationStatus: row.validationStatus,
          processingStatus: row.processingStatus,
          errors: row.validationErrors,
        });
      }
    }

    for (const msg of row.validationErrors) {
      errorCounts.set(msg, (errorCounts.get(msg) ?? 0) + 1);
    }
  }

  const errorSummaries = [...errorCounts.entries()]
    .map(([message, count]) => ({ message, count }))
    .sort((a, b) => b.count - a.count || a.message.localeCompare(b.message))
    .slice(0, 50);

  return {
    committedCount,
    rolledBackCount,
    skippedBlockedCount,
    pendingCount,
    successfulPaymentReferences,
    failedRowReferences,
    errorSummaries,
  };
}

/**
 * Maps unexpected PostgreSQL or runtime errors during batch execution to safe,
 * sanitized AppError instances without exposing SQL text or stack traces.
 */
export function mapPaymentImportExecutionError(err: unknown): AppError {
  if (err instanceof AppError) {
    return err;
  }
  const pgErr = err as { code?: string };
  switch (pgErr?.code) {
    case '23505':
      return new AppError(
        409,
        'DUPLICATE_CONFLICT',
        'A conflicting payment or external reference already exists. All changes were rolled back.',
      );
    case '23503':
      return new AppError(
        400,
        'REFERENCE_CONFLICT',
        'A referenced student, account, or ledger record is no longer available. All changes were rolled back.',
      );
    case '23514':
      return new AppError(
        400,
        'CHECK_VIOLATION',
        'One or more payment values violate database integrity constraints. All changes were rolled back.',
      );
    case '22P02':
      return new AppError(
        400,
        'INVALID_SYNTAX',
        'Invalid identifier or numeric value encountered during processing. All changes were rolled back.',
      );
    case '40001':
    case '40P01':
      return new AppError(
        409,
        'CONCURRENCY_CONFLICT',
        'A concurrent transaction conflicted with this batch execution. All changes were rolled back; please retry.',
      );
    case '55000':
      return new AppError(
        409,
        'IMMUTABILITY_VIOLATION',
        'This batch or linked financial record is locked and cannot be modified. All changes were rolled back.',
      );
    case '42P01':
      return new AppError(
        503,
        'SCHEMA_NOT_READY',
        'Database schema is not migrated yet. Run database migrations before importing payments.',
      );
    default:
      return new AppError(
        500,
        'IMPORT_EXECUTION_FAILED',
        'Batch payment import failed unexpectedly and all financial changes were rolled back.',
      );
  }
}

