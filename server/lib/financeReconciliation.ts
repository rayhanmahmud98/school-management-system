import crypto from 'node:crypto';
import type {
  AccountType,
  ReconciliationAdjustmentDirection,
  ReconciliationAdjustmentType,
  ReconciliationSessionStatus,
} from '../../shared/schemas/finance.ts';
import { AppError } from './errors.ts';
import type { JournalLineCandidate } from './financeAccounting.ts';
import { fromMinorUnits, toMinorUnits } from './money.ts';
import {
  ALLOWED_DOCUMENT_MIMES,
  decodeBase64Strict,
  detectMimeFromMagicBytes,
  sanitizeDownloadFilename,
  validateUploadedFile,
} from './uploadValidation.ts';

export const RECON_MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024; // 8 MB
export const RECON_MAX_CSV_BYTES = 2 * 1024 * 1024; // 2 MB
export const RECON_MAX_CSV_ROWS = 5000;

export const STAGE6E_RECON_PERMISSIONS = [
  'finance.reconciliation.read',
  'finance.reconciliation.create',
  'finance.reconciliation.import',
  'finance.reconciliation.match',
  'finance.reconciliation.submit',
  'finance.reconciliation.approve',
  'finance.reconciliation.adjust',
  'finance.reconciliation.complete',
  'finance.reconciliation.reopen',
] as const;

export type Stage6ePermission = (typeof STAGE6E_RECON_PERMISSIONS)[number];

/**
 * Exact granular Stage 6E reconciliation permission check.
 * - student and parent accounts are unconditionally denied.
 * - admin retains full permission (maker/checker non-self-approval is enforced separately).
 * - NO silent fallback permissions (e.g., finance.manage never grants approve, complete, or reopen).
 */
export function hasStage6ePermission(
  role: string,
  permissions: ReadonlyArray<string>,
  required: Stage6ePermission,
): boolean {
  if (role === 'student' || role === 'parent') {
    return false;
  }
  if (role === 'admin') {
    return true;
  }
  return permissions.includes(required);
}

export function formatReconciliationNumber(year: string, seq: number): string {
  return `REC-${year}-${String(seq).padStart(6, '0')}`;
}

export function computeReconSha256Hex(input: Buffer | string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

export function normalizeStatementText(value: string | null | undefined): string {
  if (!value) return '';
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

/**
 * Deterministic duplicate fingerprint for statement lines.
 * Includes occurrenceIndex so genuine repeated bank lines (same date/amount/description/ref)
 * inside a single statement remain distinct while accidental re-imports match cleanly.
 */
export function computeStatementItemFingerprint(params: {
  sessionId: string;
  statementDate: string;
  signedAmount: string;
  description: string;
  externalReference: string | null | undefined;
  occurrenceIndex: number;
}): string {
  const canonical = [
    params.sessionId.toLowerCase(),
    params.statementDate.trim(),
    fromMinorUnits(toMinorUnits(params.signedAmount)),
    normalizeStatementText(params.description),
    normalizeStatementText(params.externalReference),
    String(Math.max(1, Math.trunc(params.occurrenceIndex))),
  ].join('|');
  return computeReconSha256Hex(canonical);
}

export function buildFingerprintBaseKey(params: {
  statementDate: string;
  signedAmount: string;
  description: string;
  externalReference: string | null | undefined;
}): string {
  return [
    params.statementDate.trim(),
    fromMinorUnits(toMinorUnits(params.signedAmount)),
    normalizeStatementText(params.description),
    normalizeStatementText(params.externalReference),
  ].join('|');
}

// =============================================================================
// SESSION LIFECYCLE GUARDS
// =============================================================================

export function canEditReconciliationSession(status: ReconciliationSessionStatus): boolean {
  return status === 'draft' || status === 'reopened';
}

export function assertReconciliationSessionEditable(
  status: ReconciliationSessionStatus,
  action: string,
): void {
  if (!canEditReconciliationSession(status)) {
    throw new AppError(
      409,
      'RECON_SESSION_LOCKED',
      `Cannot ${action} while reconciliation session is in status '${status}'.`,
    );
  }
}

const VALID_SESSION_TRANSITIONS: Record<
  ReconciliationSessionStatus,
  ReadonlySet<ReconciliationSessionStatus>
> = {
  draft: new Set(['draft', 'in_review', 'cancelled']),
  in_review: new Set(['in_review', 'approved', 'draft', 'cancelled']),
  approved: new Set(['approved', 'completed', 'draft']),
  completed: new Set(['reopened']),
  reopened: new Set(['reopened', 'in_review', 'cancelled']),
  cancelled: new Set([]),
};

export function assertReconciliationSessionTransition(
  fromStatus: ReconciliationSessionStatus,
  toStatus: ReconciliationSessionStatus,
): void {
  const allowed = VALID_SESSION_TRANSITIONS[fromStatus];
  if (!allowed || !allowed.has(toStatus)) {
    throw new AppError(
      409,
      'INVALID_RECON_STATUS_TRANSITION',
      `Reconciliation session cannot transition from '${fromStatus}' to '${toStatus}'.`,
    );
  }
}

// =============================================================================
// STATEMENT ATTACHMENT VALIDATION (PDF, JPEG, PNG, WEBP, SAFE CSV)
// =============================================================================

const DANGEROUS_TEXT_MARKUP_RE = /<\s*(?:!doctype|html|script|svg|iframe|object|embed|\?xml)\b/i;

export function assertSafeCsvBytes(bytes: Buffer, safeFilename: string): void {
  if (!safeFilename.toLowerCase().endsWith('.csv')) {
    throw new AppError(
      400,
      'INVALID_FILE_EXTENSION',
      'Statement CSV file must use the .csv extension.',
    );
  }
  if (bytes.includes(0x00)) {
    throw new AppError(
      400,
      'INVALID_FILE_SIGNATURE',
      'Statement CSV contains binary null bytes and was rejected.',
    );
  }
  if (detectMimeFromMagicBytes(bytes) !== null) {
    throw new AppError(
      400,
      'FILE_TYPE_MISMATCH',
      'Statement CSV content signature matches a binary document rather than CSV text.',
    );
  }
  // Reject ZIP/OLE/EXE signatures commonly disguised as CSV.
  if (
    bytes.length >= 2 &&
    ((bytes[0] === 0x50 && bytes[1] === 0x4b) || (bytes[0] === 0x4d && bytes[1] === 0x5a))
  ) {
    throw new AppError(
      400,
      'INVALID_FILE_SIGNATURE',
      'Statement CSV content matches an executable or archive format.',
    );
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new AppError(
      400,
      'INVALID_FILE_ENCODING',
      'Statement CSV must be valid UTF-8 text.',
    );
  }
  if (text.trim().length === 0) {
    throw new AppError(400, 'INVALID_FILE', 'Statement CSV file is empty.');
  }
  if (DANGEROUS_TEXT_MARKUP_RE.test(text.slice(0, 8192)) || /<\s*script\b/i.test(text)) {
    throw new AppError(
      400,
      'UNSAFE_CSV_CONTENT',
      'Statement CSV content contains disallowed HTML, XML, or script markup.',
    );
  }
}

export function validateReconciliationAttachment(options: {
  contentBase64: string;
  declaredMimeType: string;
  originalFilename: string;
  maxBytes?: number;
}): {
  bytes: Buffer;
  mimeType: string;
  safeFilename: string;
  checksumSha256: string;
} {
  const maxBytes = options.maxBytes ?? RECON_MAX_ATTACHMENT_BYTES;
  const declared = options.declaredMimeType;

  if (declared === 'text/csv' || declared === 'application/csv') {
    const bytes = decodeBase64Strict(options.contentBase64);
    if (bytes.length > maxBytes) {
      const mb = Math.floor(maxBytes / (1024 * 1024));
      throw new AppError(
        400,
        'FILE_TOO_LARGE',
        `Statement attachment must be ${mb} MB or smaller.`,
      );
    }
    const safeFilename = sanitizeDownloadFilename(options.originalFilename);
    assertSafeCsvBytes(bytes, safeFilename);
    return {
      bytes,
      mimeType: declared,
      safeFilename,
      checksumSha256: computeReconSha256Hex(bytes),
    };
  }

  const validated = validateUploadedFile({
    contentBase64: options.contentBase64,
    declaredMimeType: declared,
    maxBytes,
    allowedMimes: ALLOWED_DOCUMENT_MIMES,
    originalFilename: options.originalFilename,
    label: 'Statement attachment',
  });

  return {
    bytes: validated.bytes,
    mimeType: validated.mimeType,
    safeFilename: validated.safeFilename ?? sanitizeDownloadFilename(options.originalFilename),
    checksumSha256: computeReconSha256Hex(validated.bytes),
  };
}

// =============================================================================
// STRICT RFC-4180 CSV PARSER & DRY-RUN VALIDATOR
// =============================================================================

export interface CsvColumnMapping {
  date?: string;
  description?: string;
  amount?: string;
  debit?: string;
  credit?: string;
  externalReference?: string;
  runningBalance?: string;
}

export interface ParsedStatementRow {
  rowNumber: number;
  statementDate: string;
  description: string;
  externalReference: string | null;
  signedAmount: string;
  runningBalance: string | null;
  occurrenceIndex: number;
  fingerprintBaseKey: string;
  duplicateFingerprint: string | null;
  rawSource: Record<string, string>;
}

export interface CsvRowError {
  rowNumber: number;
  field: string;
  message: string;
}

export interface ParsedBankStatementCsv {
  csvSha256: string;
  headers: string[];
  resolvedMapping: {
    date: string;
    description: string;
    amount: string | null;
    debit: string | null;
    credit: string | null;
    externalReference: string | null;
    runningBalance: string | null;
  };
  totalDataRows: number;
  validRows: ParsedStatementRow[];
  rowErrors: CsvRowError[];
}

export function normalizeHeader(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

export function parseRfc4180Csv(rawText: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  let i = 0;

  while (i < rawText.length) {
    const ch = rawText[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (rawText[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += ch;
      i += 1;
      continue;
    }

    if (ch === '"') {
      if (field.length > 0) {
        throw new AppError(
          400,
          'MALFORMED_CSV',
          `Unexpected quote inside unquoted CSV field near row ${rows.length + 1}.`,
        );
      }
      inQuotes = true;
      i += 1;
      continue;
    }

    if (ch === ',') {
      row.push(field);
      field = '';
      i += 1;
      continue;
    }

    if (ch === '\r') {
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
      if (rawText[i + 1] === '\n') {
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }

    if (ch === '\n') {
      row.push(field);
      field = '';
      rows.push(row);
      row = [];
      i += 1;
      continue;
    }

    field += ch;
    i += 1;
  }

  if (inQuotes) {
    throw new AppError(400, 'MALFORMED_CSV', 'CSV file contains an unclosed quoted field.');
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  // Drop completely empty trailing lines.
  return rows.filter((r) => r.some((cell) => cell.trim().length > 0));
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1 || day > 31) {
    return false;
  }
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

export function parseStatementDateStrict(raw: string): string | null {
  const s = raw.trim();
  if (!s) return null;

  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    return isValidCalendarDate(y, m, d) ? s : null;
  }

  // Support DD/MM/YYYY or DD-MM-YYYY explicitly (day-first standard in Bangladesh/South Asia).
  const dmyMatch = /^(\d{2})[/-](\d{2})[/-](\d{4})$/.exec(s);
  if (dmyMatch) {
    const d = Number(dmyMatch[1]);
    const m = Number(dmyMatch[2]);
    const y = Number(dmyMatch[3]);
    if (!isValidCalendarDate(y, m, d)) return null;
    return `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  return null;
}

export function parseSignedMoneyToMinorStrict(raw: string): bigint | null {
  const cleaned = raw.trim().replace(/\s+/g, '');
  if (!cleaned) return null;

  // Allow optional surrounding parentheses for accounting negatives e.g. (1,250.00).
  let negative = false;
  let body = cleaned;
  if (/^\(.+\)$/.test(body)) {
    negative = true;
    body = body.slice(1, -1).trim();
  } else if (body.startsWith('-')) {
    negative = true;
    body = body.slice(1);
  } else if (body.startsWith('+')) {
    body = body.slice(1);
  }

  // Reject anything except digits, properly placed commas (3-digit groups), and max 2 decimal places.
  if (!/^(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?$/.test(body)) {
    return null;
  }

  const normalized = body.replace(/,/g, '');
  const signed = negative ? `-${normalized}` : normalized;
  return toMinorUnits(signed);
}

function findHeaderIndex(
  normalizedHeaders: string[],
  rawHeaders: string[],
  override: string | undefined,
  candidates: readonly string[],
): number {
  if (override) {
    const targetNorm = normalizeHeader(override);
    const exactIdx = rawHeaders.findIndex((h) => h.trim() === override.trim());
    if (exactIdx !== -1) return exactIdx;
    return normalizedHeaders.findIndex((h) => h === targetNorm);
  }
  for (const candidate of candidates) {
    const idx = normalizedHeaders.indexOf(candidate);
    if (idx !== -1) return idx;
  }
  return -1;
}

export function sanitizeStatementTextCell(raw: string): string {
  // Strip ASCII control characters except standard space.
  return raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
}

export function parseBankStatementCsv(options: {
  csvContent: string;
  sessionId?: string;
  periodStartDate?: string;
  periodEndDate?: string;
  columnMapping?: CsvColumnMapping;
  existingOccurrenceCounts?: ReadonlyMap<string, number>;
}): ParsedBankStatementCsv {
  const byteLen = Buffer.byteLength(options.csvContent, 'utf8');
  if (byteLen === 0) {
    throw new AppError(400, 'EMPTY_CSV', 'CSV statement content is empty.');
  }
  if (byteLen > RECON_MAX_CSV_BYTES) {
    throw new AppError(400, 'CSV_TOO_LARGE', 'CSV statement content must be 2 MB or smaller.');
  }
  if (options.csvContent.includes('\0')) {
    throw new AppError(400, 'INVALID_FILE_SIGNATURE', 'CSV content contains invalid null bytes.');
  }
  if (
    DANGEROUS_TEXT_MARKUP_RE.test(options.csvContent.slice(0, 8192)) ||
    /<\s*script\b/i.test(options.csvContent)
  ) {
    throw new AppError(
      400,
      'UNSAFE_CSV_CONTENT',
      'CSV content contains disallowed HTML, XML, or script markup.',
    );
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
      'CSV statement must contain a header row and at least one transaction row.',
    );
  }

  const dataRowCount = rawRows.length - 1;
  if (dataRowCount > RECON_MAX_CSV_ROWS) {
    throw new AppError(
      400,
      'CSV_TOO_MANY_ROWS',
      `CSV statement exceeds the maximum allowed ${RECON_MAX_CSV_ROWS} transaction rows.`,
    );
  }

  const rawHeaders = rawRows[0]!.map((h) => sanitizeStatementTextCell(h));
  const normalizedHeaders = rawHeaders.map(normalizeHeader);
  const mapping = options.columnMapping ?? {};

  const dateIdx = findHeaderIndex(normalizedHeaders, rawHeaders, mapping.date, [
    'date',
    'statement_date',
    'transaction_date',
    'txn_date',
    'value_date',
    'posting_date',
  ]);
  const descIdx = findHeaderIndex(normalizedHeaders, rawHeaders, mapping.description, [
    'description',
    'narration',
    'particulars',
    'memo',
    'details',
  ]);
  const amountIdx = findHeaderIndex(normalizedHeaders, rawHeaders, mapping.amount, [
    'amount',
    'signed_amount',
    'txn_amount',
    'transaction_amount',
  ]);
  const debitIdx = findHeaderIndex(normalizedHeaders, rawHeaders, mapping.debit, [
    'debit',
    'withdrawal',
    'dr',
    'debit_amount',
  ]);
  const creditIdx = findHeaderIndex(normalizedHeaders, rawHeaders, mapping.credit, [
    'credit',
    'deposit',
    'cr',
    'credit_amount',
  ]);
  const refIdx = findHeaderIndex(normalizedHeaders, rawHeaders, mapping.externalReference, [
    'external_reference',
    'reference',
    'ref',
    'cheque_no',
    'txn_id',
    'utr',
    'transaction_id',
  ]);
  const balIdx = findHeaderIndex(normalizedHeaders, rawHeaders, mapping.runningBalance, [
    'running_balance',
    'balance',
    'closing_balance',
  ]);

  if (dateIdx === -1) {
    throw new AppError(400, 'CSV_MISSING_COLUMN', 'CSV header is missing a required date column.');
  }
  if (descIdx === -1) {
    throw new AppError(
      400,
      'CSV_MISSING_COLUMN',
      'CSV header is missing a required description/narration column.',
    );
  }
  if (amountIdx === -1 && debitIdx === -1 && creditIdx === -1) {
    throw new AppError(
      400,
      'CSV_MISSING_COLUMN',
      'CSV header must include either a signed amount column or debit/credit columns.',
    );
  }

  const occurrenceTracker = new Map<string, number>();
  if (options.existingOccurrenceCounts) {
    for (const [k, v] of options.existingOccurrenceCounts.entries()) {
      occurrenceTracker.set(k, v);
    }
  }

  const validRows: ParsedStatementRow[] = [];
  const rowErrors: CsvRowError[] = [];

  for (let idx = 1; idx < rawRows.length; idx += 1) {
    const rowNumber = idx; // 1-based transaction row index
    const cells = rawRows[idx]!;
    const rawSource: Record<string, string> = {};
    for (let c = 0; c < rawHeaders.length; c += 1) {
      const key = rawHeaders[c] || `col_${c + 1}`;
      rawSource[key] = cells[c]?.trim() ?? '';
    }

    const rawDate = cells[dateIdx] ?? '';
    const statementDate = parseStatementDateStrict(rawDate);
    if (!statementDate) {
      rowErrors.push({
        rowNumber,
        field: 'date',
        message: `Invalid date '${rawDate.trim()}'. Use YYYY-MM-DD or DD/MM/YYYY.`,
      });
      continue;
    }

    if (
      (options.periodStartDate && statementDate < options.periodStartDate) ||
      (options.periodEndDate && statementDate > options.periodEndDate)
    ) {
      rowErrors.push({
        rowNumber,
        field: 'date',
        message: `Date ${statementDate} falls outside the session period (${options.periodStartDate ?? ''} to ${options.periodEndDate ?? ''}).`,
      });
      continue;
    }

    const description = sanitizeStatementTextCell(cells[descIdx] ?? '');
    if (description.length === 0) {
      rowErrors.push({
        rowNumber,
        field: 'description',
        message: 'Description is required.',
      });
      continue;
    }
    if (description.length > 500) {
      rowErrors.push({
        rowNumber,
        field: 'description',
        message: 'Description exceeds maximum length of 500 characters.',
      });
      continue;
    }

    let signedMinor: bigint | null = null;
    if (amountIdx !== -1) {
      const rawAmt = cells[amountIdx] ?? '';
      signedMinor = parseSignedMoneyToMinorStrict(rawAmt);
      if (signedMinor === null) {
        rowErrors.push({
          rowNumber,
          field: 'amount',
          message: `Invalid monetary amount '${rawAmt.trim()}'.`,
        });
        continue;
      }
    } else {
      const rawDebit = debitIdx !== -1 ? (cells[debitIdx] ?? '').trim() : '';
      const rawCredit = creditIdx !== -1 ? (cells[creditIdx] ?? '').trim() : '';
      const debitMinor = rawDebit ? parseSignedMoneyToMinorStrict(rawDebit) : 0n;
      const creditMinor = rawCredit ? parseSignedMoneyToMinorStrict(rawCredit) : 0n;

      if (debitMinor === null) {
        rowErrors.push({
          rowNumber,
          field: 'debit',
          message: `Invalid debit amount '${rawDebit}'.`,
        });
        continue;
      }
      if (creditMinor === null) {
        rowErrors.push({
          rowNumber,
          field: 'credit',
          message: `Invalid credit amount '${rawCredit}'.`,
        });
        continue;
      }
      if (debitMinor < 0n || creditMinor < 0n) {
        rowErrors.push({
          rowNumber,
          field: 'amount',
          message: 'Debit and credit columns must contain non-negative amounts.',
        });
        continue;
      }
      if (debitMinor > 0n && creditMinor > 0n) {
        rowErrors.push({
          rowNumber,
          field: 'amount',
          message: 'Row cannot contain both a positive debit and a positive credit.',
        });
        continue;
      }
      signedMinor = creditMinor - debitMinor;
    }

    if (signedMinor === 0n) {
      rowErrors.push({
        rowNumber,
        field: 'amount',
        message: 'Statement transaction amount must be non-zero.',
      });
      continue;
    }

    let runningBalance: string | null = null;
    if (balIdx !== -1) {
      const rawBal = (cells[balIdx] ?? '').trim();
      if (rawBal.length > 0) {
        const balMinor = parseSignedMoneyToMinorStrict(rawBal);
        if (balMinor === null) {
          rowErrors.push({
            rowNumber,
            field: 'runningBalance',
            message: `Invalid running balance '${rawBal}'.`,
          });
          continue;
        }
        runningBalance = fromMinorUnits(balMinor);
      }
    }

    const rawRef = refIdx !== -1 ? sanitizeStatementTextCell(cells[refIdx] ?? '') : '';
    const externalReference = rawRef.length > 0 ? rawRef.slice(0, 120) : null;
    const signedAmount = fromMinorUnits(signedMinor);
    const fingerprintBaseKey = buildFingerprintBaseKey({
      statementDate,
      signedAmount,
      description,
      externalReference,
    });
    const nextOccurrence = (occurrenceTracker.get(fingerprintBaseKey) ?? 0) + 1;
    occurrenceTracker.set(fingerprintBaseKey, nextOccurrence);

    const duplicateFingerprint = options.sessionId
      ? computeStatementItemFingerprint({
          sessionId: options.sessionId,
          statementDate,
          signedAmount,
          description,
          externalReference,
          occurrenceIndex: nextOccurrence,
        })
      : null;

    validRows.push({
      rowNumber,
      statementDate,
      description,
      externalReference,
      signedAmount,
      runningBalance,
      occurrenceIndex: nextOccurrence,
      fingerprintBaseKey,
      duplicateFingerprint,
      rawSource,
    });
  }

  return {
    csvSha256,
    headers: rawHeaders,
    resolvedMapping: {
      date: rawHeaders[dateIdx]!,
      description: rawHeaders[descIdx]!,
      amount: amountIdx !== -1 ? rawHeaders[amountIdx]! : null,
      debit: debitIdx !== -1 ? rawHeaders[debitIdx]! : null,
      credit: creditIdx !== -1 ? rawHeaders[creditIdx]! : null,
      externalReference: refIdx !== -1 ? rawHeaders[refIdx]! : null,
      runningBalance: balIdx !== -1 ? rawHeaders[balIdx]! : null,
    },
    totalDataRows: dataRowCount,
    validRows,
    rowErrors,
  };
}

// =============================================================================
// MATCH CANDIDATE SCORING (ASSISTANCE ONLY — NEVER AUTO-MATCHES ON AMOUNT ALONE)
// =============================================================================

export interface MatchCandidateScore {
  exactAmount: boolean;
  exactDate: boolean;
  exactReference: boolean;
  dateDistanceDays: number;
  score: number;
  suggestedReason: string;
}

function dayNumberUtc(isoDate: string): number {
  const [y, m, d] = isoDate.split('-').map(Number);
  return Math.floor(Date.UTC(y!, (m ?? 1) - 1, d ?? 1) / 86_400_000);
}

export function scoreMatchCandidate(
  statementItem: {
    statementDate: string;
    signedAmount: string;
    externalReference: string | null;
  },
  bookTx: {
    transactionDate: string;
    amount: string;
    externalReference: string | null;
    description?: string | null;
  },
): MatchCandidateScore {
  const exactAmount = toMinorUnits(statementItem.signedAmount) === toMinorUnits(bookTx.amount);
  const dateDistanceDays = Math.abs(
    dayNumberUtc(statementItem.statementDate) - dayNumberUtc(bookTx.transactionDate),
  );
  const exactDate = dateDistanceDays === 0;

  const stmtRef = normalizeStatementText(statementItem.externalReference);
  const txRef = normalizeStatementText(bookTx.externalReference);
  const exactReference = stmtRef.length > 0 && txRef.length > 0 && stmtRef === txRef;

  let score = 0;
  const reasons: string[] = [];
  if (exactAmount) {
    score += 50;
    reasons.push('exact amount');
  }
  if (exactReference) {
    score += 35;
    reasons.push('exact reference');
  }
  if (exactDate) {
    score += 15;
    reasons.push('exact date');
  } else if (dateDistanceDays <= 3) {
    score += 8;
    reasons.push(`date within ${dateDistanceDays}d`);
  }

  return {
    exactAmount,
    exactDate,
    exactReference,
    dateDistanceDays,
    score,
    suggestedReason: reasons.length > 0 ? reasons.join(', ') : 'manual review',
  };
}

export function assertCanMatchStatementToBookTx(params: {
  sessionId: string;
  sessionStatus: ReconciliationSessionStatus;
  sessionFinancialAccountId: string;
  statementItemSessionId: string;
  statementItemSignedAmount: string;
  statementItemMatchStatus: string;
  bookTxFinancialAccountId: string;
  bookTxSignedAmount: string;
  statementHasActiveMatch: boolean;
  bookTxHasActiveMatch: boolean;
}): void {
  assertReconciliationSessionEditable(params.sessionStatus, 'match items');

  if (params.statementItemSessionId !== params.sessionId) {
    throw new AppError(
      400,
      'CROSS_SESSION_MATCH_FORBIDDEN',
      'Statement item does not belong to this reconciliation session.',
    );
  }
  if (params.bookTxFinancialAccountId !== params.sessionFinancialAccountId) {
    throw new AppError(
      400,
      'CROSS_ACCOUNT_MATCH_FORBIDDEN',
      'Book transaction belongs to a different financial account than this reconciliation session.',
    );
  }
  if (params.statementHasActiveMatch) {
    throw new AppError(
      409,
      'STATEMENT_ITEM_ALREADY_MATCHED',
      'This statement item is already actively matched. Unmatch it first before remapping.',
    );
  }
  if (params.bookTxHasActiveMatch) {
    throw new AppError(
      409,
      'BOOK_TRANSACTION_ALREADY_MATCHED',
      'This book transaction is already actively matched in a reconciliation session.',
    );
  }
  if (params.statementItemMatchStatus === 'adjusted') {
    throw new AppError(
      409,
      'STATEMENT_ITEM_ALREADY_ADJUSTED',
      'This statement item has already been resolved by a posted adjustment.',
    );
  }

  const stmtMinor = toMinorUnits(params.statementItemSignedAmount);
  const txMinor = toMinorUnits(params.bookTxSignedAmount);
  if (stmtMinor !== txMinor) {
    throw new AppError(
      400,
      'MATCH_AMOUNT_MISMATCH',
      `Statement amount (${fromMinorUnits(stmtMinor)}) does not exactly equal book transaction amount (${fromMinorUnits(txMinor)}). Record an approved adjustment for differences.`,
    );
  }
}

// =============================================================================
// AUTHORITATIVE SERVER-SIDE RECONCILIATION CALCULATION (BIGINT MINOR UNITS)
// =============================================================================

export interface ReconciliationCalculationInput {
  statementOpeningBalance: string;
  statementClosingBalance: string;
  bookOpeningBalance: string;
  bookClosingBalance: string;
  statementItems: ReadonlyArray<{
    signedAmount: string;
    matchStatus: string;
    hasActiveMatch: boolean;
  }>;
  bookTransactionsInPeriod: ReadonlyArray<{
    amount: string;
    hasActiveMatch: boolean;
    sourceType: string;
  }>;
  adjustments: ReadonlyArray<{
    signedAmount: string;
    status: string;
  }>;
}

export interface ReconciliationSummaryResult {
  statementOpeningBalance: string;
  statementClosingBalance: string;
  statementMovement: string;
  bookOpeningBalance: string;
  bookClosingBalance: string;
  bookMovement: string;
  rawClosingVariance: string;
  matchedStatementCount: number;
  matchedStatementTotal: string;
  matchedBookCount: number;
  matchedBookTotal: string;
  unmatchedStatementCount: number;
  unmatchedStatementTotal: string;
  unmatchedBookCount: number;
  unmatchedBookTotal: string;
  adjustedStatementItemCount: number;
  adjustedStatementItemTotal: string;
  timingDifferenceItemCount: number;
  timingDifferenceTotal: string;
  postedAdjustmentCount: number;
  postedAdjustmentTotal: string;
  pendingAdjustmentCount: number;
  pendingAdjustmentTotal: string;
  adjustedStatementBalance: string;
  adjustedBookBalance: string;
  unexplainedDifference: string;
  isBalanced: boolean;
  canComplete: boolean;
  completionBlockers: string[];
}

export function calculateReconciliationSummary(
  input: ReconciliationCalculationInput,
): ReconciliationSummaryResult {
  const stmtOpenMinor = toMinorUnits(input.statementOpeningBalance);
  const stmtCloseMinor = toMinorUnits(input.statementClosingBalance);
  const bookOpenMinor = toMinorUnits(input.bookOpeningBalance);
  const bookCloseMinor = toMinorUnits(input.bookClosingBalance);

  let matchedStmtCount = 0;
  let matchedStmtMinor = 0n;
  let unmatchedStmtCount = 0;
  let unmatchedStmtMinor = 0n;
  let adjustedStmtCount = 0;
  let adjustedStmtItemMinor = 0n;
  let timingDiffCount = 0;
  let timingDiffMinor = 0n;

  for (const item of input.statementItems) {
    const amt = toMinorUnits(item.signedAmount);
    if (item.hasActiveMatch || item.matchStatus === 'matched') {
      matchedStmtCount += 1;
      matchedStmtMinor += amt;
    } else if (item.matchStatus === 'adjusted') {
      adjustedStmtCount += 1;
      adjustedStmtItemMinor += amt;
    } else if (item.matchStatus === 'timing_difference') {
      timingDiffCount += 1;
      timingDiffMinor += amt;
    } else if (item.matchStatus === 'unmatched') {
      unmatchedStmtCount += 1;
      unmatchedStmtMinor += amt;
    }
  }

  let matchedBookCount = 0;
  let matchedBookMinor = 0n;
  let unmatchedBookCount = 0;
  let unmatchedBookMinor = 0n;

  for (const tx of input.bookTransactionsInPeriod) {
    const amt = toMinorUnits(tx.amount);
    if (tx.hasActiveMatch) {
      matchedBookCount += 1;
      matchedBookMinor += amt;
    } else if (tx.sourceType !== 'reconciliation_adj') {
      // Posted reconciliation adjustments are already reflected inside bookClosingBalance
      // and reconcile against statement items marked 'adjusted'.
      unmatchedBookCount += 1;
      unmatchedBookMinor += amt;
    }
  }

  let postedAdjCount = 0;
  let postedAdjMinor = 0n;
  let pendingAdjCount = 0;
  let pendingAdjMinor = 0n;

  for (const adj of input.adjustments) {
    const amt = toMinorUnits(adj.signedAmount);
    if (adj.status === 'posted') {
      postedAdjCount += 1;
      postedAdjMinor += amt;
    } else if (adj.status === 'pending_approval') {
      pendingAdjCount += 1;
      pendingAdjMinor += amt;
    }
  }

  // Standard bank reconciliation bridge:
  //   Adjusted Statement Balance = Statement Closing + Unmatched Book Transactions (deposits in transit +, outstanding cheques -)
  //   Adjusted Book Balance      = Book Closing Balance (already includes all posted reconciliation_adj transactions)
  const adjustedStmtMinor = stmtCloseMinor + unmatchedBookMinor;
  const adjustedBookMinor = bookCloseMinor;
  const unexplainedDiffMinor = adjustedStmtMinor - adjustedBookMinor;

  const completionBlockers: string[] = [];
  if (unmatchedStmtCount > 0) {
    completionBlockers.push(
      `${unmatchedStmtCount} unmatched statement item(s) remain unresolved.`,
    );
  }
  if (unmatchedBookCount > 0) {
    completionBlockers.push(
      `${unmatchedBookCount} unmatched book transaction(s) remain unresolved.`,
    );
  }
  if (timingDiffCount > 0) {
    completionBlockers.push(
      `${timingDiffCount} timing-difference item(s) remain unresolved (no exception-override permission is configured).`,
    );
  }
  if (pendingAdjCount > 0) {
    completionBlockers.push(
      `${pendingAdjCount} pending reconciliation adjustment(s) await approval.`,
    );
  }
  if (unexplainedDiffMinor !== 0n) {
    completionBlockers.push(
      `Unexplained variance of ${fromMinorUnits(unexplainedDiffMinor)} remains.`,
    );
  }

  return {
    statementOpeningBalance: fromMinorUnits(stmtOpenMinor),
    statementClosingBalance: fromMinorUnits(stmtCloseMinor),
    statementMovement: fromMinorUnits(stmtCloseMinor - stmtOpenMinor),
    bookOpeningBalance: fromMinorUnits(bookOpenMinor),
    bookClosingBalance: fromMinorUnits(bookCloseMinor),
    bookMovement: fromMinorUnits(bookCloseMinor - bookOpenMinor),
    rawClosingVariance: fromMinorUnits(stmtCloseMinor - bookCloseMinor),
    matchedStatementCount: matchedStmtCount,
    matchedStatementTotal: fromMinorUnits(matchedStmtMinor),
    matchedBookCount: matchedBookCount,
    matchedBookTotal: fromMinorUnits(matchedBookMinor),
    unmatchedStatementCount: unmatchedStmtCount,
    unmatchedStatementTotal: fromMinorUnits(unmatchedStmtMinor),
    unmatchedBookCount: unmatchedBookCount,
    unmatchedBookTotal: fromMinorUnits(unmatchedBookMinor),
    adjustedStatementItemCount: adjustedStmtCount,
    adjustedStatementItemTotal: fromMinorUnits(adjustedStmtItemMinor),
    timingDifferenceItemCount: timingDiffCount,
    timingDifferenceTotal: fromMinorUnits(timingDiffMinor),
    postedAdjustmentCount: postedAdjCount,
    postedAdjustmentTotal: fromMinorUnits(postedAdjMinor),
    pendingAdjustmentCount: pendingAdjCount,
    pendingAdjustmentTotal: fromMinorUnits(pendingAdjMinor),
    adjustedStatementBalance: fromMinorUnits(adjustedStmtMinor),
    adjustedBookBalance: fromMinorUnits(adjustedBookMinor),
    unexplainedDifference: fromMinorUnits(unexplainedDiffMinor),
    isBalanced: unexplainedDiffMinor === 0n,
    canComplete: completionBlockers.length === 0,
    completionBlockers,
  };
}

// =============================================================================
// ADJUSTMENT ACCOUNTING TREATMENT & JOURNAL LINE BUILDERS
// =============================================================================

export interface CounterpartLedgerInfo {
  id: string;
  code: string;
  name: string;
  accountType: AccountType;
  isActive: boolean;
  isControlAccount: boolean;
}

export function validateAdjustmentAccountingTreatment(params: {
  adjustmentType: ReconciliationAdjustmentType;
  direction: ReconciliationAdjustmentDirection;
  accountLedgerAccountId: string;
  counterpart: CounterpartLedgerInfo;
}): void {
  const { adjustmentType, direction, accountLedgerAccountId, counterpart } = params;

  if (!counterpart.isActive) {
    throw new AppError(
      400,
      'INACTIVE_LEDGER_ACCOUNT',
      `Counterpart ledger account ${counterpart.code} is inactive.`,
    );
  }
  if (counterpart.isControlAccount) {
    throw new AppError(
      400,
      'CONTROL_ACCOUNT_FORBIDDEN',
      `Control account ${counterpart.code} cannot be used directly for a reconciliation adjustment.`,
    );
  }
  if (counterpart.id === accountLedgerAccountId) {
    throw new AppError(
      400,
      'SAME_LEDGER_ACCOUNT',
      'Counterpart ledger account must be different from the reconciled financial account ledger.',
    );
  }

  switch (adjustmentType) {
    case 'bank_charge':
      if (direction !== 'outflow') {
        throw new AppError(400, 'INVALID_ADJUSTMENT_DIRECTION', 'Bank charge adjustments must be outflows.');
      }
      if (counterpart.accountType !== 'expense') {
        throw new AppError(
          400,
          'INVALID_COUNTERPART_ACCOUNT_TYPE',
          'Bank charge adjustments must post to an active expense ledger account.',
        );
      }
      if (counterpart.code === '5800') {
        throw new AppError(
          400,
          'VARIANCE_ACCOUNT_INAPPROPRIATE',
          'Bank charges must be posted to a dedicated bank charges expense account, not 5800 Reconciliation Variance.',
        );
      }
      break;
    case 'interest_income':
      if (direction !== 'inflow') {
        throw new AppError(400, 'INVALID_ADJUSTMENT_DIRECTION', 'Interest income adjustments must be inflows.');
      }
      if (counterpart.accountType !== 'revenue') {
        throw new AppError(
          400,
          'INVALID_COUNTERPART_ACCOUNT_TYPE',
          'Interest income adjustments must post to an active revenue ledger account.',
        );
      }
      if (counterpart.code === '5800') {
        throw new AppError(
          400,
          'VARIANCE_ACCOUNT_INAPPROPRIATE',
          'Interest income must be posted to a revenue ledger account, not 5800 Reconciliation Variance.',
        );
      }
      break;
    case 'cash_shortage':
      if (direction !== 'outflow') {
        throw new AppError(400, 'INVALID_ADJUSTMENT_DIRECTION', 'Cash shortage adjustments must be outflows.');
      }
      if (counterpart.accountType !== 'expense' && counterpart.accountType !== 'asset') {
        throw new AppError(
          400,
          'INVALID_COUNTERPART_ACCOUNT_TYPE',
          'Cash shortage adjustments must post to an expense or asset (receivable) account.',
        );
      }
      break;
    case 'cash_overage':
      if (direction !== 'inflow') {
        throw new AppError(400, 'INVALID_ADJUSTMENT_DIRECTION', 'Cash overage adjustments must be inflows.');
      }
      if (counterpart.accountType !== 'revenue' && counterpart.accountType !== 'liability') {
        throw new AppError(
          400,
          'INVALID_COUNTERPART_ACCOUNT_TYPE',
          'Cash overage adjustments must post to a revenue or liability account.',
        );
      }
      break;
    case 'opening_balance_correction':
    case 'timing_correction':
    case 'other':
      // Any active, non-control, distinct ledger account is permitted with checker approval.
      break;
  }
}

export function buildReconciliationAdjustmentJournalLines(params: {
  financialAccountId: string;
  accountLedgerAccountId: string;
  counterpartLedgerAccountId: string;
  direction: ReconciliationAdjustmentDirection;
  amount: string;
  description: string;
}): JournalLineCandidate[] {
  const minor = toMinorUnits(params.amount);
  if (minor <= 0n) {
    throw new AppError(400, 'INVALID_ADJUSTMENT_AMOUNT', 'Adjustment amount must be greater than zero.');
  }
  const formatted = fromMinorUnits(minor);
  const memo = params.description.trim().slice(0, 240);

  if (params.direction === 'outflow') {
    return [
      {
        ledgerAccountId: params.counterpartLedgerAccountId,
        debitAmount: formatted,
        creditAmount: '0.00',
        memo,
      },
      {
        ledgerAccountId: params.accountLedgerAccountId,
        debitAmount: '0.00',
        creditAmount: formatted,
        financialAccountId: params.financialAccountId,
        memo,
      },
    ];
  }

  return [
    {
      ledgerAccountId: params.accountLedgerAccountId,
      debitAmount: formatted,
      creditAmount: '0.00',
      financialAccountId: params.financialAccountId,
      memo,
    },
    {
      ledgerAccountId: params.counterpartLedgerAccountId,
      debitAmount: '0.00',
      creditAmount: formatted,
      memo,
    },
  ];
}
