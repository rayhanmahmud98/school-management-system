import { useState } from 'react';
import { AlertTriangle, CheckCircle2, FileSpreadsheet, Plus, Upload } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import { extractSafeErrorMessage, formatFileSize } from './stage6dHelpers.ts';
import {
  formatReconAmountWithSign,
  validateManualStatementItemInput,
  validateReconCsvFileMeta,
} from './stage6eHelpers.ts';
import type {
  ReconCsvColumnMappingDto,
  ReconCsvImportResultDto,
  ReconCsvPreviewResultDto,
  ReconSessionDetailDto,
} from './types.ts';

interface ReconciliationCsvPanelProps {
  detail: ReconSessionDetailDto;
  canImport: boolean;
  today: string;
  money: (val: number | string) => string;
  onChanged: (notice: string) => Promise<void>;
}

export function ReconciliationCsvPanel({
  detail,
  canImport,
  today,
  money,
  onChanged,
}: ReconciliationCsvPanelProps) {
  const { session } = detail;

  const [csvFilename, setCsvFilename] = useState<string>('');
  const [csvContent, setCsvContent] = useState<string>('');
  const [csvFileSize, setCsvFileSize] = useState<number>(0);
  const [preview, setPreview] = useState<ReconCsvPreviewResultDto | null>(null);
  const [mapping, setMapping] = useState<ReconCsvColumnMappingDto>({});
  const [saveAsAttachment, setSaveAsAttachment] = useState(true);
  const [allowDuplicateFile, setAllowDuplicateFile] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const [previewing, setPreviewing] = useState(false);
  const [importing, setImporting] = useState(false);
  const [csvError, setCsvError] = useState<string | null>(null);

  // Manual statement line entry
  const [stmtDate, setStmtDate] = useState(session.periodEndDate || today);
  const [stmtDesc, setStmtDesc] = useState('');
  const [stmtRef, setStmtRef] = useState('');
  const [stmtAmount, setStmtAmount] = useState('');
  const [stmtRunningBal, setStmtRunningBal] = useState('');
  const [stmtNotes, setStmtNotes] = useState('');
  const [addingManual, setAddingManual] = useState(false);
  const [manualError, setManualError] = useState<string | null>(null);

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    setCsvError(null);
    setPreview(null);
    setAllowDuplicateFile(false);
    const file = e.target.files?.[0];
    if (!file) {
      setCsvFilename('');
      setCsvContent('');
      setCsvFileSize(0);
      return;
    }
    const validationError = validateReconCsvFileMeta(file);
    if (validationError) {
      setCsvError(validationError);
      e.target.value = '';
      return;
    }
    try {
      const text = await file.text();
      setCsvFilename(file.name);
      setCsvContent(text);
      setCsvFileSize(file.size);
      setMapping({});
    } catch {
      setCsvError('Unable to read the selected CSV file.');
    }
  }

  async function runPreview(customMapping?: ReconCsvColumnMappingDto) {
    if (!csvContent) {
      setCsvError('Choose a CSV bank statement file first.');
      return;
    }
    setPreviewing(true);
    setCsvError(null);
    try {
      const res = await apiRequest<ReconCsvPreviewResultDto>(
        `/api/finance/reconciliation/sessions/${session.id}/items/csv-preview`,
        {
          method: 'POST',
          body: JSON.stringify({
            csvContent,
            originalFilename: csvFilename || undefined,
            columnMapping:
              customMapping && Object.keys(customMapping).length > 0 ? customMapping : undefined,
          }),
        },
      );
      setPreview(res);
    } catch (err) {
      setCsvError(extractSafeErrorMessage(err, 'Unable to preview CSV statement file.'));
    } finally {
      setPreviewing(false);
    }
  }

  async function handleConfirmImport() {
    if (!preview || !preview.canImport || importing) return;
    setImporting(true);
    setCsvError(null);
    try {
      const cleanedMapping: ReconCsvColumnMappingDto = {};
      for (const [k, v] of Object.entries(mapping)) {
        if (v && v.trim().length > 0) {
          cleanedMapping[k as keyof ReconCsvColumnMappingDto] = v.trim();
        }
      }
      const res = await apiRequest<ReconCsvImportResultDto>(
        `/api/finance/reconciliation/sessions/${session.id}/items/csv-import`,
        {
          method: 'POST',
          body: JSON.stringify({
            csvContent,
            originalFilename: csvFilename || undefined,
            columnMapping: Object.keys(cleanedMapping).length > 0 ? cleanedMapping : undefined,
            saveAsAttachment,
            allowDuplicateFile,
          }),
        },
      );
      setConfirmOpen(false);
      setPreview(null);
      setCsvContent('');
      setCsvFilename('');
      setCsvFileSize(0);
      await onChanged(`Imported ${res.importedCount} statement row(s) into ${session.sessionNumber}.`);
    } catch (err) {
      setCsvError(extractSafeErrorMessage(err, 'Unable to import CSV statement rows.'));
    } finally {
      setImporting(false);
    }
  }

  async function handleAddManual(e: React.FormEvent) {
    e.preventDefault();
    if (!canImport || addingManual) return;
    const validationError = validateManualStatementItemInput({
      statementDate: stmtDate,
      description: stmtDesc,
      signedAmount: stmtAmount,
      runningBalance: stmtRunningBal,
    });
    if (validationError) {
      setManualError(validationError);
      return;
    }
    setAddingManual(true);
    setManualError(null);
    try {
      const res = await apiRequest<{ id: string; occurrenceIndex: number }>(
        `/api/finance/reconciliation/sessions/${session.id}/items`,
        {
          method: 'POST',
          body: JSON.stringify({
            statementDate: stmtDate,
            description: stmtDesc.trim(),
            externalReference: stmtRef.trim() || null,
            signedAmount: stmtAmount.trim().replace(/,/g, ''),
            runningBalance: stmtRunningBal.trim() ? stmtRunningBal.trim().replace(/,/g, '') : null,
            notes: stmtNotes.trim() || null,
          }),
        },
      );
      setStmtDesc('');
      setStmtRef('');
      setStmtAmount('');
      setStmtRunningBal('');
      setStmtNotes('');
      await onChanged(
        `Added statement line (occurrence #${res.occurrenceIndex}) to ${session.sessionNumber}.`,
      );
    } catch (err) {
      setManualError(extractSafeErrorMessage(err, 'Unable to add statement line.'));
    } finally {
      setAddingManual(false);
    }
  }

  const updateMappingField = (field: keyof ReconCsvColumnMappingDto, value: string) => {
    setMapping((prev) => ({ ...prev, [field]: value || undefined }));
  };

  return (
    <div className="space-y-6">
      {!canImport && (
        <div className="p-3 text-xs text-slate-700 bg-slate-50 border border-slate-200 rounded-md">
          Statement imports and manual line additions are available only in Draft or Reopened sessions for users with{' '}
          <span className="font-mono">finance.reconciliation.import</span>.
        </div>
      )}

      {/* CSV Upload & Preview */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <FileSpreadsheet className="w-4 h-4 text-indigo-600" aria-hidden="true" />
              CSV Bank / MFS Statement Import
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Upload a .csv file (max 2 MB) to validate headers, dates, amounts, and duplicate rows before importing into{' '}
              <span className="font-mono text-slate-700">{session.sessionNumber}</span>.
            </p>
          </div>
          <span className="text-[11px] font-mono text-slate-500">
            Period: {session.periodStartDate} to {session.periodEndDate}
          </span>
        </div>

        {csvError && (
          <div role="alert" className="p-3 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
            {csvError}
          </div>
        )}

        <div className="flex flex-wrap items-end gap-3">
          <div className="flex-1 min-w-[240px]">
            <label htmlFor="recon-csv-file" className="block text-xs font-medium text-slate-700 mb-1">
              Statement CSV file
            </label>
            <input
              id="recon-csv-file"
              type="file"
              accept=".csv,text/csv,application/csv"
              disabled={!canImport || previewing || importing}
              onChange={(e) => void handleFileSelect(e)}
              className="block w-full text-xs text-slate-600 file:mr-3 file:py-1.5 file:px-3 file:rounded-md file:border file:border-slate-300 file:text-xs file:font-medium file:bg-white file:text-slate-700 hover:file:bg-slate-50 disabled:opacity-50"
            />
            {csvFilename && (
              <p className="text-[11px] text-slate-500 mt-1">
                Selected: <span className="font-mono">{csvFilename}</span> · {formatFileSize(csvFileSize)}
              </p>
            )}
          </div>
          <button
            type="button"
            disabled={!canImport || !csvContent || previewing || importing}
            onClick={() => void runPreview(mapping)}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-md whitespace-nowrap shrink-0"
          >
            <Upload className="w-3.5 h-3.5" aria-hidden="true" />
            {previewing ? 'Validating...' : 'Preview & validate'}
          </button>
        </div>

        {preview && (
          <div className="space-y-4 pt-3 border-t border-slate-200">
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
              <div className="border border-slate-200 rounded-md p-3">
                <p className="text-slate-500">Total rows</p>
                <p className="text-base font-mono font-semibold tabular-nums text-slate-900 mt-0.5">
                  {preview.totalDataRows}
                </p>
              </div>
              <div className="border border-slate-200 rounded-md p-3">
                <p className="text-slate-500">Valid rows</p>
                <p className="text-base font-mono font-semibold tabular-nums text-emerald-700 mt-0.5">
                  {preview.validRowCount}
                </p>
              </div>
              <div className="border border-slate-200 rounded-md p-3">
                <p className="text-slate-500">Invalid rows</p>
                <p
                  className={`text-base font-mono font-semibold tabular-nums mt-0.5 ${
                    preview.errorCount > 0 ? 'text-rose-700' : 'text-slate-900'
                  }`}
                >
                  {preview.errorCount}
                </p>
              </div>
              <div className="border border-slate-200 rounded-md p-3">
                <p className="text-slate-500">Duplicate warnings</p>
                <p
                  className={`text-base font-mono font-semibold tabular-nums mt-0.5 ${
                    preview.duplicateRowCount > 0 ? 'text-amber-700' : 'text-slate-900'
                  }`}
                >
                  {preview.duplicateRowCount}
                </p>
              </div>
            </div>

            {preview.headers.length > 0 && (
              <div className="bg-slate-50 border border-slate-200 rounded-md p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-medium text-slate-700">Column mapping override (optional)</p>
                  <button
                    type="button"
                    disabled={previewing}
                    onClick={() => void runPreview(mapping)}
                    className="text-xs font-medium text-indigo-700 hover:underline"
                  >
                    Re-validate mapping
                  </button>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-xs">
                  {(
                    [
                      ['date', 'Date', preview.resolvedMapping.dateIndex],
                      ['description', 'Description', preview.resolvedMapping.descriptionIndex],
                      ['amount', 'Signed amount', preview.resolvedMapping.amountIndex],
                      ['debit', 'Debit', preview.resolvedMapping.debitIndex],
                      ['credit', 'Credit', preview.resolvedMapping.creditIndex],
                      ['externalReference', 'Reference', preview.resolvedMapping.externalReferenceIndex],
                      ['runningBalance', 'Running balance', preview.resolvedMapping.runningBalanceIndex],
                    ] as const
                  ).map(([field, label, idx]) => (
                    <label key={field} className="block">
                      <span className="text-[11px] text-slate-600">{label}</span>
                      <select
                        value={mapping[field] ?? (idx !== null && idx >= 0 ? preview.headers[idx] ?? '' : '')}
                        onChange={(e) => updateMappingField(field, e.target.value)}
                        className="mt-0.5 w-full px-2 py-1 text-xs border border-slate-300 rounded bg-white"
                      >
                        <option value="">Auto / None</option>
                        {preview.headers.map((h) => (
                          <option key={h} value={h}>
                            {h}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {preview.isSameFileAsPrevious && (
              <div className="p-3 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-md flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" aria-hidden="true" />
                <div className="space-y-1">
                  <p className="font-medium">This exact CSV file (matching SHA-256) was previously imported.</p>
                  <p>
                    Repeated legitimate bank lines within a statement are preserved by occurrence index, but re-importing the same file should be done only if intentional.
                  </p>
                  <label className="inline-flex items-center gap-2 pt-1 font-medium">
                    <input
                      type="checkbox"
                      checked={allowDuplicateFile}
                      onChange={(e) => setAllowDuplicateFile(e.target.checked)}
                    />
                    I confirm I intentionally want to re-import this file checksum.
                  </label>
                </div>
              </div>
            )}

            {preview.rowErrors.length > 0 && (
              <div className="border border-rose-200 rounded-md overflow-hidden">
                <div className="px-3 py-2 bg-rose-50 text-xs font-medium text-rose-800 border-b border-rose-200">
                  Validation errors ({preview.rowErrors.length}) — fix in CSV before importing
                </div>
                <div className="max-h-48 overflow-y-auto divide-y divide-rose-100 text-xs">
                  {preview.rowErrors.map((err, i) => (
                    <div key={`${err.rowNumber}-${err.field}-${i}`} className="px-3 py-1.5 flex gap-3">
                      <span className="font-mono text-rose-700 shrink-0">Row {err.rowNumber}</span>
                      <span className="font-medium text-slate-700 shrink-0">{err.field}</span>
                      <span className="text-slate-600">{err.message}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {preview.duplicateRows.length > 0 && (
              <div className="border border-amber-200 rounded-md overflow-hidden">
                <div className="px-3 py-2 bg-amber-50 text-xs font-medium text-amber-800 border-b border-amber-200">
                  Existing duplicate matches ({preview.duplicateRows.length}) — legitimate repeated lines use distinct occurrence indices
                </div>
                <div className="max-h-36 overflow-y-auto divide-y divide-amber-100 text-xs">
                  {preview.duplicateRows.slice(0, 20).map((d) => (
                    <div key={`${d.rowNumber}-${d.occurrenceIndex}`} className="px-3 py-1.5 flex justify-between gap-2">
                      <span className="truncate">
                        Row {d.rowNumber} · {d.statementDate} · {d.description} (#{d.occurrenceIndex})
                      </span>
                      <span className="font-mono tabular-nums shrink-0">
                        {formatReconAmountWithSign(d.signedAmount, money)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {preview.sampleRows.length > 0 && (
              <div className="border border-slate-200 rounded-md overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="px-3 py-2 text-left font-medium">Row</th>
                      <th className="px-3 py-2 text-left font-medium">Date</th>
                      <th className="px-3 py-2 text-left font-medium">Description</th>
                      <th className="px-3 py-2 text-left font-medium">Reference</th>
                      <th className="px-3 py-2 text-right font-medium">Amount</th>
                      <th className="px-3 py-2 text-left font-medium">Check</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {preview.sampleRows.map((r) => (
                      <tr key={`${r.rowNumber}-${r.occurrenceIndex}`}>
                        <td className="px-3 py-1.5 font-mono text-slate-500">{r.rowNumber}</td>
                        <td className="px-3 py-1.5 font-mono whitespace-nowrap">{r.statementDate}</td>
                        <td className="px-3 py-1.5 text-slate-800">{r.description}</td>
                        <td className="px-3 py-1.5 font-mono text-slate-600">{r.externalReference ?? '—'}</td>
                        <td className="px-3 py-1.5 text-right font-mono tabular-nums whitespace-nowrap">
                          {formatReconAmountWithSign(r.signedAmount, money)}
                        </td>
                        <td className="px-3 py-1.5 text-[11px] whitespace-nowrap">
                          {r.isDuplicate ? (
                            <span className="text-amber-700 font-medium">Duplicate #{r.occurrenceIndex}</span>
                          ) : (
                            <span className="text-emerald-700 inline-flex items-center gap-1">
                              <CheckCircle2 className="w-3 h-3" aria-hidden="true" />
                              OK
                            </span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={saveAsAttachment}
                  onChange={(e) => setSaveAsAttachment(e.target.checked)}
                />
                Store original CSV as statement evidence attachment
              </label>
              <button
                type="button"
                disabled={
                  !canImport ||
                  !preview.canImport ||
                  importing ||
                  (preview.isSameFileAsPrevious && !allowDuplicateFile)
                }
                onClick={() => setConfirmOpen(true)}
                className="px-4 py-2 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-md whitespace-nowrap shrink-0"
              >
                Import {preview.validRowCount} row(s)
              </button>
            </div>
          </div>
        )}
      </section>

      {/* Manual statement line entry */}
      <section className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
        <div>
          <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
            <Plus className="w-4 h-4 text-slate-700" aria-hidden="true" />
            Add Manual Statement Line
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            Enter a single bank or MFS statement line. Use a negative amount for outflows/debits (for example, <span className="font-mono">-150.00</span>).
          </p>
        </div>

        {manualError && (
          <div role="alert" className="p-3 text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
            {manualError}
          </div>
        )}

        <form onSubmit={(e) => void handleAddManual(e)} className="grid grid-cols-1 md:grid-cols-6 gap-3 text-xs">
          <label className="block">
            <span className="text-slate-700 font-medium">Statement date</span>
            <input
              type="date"
              required
              disabled={!canImport || addingManual}
              value={stmtDate}
              onChange={(e) => setStmtDate(e.target.value)}
              className="mt-1 w-full px-2.5 py-2 border border-slate-300 rounded-md bg-white disabled:bg-slate-50"
            />
          </label>
          <label className="block md:col-span-2">
            <span className="text-slate-700 font-medium">Description</span>
            <input
              type="text"
              required
              disabled={!canImport || addingManual}
              value={stmtDesc}
              onChange={(e) => setStmtDesc(e.target.value)}
              placeholder="e.g. Monthly bank service charge"
              className="mt-1 w-full px-2.5 py-2 border border-slate-300 rounded-md bg-white disabled:bg-slate-50"
            />
          </label>
          <label className="block">
            <span className="text-slate-700 font-medium">External reference</span>
            <input
              type="text"
              disabled={!canImport || addingManual}
              value={stmtRef}
              onChange={(e) => setStmtRef(e.target.value)}
              placeholder="Optional"
              className="mt-1 w-full px-2.5 py-2 font-mono border border-slate-300 rounded-md bg-white disabled:bg-slate-50"
            />
          </label>
          <label className="block">
            <span className="text-slate-700 font-medium">Signed amount</span>
            <input
              type="text"
              required
              disabled={!canImport || addingManual}
              value={stmtAmount}
              onChange={(e) => setStmtAmount(e.target.value)}
              placeholder="-150.00 or 2500.00"
              className="mt-1 w-full px-2.5 py-2 font-mono tabular-nums border border-slate-300 rounded-md bg-white disabled:bg-slate-50"
            />
          </label>
          <label className="block">
            <span className="text-slate-700 font-medium">Running balance</span>
            <input
              type="text"
              disabled={!canImport || addingManual}
              value={stmtRunningBal}
              onChange={(e) => setStmtRunningBal(e.target.value)}
              placeholder="Optional"
              className="mt-1 w-full px-2.5 py-2 font-mono tabular-nums border border-slate-300 rounded-md bg-white disabled:bg-slate-50"
            />
          </label>
          <label className="block md:col-span-5">
            <span className="text-slate-700 font-medium">Notes (optional)</span>
            <input
              type="text"
              disabled={!canImport || addingManual}
              value={stmtNotes}
              onChange={(e) => setStmtNotes(e.target.value)}
              placeholder="Additional audit context"
              className="mt-1 w-full px-2.5 py-2 border border-slate-300 rounded-md bg-white disabled:bg-slate-50"
            />
          </label>
          <div className="flex items-end">
            <button
              type="submit"
              disabled={!canImport || addingManual}
              className="w-full px-4 py-2 font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-md whitespace-nowrap"
            >
              {addingManual ? 'Adding...' : 'Add line'}
            </button>
          </div>
        </form>
      </section>

      {confirmOpen && preview && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="recon-csv-confirm-title"
          className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
        >
          <div className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-md space-y-4">
            <h4 id="recon-csv-confirm-title" className="text-base font-semibold text-slate-900">
              Confirm statement CSV import
            </h4>
            <dl className="text-xs space-y-1.5 border border-slate-200 rounded-md p-3 bg-slate-50">
              <div className="flex justify-between">
                <dt className="text-slate-500">Session</dt>
                <dd className="font-mono font-medium text-slate-900">{session.sessionNumber}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Rows to import</dt>
                <dd className="font-mono font-medium text-slate-900">{preview.validRowCount}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Duplicate warnings</dt>
                <dd className="font-mono font-medium text-amber-700">{preview.duplicateRowCount}</dd>
              </div>
              <div className="flex justify-between">
                <dt className="text-slate-500">Save CSV attachment</dt>
                <dd className="font-medium text-slate-900">{saveAsAttachment ? 'Yes' : 'No'}</dd>
              </div>
            </dl>
            <p className="text-xs text-slate-600">
              Imported statement lines are saved to this session and do not alter your general ledger or financial account balances.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={importing}
                onClick={() => setConfirmOpen(false)}
                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={importing}
                onClick={() => void handleConfirmImport()}
                className="px-4 py-1.5 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-50 rounded-md"
              >
                {importing ? 'Importing...' : 'Confirm import'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
