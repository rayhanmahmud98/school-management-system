import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  PAYMENT_SOURCES,
  cancelPaymentImportBatchSchema,
  executePaymentImportSchema,
  listPaymentImportBatchesQuerySchema,
  previewPaymentImportSchema,
} from '../../shared/schemas/finance.ts';
import {
  computePaymentImportFingerprint,
  evaluateBatchExecutionReadiness,
  formatImportBatchNumber,
  hasStage6fImportPermission,
  normalizeExternalReference,
  parsePaymentImportCsv,
  parsePositiveMoneyStrict,
  validatePaymentImportCsvUpload,
} from '../../server/lib/paymentImportCsv.ts';

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(process.cwd(), relPath), 'utf8');
}

function toBase64Utf8(content: string): string {
  return Buffer.from(content, 'utf8').toString('base64');
}

// =============================================================================
// 1. PURE CSV PARSER & VALIDATION RULES
// =============================================================================

test('parsePaymentImportCsv parses valid RFC-4180 CSV with quoted fields, escaped quotes, newlines, CRLF, and BOM', () => {
  const csv = [
    '\uFEFFstudent_code,amount,payment_date,external_reference,payment_method,payer_name,notes',
    'STU-001,"1,250.50",2026-04-10,TRX-001,bank_transfer,"Rahman, Md.","Tuition ""April""\nInstallment 1"',
    'STU-002,500,15/04/2026,TRX-002,Mobile Money,Ayesha Khatun,Transport fee',
  ].join('\r\n');

  const parsed = parsePaymentImportCsv({
    csvContent: csv,
    financialAccountId: ACCOUNT_ID,
    defaultPaymentMethod: 'bank_transfer',
  });

  assert.equal(parsed.totalRows, 2);
  assert.equal(parsed.validRows, 2);
  assert.equal(parsed.invalidRows, 0);
  assert.equal(parsed.duplicateRows, 0);
  assert.equal(parsed.totalValidAmount, '1750.50');
  assert.equal(parsed.canExecute, true);
  assert.match(parsed.csvSha256, /^[0-9a-f]{64}$/);

  assert.equal(parsed.rows[0]?.rowNumber, 2);
  assert.equal(parsed.rows[0]?.paymentAmount, '1250.50');
  assert.equal(parsed.rows[0]?.paymentDate, '2026-04-10');
  assert.equal(parsed.rows[0]?.payerName, 'Rahman, Md.');
  assert.equal(parsed.rows[0]?.notes, 'Tuition "April" Installment 1');
  assert.equal(parsed.rows[0]?.paymentMethod, 'bank_transfer');

  assert.equal(parsed.rows[1]?.rowNumber, 3);
  assert.equal(parsed.rows[1]?.paymentAmount, '500.00');
  assert.equal(parsed.rows[1]?.paymentDate, '2026-04-15');
  assert.equal(parsed.rows[1]?.paymentMethod, 'mobile_money');
});

test('parsePaymentImportCsv preserves Bengali Unicode text intact', () => {
  const csv = [
    'student_code,amount,payment_date,external_reference,payer_name,notes',
    'STU-101,1500.00,2026-05-01,BKASH-বাংলা-01,আব্দুল করিম,এপ্রিল মাসের বেতন ও পরীক্ষা ফি',
  ].join('\n');

  const parsed = parsePaymentImportCsv({
    csvContent: csv,
    financialAccountId: ACCOUNT_ID,
    defaultPaymentMethod: 'mobile_money',
  });

  assert.equal(parsed.validRows, 1);
  assert.equal(parsed.rows[0]?.payerName, 'আব্দুল করিম');
  assert.equal(parsed.rows[0]?.externalReference, 'BKASH-বাংলা-01');
  assert.equal(parsed.rows[0]?.notes, 'এপ্রিল মাসের বেতন ও পরীক্ষা ফি');
  assert.equal(parsed.rows[0]?.paymentMethod, 'mobile_money');
});

test('parsePaymentImportCsv rejects empty headers, duplicate headers, and missing required columns', () => {
  assert.throws(
    () =>
      parsePaymentImportCsv({
        csvContent: 'student_code,,payment_date\nSTU-1,100,2026-01-01',
        financialAccountId: ACCOUNT_ID,
        defaultPaymentMethod: 'cash',
      }),
    /empty header/i,
  );

  assert.throws(
    () =>
      parsePaymentImportCsv({
        csvContent: 'Student Code,student_code,amount,payment_date\nSTU-1,STU-1,100,2026-01-01',
        financialAccountId: ACCOUNT_ID,
        defaultPaymentMethod: 'cash',
      }),
    /duplicate header/i,
  );

  assert.throws(
    () =>
      parsePaymentImportCsv({
        csvContent: 'student_code,notes\nSTU-1,hello',
        financialAccountId: ACCOUNT_ID,
        defaultPaymentMethod: 'cash',
      }),
    /missing required column/i,
  );
});

test('parsePaymentImportCsv rejects invalid calendar dates and strict money formats', () => {
  const csv = [
    'student_code,amount,payment_date,external_reference',
    'STU-1,0,2026-04-01,REF-1',
    'STU-2,-50.00,2026-04-01,REF-2',
    'STU-3,1e5,2026-04-01,REF-3',
    'STU-4,$100.00,2026-04-01,REF-4',
    'STU-5,100.123,2026-04-01,REF-5',
    'STU-6,100.00,2026-02-30,REF-6',
    'STU-7,100.00,2026-13-01,REF-7',
    'STU-8,100.00,not-a-date,REF-8',
  ].join('\n');

  const parsed = parsePaymentImportCsv({
    csvContent: csv,
    financialAccountId: ACCOUNT_ID,
    defaultPaymentMethod: 'bank_transfer',
  });

  assert.equal(parsed.totalRows, 8);
  assert.equal(parsed.validRows, 0);
  assert.equal(parsed.invalidRows, 8);
  assert.equal(parsed.canExecute, false);
  assert.equal(parsed.totalValidAmount, '0.00');
  for (const row of parsed.rows) {
    assert.equal(row.validationStatus, 'invalid');
    assert.ok(row.validationErrors.length >= 1);
  }
});

test('parsePositiveMoneyStrict enforces exact positive numeric formatting', () => {
  assert.equal(parsePositiveMoneyStrict('1,250.50'), '1250.50');
  assert.equal(parsePositiveMoneyStrict('500'), '500.00');
  assert.equal(parsePositiveMoneyStrict('99.9'), '99.90');
  assert.equal(parsePositiveMoneyStrict('0'), null);
  assert.equal(parsePositiveMoneyStrict('0.00'), null);
  assert.equal(parsePositiveMoneyStrict('-10.00'), null);
  assert.equal(parsePositiveMoneyStrict('1e4'), null);
  assert.equal(parsePositiveMoneyStrict('৳500'), null);
  assert.equal(parsePositiveMoneyStrict('1,23.45'), null);
  assert.equal(parsePositiveMoneyStrict('12.345'), null);
});

test('parsePaymentImportCsv flags malformed row lengths and blocks batch execution', () => {
  const csv = [
    'student_code,amount,payment_date,external_reference',
    'STU-1,250.00,2026-04-01,REF-1',
    'STU-2,300.00,2026-04-01',
    'STU-3,400.00,2026-04-01,REF-3,EXTRA',
  ].join('\n');

  const parsed = parsePaymentImportCsv({
    csvContent: csv,
    financialAccountId: ACCOUNT_ID,
    defaultPaymentMethod: 'bank_transfer',
  });

  assert.equal(parsed.validRows, 1);
  assert.equal(parsed.invalidRows, 2);
  assert.equal(parsed.canExecute, false);
  assert.match(parsed.rows[1]!.validationErrors.join(' '), /expected 4 column/i);
  assert.match(parsed.rows[2]!.validationErrors.join(' '), /expected 4 column/i);
});

test('parsePaymentImportCsv detects duplicate references (case/whitespace insensitive) and signature duplicates without ref', () => {
  const csv = [
    'student_code,amount,payment_date,external_reference',
    'STU-1,500.00,2026-04-01,BANK-001',
    'STU-2,600.00,2026-04-01,  bank-001  ',
    'STU-3,700.00,2026-04-02,',
    'STU-3,700.00,2026-04-02,',
  ].join('\n');

  const parsed = parsePaymentImportCsv({
    csvContent: csv,
    financialAccountId: ACCOUNT_ID,
    defaultPaymentMethod: 'bank_transfer',
  });

  assert.equal(parsed.totalRows, 4);
  assert.equal(parsed.validRows, 2);
  assert.equal(parsed.duplicateRows, 2);
  assert.equal(parsed.invalidRows, 0);
  assert.equal(parsed.canExecute, false);
  assert.equal(parsed.rows[1]?.validationStatus, 'duplicate');
  assert.equal(parsed.rows[3]?.validationStatus, 'duplicate');

  assert.equal(normalizeExternalReference('  BKASH  123 '), 'bkash 123');
  const fpA = computePaymentImportFingerprint({
    financialAccountId: ACCOUNT_ID,
    externalReference: 'BKASH-99',
    studentIdentifier: 'STU-1',
    paymentAmount: '100.00',
    paymentDate: '2026-04-01',
  });
  const fpB = computePaymentImportFingerprint({
    financialAccountId: ACCOUNT_ID,
    externalReference: '  bkash-99 ',
    studentIdentifier: 'STU-2',
    paymentAmount: '200.00',
    paymentDate: '2026-04-02',
  });
  assert.equal(fpA, fpB);
});

test('parsePaymentImportCsv enforces maxRows and maxBytes limits', () => {
  const csv = [
    'student_code,amount,payment_date',
    'STU-1,100.00,2026-04-01',
    'STU-2,200.00,2026-04-01',
    'STU-3,300.00,2026-04-01',
  ].join('\n');

  assert.throws(
    () =>
      parsePaymentImportCsv({
        csvContent: csv,
        financialAccountId: ACCOUNT_ID,
        defaultPaymentMethod: 'cash',
        maxRows: 2,
      }),
    /maximum allowed 2 data rows/i,
  );

  assert.throws(
    () =>
      parsePaymentImportCsv({
        csvContent: csv,
        financialAccountId: ACCOUNT_ID,
        defaultPaymentMethod: 'cash',
        maxBytes: 20,
      }),
    /exceeds the maximum allowed/i,
  );
});

test('evaluateBatchExecutionReadiness enforces strict all-or-nothing policy', () => {
  assert.deepEqual(
    evaluateBatchExecutionReadiness({
      status: 'previewed',
      totalRows: 5,
      validRows: 5,
      invalidRows: 0,
      duplicateRows: 0,
    }),
    { canExecute: true, blockers: [] },
  );

  const invalidRes = evaluateBatchExecutionReadiness({
    status: 'previewed',
    totalRows: 5,
    validRows: 4,
    invalidRows: 1,
    duplicateRows: 0,
  });
  assert.equal(invalidRes.canExecute, false);
  assert.match(invalidRes.blockers.join(' '), /1 invalid row/i);

  const dupRes = evaluateBatchExecutionReadiness({
    status: 'previewed',
    totalRows: 5,
    validRows: 4,
    invalidRows: 0,
    duplicateRows: 1,
  });
  assert.equal(dupRes.canExecute, false);
  assert.match(dupRes.blockers.join(' '), /1 duplicate row/i);

  assert.equal(
    evaluateBatchExecutionReadiness({
      status: 'executed',
      totalRows: 5,
      validRows: 5,
      invalidRows: 0,
      duplicateRows: 0,
    }).canExecute,
    false,
  );
});

// =============================================================================
// 2. UPLOAD SAFETY, PERMISSIONS & ZOD SCHEMAS
// =============================================================================

test('validatePaymentImportCsvUpload accepts safe UTF-8 CSV and rejects unsafe or disguised files', () => {
  const valid = validatePaymentImportCsvUpload({
    originalFilename: '../../payments/april_payments.csv',
    contentBase64: toBase64Utf8('\uFEFFstudent_code,amount,payment_date\nSTU-1,500,2026-04-01'),
  });
  assert.equal(valid.safeFilename, 'april_payments.csv');
  assert.match(valid.csvSha256, /^[0-9a-f]{64}$/);
  assert.ok(!valid.csvText.startsWith('\uFEFF'));

  // Reject XLSX extension
  assert.throws(
    () =>
      validatePaymentImportCsvUpload({
        originalFilename: 'payments.xlsx',
        contentBase64: toBase64Utf8('student_code,amount,payment_date\nSTU-1,500,2026-04-01'),
      }),
    /\.csv/i,
  );

  // Reject ZIP/XLSX disguised as .csv
  const fakeZip = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x61, 0x62]);
  assert.throws(
    () =>
      validatePaymentImportCsvUpload({
        originalFilename: 'fake.csv',
        contentBase64: fakeZip.toString('base64'),
      }),
    /binary|executable|archive|signature/i,
  );

  // Reject null bytes
  const withNull = Buffer.from('student_code,amount\nSTU-1,\x00100', 'utf8');
  assert.throws(
    () =>
      validatePaymentImportCsvUpload({
        originalFilename: 'null.csv',
        contentBase64: withNull.toString('base64'),
      }),
    /null bytes/i,
  );

  // Reject HTML / script markup
  assert.throws(
    () =>
      validatePaymentImportCsvUpload({
        originalFilename: 'xss.csv',
        contentBase64: toBase64Utf8('student_code,notes\nSTU-1,<script>alert(1)</script>'),
      }),
    /disallowed HTML|script/i,
  );

  // Reject oversized file
  assert.throws(
    () =>
      validatePaymentImportCsvUpload({
        originalFilename: 'big.csv',
        contentBase64: toBase64Utf8('a,b\n1,2\n3,4'),
        maxBytes: 5,
      }),
    /smaller/i,
  );

  assert.equal(formatImportBatchNumber('2026', 42), 'IMP-2026-000042');
});

test('hasStage6fImportPermission unconditionally blocks student and parent roles', () => {
  assert.equal(
    hasStage6fImportPermission('student', ['finance.imports.read', 'finance.imports.execute'], 'finance.imports.read'),
    false,
  );
  assert.equal(
    hasStage6fImportPermission('parent', ['finance.imports.create', 'finance.imports.execute'], 'finance.imports.create'),
    false,
  );
  assert.equal(hasStage6fImportPermission('admin', [], 'finance.imports.execute'), true);
  assert.equal(hasStage6fImportPermission('principal', ['finance.imports.read'], 'finance.imports.read'), true);
  assert.equal(hasStage6fImportPermission('principal', ['finance.imports.read'], 'finance.imports.execute'), false);
  assert.equal(
    hasStage6fImportPermission('accountant', ['finance.imports.read', 'finance.imports.create', 'finance.imports.execute'], 'finance.imports.execute'),
    true,
  );
});

test('Stage 6F Zod schemas enforce confirmation, SHA-256 hash, cancellation reason, and batch_import source', () => {
  assert.ok(PAYMENT_SOURCES.includes('batch_import'));

  const validPreview = previewPaymentImportSchema.parse({
    originalFilename: 'april.csv',
    contentBase64: toBase64Utf8('a,b'),
    financialAccountId: ACCOUNT_ID,
    importDate: '2026-04-10',
  });
  assert.equal(validPreview.defaultPaymentMethod, 'bank_transfer');

  const sha = 'a'.repeat(64);
  assert.equal(
    executePaymentImportSchema.safeParse({ confirmExecution: false, expectedCsvSha256: sha }).success,
    false,
  );
  assert.equal(
    executePaymentImportSchema.safeParse({ confirmExecution: true, expectedCsvSha256: 'bad' }).success,
    false,
  );
  assert.equal(
    executePaymentImportSchema.safeParse({ confirmExecution: true, expectedCsvSha256: sha }).success,
    true,
  );

  assert.equal(cancelPaymentImportBatchSchema.safeParse({ reason: 'no' }).success, false);
  assert.equal(cancelPaymentImportBatchSchema.safeParse({ reason: 'Duplicate bank export' }).success, true);

  const query = listPaymentImportBatchesQuerySchema.parse({});
  assert.equal(query.page, 1);
  assert.equal(query.pageSize, 25);
});

// =============================================================================
// 3. MIGRATION 018 & ARCHITECTURE INTEGRATION CONTRACTS
// =============================================================================

test('migration 018 enforces immutable audit tables, all-or-nothing DB check, and batch_import link', () => {
  const sql = readRepoFile('server/db/migrations/018_payment_import_foundation.sql');

  assert.match(sql, /'finance\.imports\.read'/);
  assert.match(sql, /'finance\.imports\.create'/);
  assert.match(sql, /'finance\.imports\.execute'/);
  assert.match(sql, /'IMP:'/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS payment_import_batches/);
  assert.match(sql, /CREATE TABLE IF NOT EXISTS payment_import_rows/);
  assert.match(sql, /payment_import_batches_executed_all_valid/);
  assert.match(sql, /idx_payment_import_batches_executed_sha_unique/);
  assert.match(sql, /payment_import_rows_committed_requires_payment/);
  assert.match(sql, /guard_payment_import_batch_mutation/);
  assert.match(sql, /guard_payment_import_row_mutation/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS import_batch_id UUID REFERENCES payment_import_batches/);
  assert.match(sql, /'batch_import'/);
  assert.match(sql, /guard_fee_payment_import_batch_link/);
  assert.doesNotMatch(sql, /^\s*DROP TABLE\b/im);
  assert.doesNotMatch(sql, /^\s*TRUNCATE\b/im);
  assert.doesNotMatch(sql, /^\s*BEGIN\s*;/im);
  assert.doesNotMatch(sql, /^\s*COMMIT\s*;/im);
});

test('service & route architecture reuses collectPaymentTx atomically with zero duplicate engines', () => {
  const paymentSvc = readRepoFile('server/services/financePaymentService.ts');
  assert.match(paymentSvc, /export async function collectPaymentTx\(/);
  assert.match(paymentSvc, /return withTransaction\(\(client\) => collectPaymentTx\(client, input, actor, meta\)\);/);
  assert.match(paymentSvc, /import_batch_id/);

  const importSvc = readRepoFile('server/services/financePaymentImportService.ts');
  assert.match(importSvc, /collectPaymentTx\(/);
  assert.match(importSvc, /paymentSource:\s*'batch_import'/);
  assert.match(importSvc, /importBatchId:\s*batch\.id/);
  assert.match(importSvc, /payment_import_previewed/);
  assert.match(importSvc, /payment_import_executed/);
  assert.match(importSvc, /payment_import_failed/);
  assert.match(importSvc, /payment_import_cancelled/);
  assert.match(importSvc, /rolledBackAllFinancialWrites:\s*true/);
  assert.match(importSvc, /pg_advisory_xact_lock/);

  // Preview function must NOT insert into fee_payments/journal_entries/receipts or invoke collectPaymentTx
  const previewStart = importSvc.indexOf('export async function previewPaymentImportBatch');
  const executeStart = importSvc.indexOf('export async function executePaymentImportBatch');
  const previewBody = importSvc
    .slice(previewStart, executeStart)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');
  assert.doesNotMatch(previewBody, /INSERT INTO fee_payments/);
  assert.doesNotMatch(previewBody, /INSERT INTO journal_entries/);
  assert.doesNotMatch(previewBody, /INSERT INTO receipts/);
  assert.doesNotMatch(previewBody, /collectPaymentTx/);

  const routes = readRepoFile('server/routes/financePaymentImports.routes.ts');
  assert.match(routes, /user\.role === 'student' \|\| user\.role === 'parent'/);
  assert.match(routes, /express\.json\(\{ limit: '4mb' \}\)/);
  assert.match(routes, /finance\.imports\.read/);
  assert.match(routes, /finance\.imports\.create/);
  assert.match(routes, /finance\.imports\.execute/);

  const app = readRepoFile('server/app.ts');
  assert.match(app, /\/api\\\/finance\\\/imports\\\/payments\\\/preview/);

  const financeRouter = readRepoFile('server/routes/finance.routes.ts');
  assert.match(financeRouter, /financeRouter\.use\(financePaymentImportsRouter\)/);
});
