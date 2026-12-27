import { useState } from 'react';
import { AlertCircle, CheckCircle2, Upload, X } from 'lucide-react';
import type { BulkImportResponse } from '../../../shared/schemas/students.ts';
import { apiRequest } from '../../lib/api.ts';

interface StudentBulkImportModalProps {
  onClose: () => void;
  onImported: (count: number) => void;
}

const CSV_TEMPLATE =
  'admissionNumber,fullName,dateOfBirth,gender,bloodGroup,nationality,presentAddress,permanentAddress,admissionDate,previousSchool,academicYear,className,sectionName,rollNumber';

function parseCsvLine(line: string): string[] {
  const values: string[] = [];
  let current = '';
  let inQuotes = false;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      values.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  values.push(current.trim());
  return values;
}

function parseCsvToRows(text: string): Array<Record<string, unknown>> {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2) {
    throw new Error('Provide a header row and at least one student data row.');
  }
  const headers = parseCsvLine(lines[0]!);
  return lines.slice(1).map((line) => {
    const cells = parseCsvLine(line);
    const obj: Record<string, unknown> = {};
    headers.forEach((header, idx) => {
      if (header) {
        obj[header] = cells[idx] ?? '';
      }
    });
    return obj;
  });
}

export function StudentBulkImportModal({ onClose, onImported }: StudentBulkImportModalProps) {
  const [csvText, setCsvText] = useState(`${CSV_TEMPLATE}\n`);
  const [report, setReport] = useState<BulkImportResponse | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function runValidation(dryRun: boolean) {
    setError(null);
    let rows: Array<Record<string, unknown>>;
    try {
      rows = parseCsvToRows(csvText);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to parse CSV input.');
      return;
    }

    setRunning(true);
    try {
      const response = await apiRequest<BulkImportResponse>('/api/students/import', {
        method: 'POST',
        body: JSON.stringify({ dryRun, rows }),
      });
      setReport(response);
      if (!dryRun && response.importedCount > 0) {
        onImported(response.importedCount);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Bulk import request failed.');
    } finally {
      setRunning(false);
    }
  }

  function handleFileChange(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setCsvText(reader.result);
        setReport(null);
      }
    };
    reader.readAsText(file);
  }

  const canCommit =
    report !== null &&
    report.validCount > 0 &&
    report.invalidCount === 0 &&
    report.duplicateCount === 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-3xl bg-white border border-slate-200 rounded-lg overflow-hidden max-h-[90vh] flex flex-col">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-2">
            <Upload className="h-4 w-4 text-blue-700" aria-hidden="true" />
            <h2 className="text-base font-semibold text-slate-900">Bulk import students (CSV)</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="p-1 text-slate-500 hover:text-slate-900 rounded-md"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
            <span>Maximum 200 rows per batch. Duplicates are checked within the batch and database.</span>
            <label className="cursor-pointer font-medium text-blue-700 hover:underline">
              Load CSV file
              <input type="file" accept=".csv,text/csv" onChange={handleFileChange} className="sr-only" />
            </label>
          </div>

          <textarea
            rows={7}
            value={csvText}
            onChange={(e) => {
              setCsvText(e.target.value);
              setReport(null);
            }}
            className="w-full p-3 font-mono text-xs border border-slate-300 rounded-md"
            spellCheck={false}
          />

          {error && (
            <div
              role="alert"
              className="flex items-start gap-2 border border-red-200 bg-red-50 px-3.5 py-2.5 rounded-md text-sm text-red-800"
            >
              <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{error}</span>
            </div>
          )}

          {report && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center gap-4 text-xs font-medium tabular-nums border-y border-slate-200 py-2.5">
                <span className="text-slate-700">Total: {report.totalRows}</span>
                <span className="text-emerald-700">Valid: {report.validCount}</span>
                <span className="text-amber-700">Duplicate: {report.duplicateCount}</span>
                <span className="text-red-700">Invalid: {report.invalidCount}</span>
              </div>

              <div className="border border-slate-200 rounded-md overflow-x-auto max-h-56">
                <table className="w-full text-left text-xs border-collapse">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="py-2 px-3">Row</th>
                      <th className="py-2 px-3">Admission no.</th>
                      <th className="py-2 px-3">Student</th>
                      <th className="py-2 px-3">Status</th>
                      <th className="py-2 px-3">Notes</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {report.results.map((row) => (
                      <tr key={row.rowNumber}>
                        <td className="py-2 px-3 font-mono tabular-nums">{row.rowNumber}</td>
                        <td className="py-2 px-3 font-mono">{row.admissionNumber || '—'}</td>
                        <td className="py-2 px-3">{row.fullName || '—'}</td>
                        <td
                          className={`py-2 px-3 font-medium ${
                            row.status === 'valid'
                              ? 'text-emerald-700'
                              : row.status === 'duplicate'
                                ? 'text-amber-700'
                                : 'text-red-700'
                          }`}
                        >
                          {row.status}
                        </td>
                        <td className="py-2 px-3 text-slate-600">
                          {row.errors.length > 0 ? row.errors.join('; ') : 'Ready'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {canCommit && (
                <div className="flex items-center gap-2 text-xs text-emerald-800 bg-emerald-50 border border-emerald-200 px-3 py-2 rounded-md">
                  <CheckCircle2 className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span>All rows passed validation. Ready to commit atomically.</span>
                </div>
              )}
            </div>
          )}

          <div className="pt-2 flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={running}
              onClick={() => void runValidation(true)}
              className="px-4 py-2 text-sm font-medium text-slate-800 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-md"
            >
              {running ? 'Validating' : 'Validate batch'}
            </button>
            <button
              type="button"
              disabled={running || !canCommit}
              onClick={() => void runValidation(false)}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md"
            >
              Commit import
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
