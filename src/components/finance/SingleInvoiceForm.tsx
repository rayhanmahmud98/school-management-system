import { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { AcademicYearRecord } from '../../../shared/schemas/academics.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import { sumDecimalStrings, type FeeCategoryItem } from './types.ts';

interface StudentOption {
  id: string;
  studentCode: string;
  fullName: string;
  currentClassName?: string | null;
}

interface InvoiceLineDraft {
  id: string;
  categoryId: string;
  description: string;
  amount: string;
}

interface SingleInvoiceFormProps {
  years: AcademicYearRecord[];
  categories: FeeCategoryItem[];
  defaultYearId: string;
  today: string;
  money: (val: number | string) => string;
  onCreated: (invoiceNumber: string) => Promise<void>;
  onError: (msg: string | null) => void;
}

let draftSeq = 1;
function newDraftLine(): InvoiceLineDraft {
  draftSeq += 1;
  return { id: `line-${draftSeq}`, categoryId: '', description: '', amount: '' };
}

export function SingleInvoiceForm({
  years,
  categories,
  defaultYearId,
  today,
  money,
  onCreated,
  onError,
}: SingleInvoiceFormProps) {
  const [studentQuery, setStudentQuery] = useState('');
  const [studentResults, setStudentResults] = useState<StudentOption[]>([]);
  const [selectedStudent, setSelectedStudent] = useState<StudentOption | null>(null);
  const [academicYearId, setAcademicYearId] = useState(defaultYearId);
  const [billingPeriod, setBillingPeriod] = useState('');
  const [issueDate, setIssueDate] = useState(today);
  const [dueDate, setDueDate] = useState(today);
  const [notes, setNotes] = useState('');
  const [lines, setLines] = useState<InvoiceLineDraft[]>([newDraftLine()]);
  const [searching, setSearching] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const activeCategories = categories.filter((c) => c.status === 'active');
  const effectiveYearId = academicYearId || defaultYearId;
  const previewTotal = sumDecimalStrings(lines.map((l) => l.amount));

  async function searchStudents() {
    if (!studentQuery.trim()) return;
    setSearching(true);
    onError(null);
    try {
      const qs = new URLSearchParams({
        search: studentQuery.trim(),
        status: 'active',
        pageSize: '15',
      });
      const res = await apiRequest<{ items: StudentOption[] }>(`/api/students?${qs.toString()}`);
      setStudentResults(res.items);
    } catch (err) {
      onError(err instanceof ApiClientError ? err.message : 'Unable to search active students.');
    } finally {
      setSearching(false);
    }
  }

  function updateLine(lineId: string, patch: Partial<InvoiceLineDraft>) {
    setLines((prev) =>
      prev.map((line) => {
        if (line.id !== lineId) return line;
        const next = { ...line, ...patch };
        if (patch.categoryId !== undefined && patch.categoryId) {
          const cat = activeCategories.find((c) => c.id === patch.categoryId);
          if (cat && !line.description.trim()) {
            next.description = cat.name;
          }
        }
        return next;
      }),
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedStudent) {
      onError('Select an active student before creating an invoice.');
      return;
    }
    setSubmitting(true);
    onError(null);
    try {
      const res = await apiRequest<{ id: string; invoiceNumber: string }>('/api/finance/invoices', {
        method: 'POST',
        body: JSON.stringify({
          studentId: selectedStudent.id,
          academicYearId: effectiveYearId,
          billingPeriod,
          issueDate,
          dueDate,
          notes: notes.trim() || null,
          items: lines.map((l) => ({
            categoryId: l.categoryId || null,
            description: l.description.trim(),
            amount: Number(l.amount),
          })),
        }),
      });
      setSelectedStudent(null);
      setStudentQuery('');
      setStudentResults([]);
      setBillingPeriod('');
      setNotes('');
      setLines([newDraftLine()]);
      await onCreated(res.invoiceNumber);
    } catch (err) {
      onError(err instanceof ApiClientError ? err.message : 'Unable to create student invoice.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form
      onSubmit={(e) => void handleSubmit(e)}
      className="print:hidden bg-white border border-slate-200 rounded-lg p-5 space-y-4"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-slate-900">Create single student invoice</h2>
        <span className="text-xs font-mono text-slate-600 tabular-nums">
          Subtotal preview: <strong className="text-slate-900">{money(previewTotal)}</strong>
        </span>
      </div>

      <div className="space-y-2">
        <label htmlFor="single-inv-student-search" className="block text-xs font-medium text-slate-700">
          Student
        </label>
        {selectedStudent ? (
          <div className="flex items-center justify-between gap-3 px-3 py-2 text-xs bg-slate-50 border border-slate-200 rounded-md">
            <span>
              <strong className="text-slate-900">{selectedStudent.fullName}</strong>{' '}
              <span className="font-mono text-slate-500">({selectedStudent.studentCode})</span>
              {selectedStudent.currentClassName ? ` · ${selectedStudent.currentClassName}` : ''}
            </span>
            <button
              type="button"
              onClick={() => setSelectedStudent(null)}
              className="text-blue-700 hover:underline font-medium"
            >
              Change student
            </button>
          </div>
        ) : (
          <div className="space-y-2">
            <div className="flex gap-2">
              <input
                id="single-inv-student-search"
                type="text"
                value={studentQuery}
                onChange={(e) => setStudentQuery(e.target.value)}
                placeholder="Search student name or code..."
                className="flex-1 px-2.5 py-2 text-xs border border-slate-300 rounded-md"
              />
              <button
                type="button"
                disabled={searching}
                onClick={() => void searchStudents()}
                className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
              >
                {searching ? 'Searching...' : 'Find student'}
              </button>
            </div>
            {studentResults.length > 0 && (
              <ul className="divide-y divide-slate-200 border border-slate-200 rounded-md max-h-40 overflow-y-auto text-xs">
                {studentResults.map((st) => (
                  <li key={st.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedStudent(st);
                        setStudentResults([]);
                      }}
                      className="w-full text-left px-3 py-2 hover:bg-slate-50 flex items-center justify-between"
                    >
                      <span className="font-medium text-slate-900">{st.fullName}</span>
                      <span className="font-mono text-slate-500">{st.studentCode}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
        <select
          required
          aria-label="Academic year"
          value={effectiveYearId}
          onChange={(e) => setAcademicYearId(e.target.value)}
          className="px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
        >
          <option value="">Academic year</option>
          {years.map((y) => (
            <option key={y.id} value={y.id}>
              {y.name}
            </option>
          ))}
        </select>
        <input
          required
          aria-label="Billing period"
          value={billingPeriod}
          onChange={(e) => setBillingPeriod(e.target.value)}
          placeholder="Period (e.g. Jul 2026)"
          className="px-2.5 py-2 text-xs border border-slate-300 rounded-md"
        />
        <input
          type="date"
          required
          aria-label="Single invoice issue date"
          value={issueDate}
          onChange={(e) => setIssueDate(e.target.value)}
          className="px-2.5 py-2 text-xs border border-slate-300 rounded-md"
        />
        <input
          type="date"
          required
          aria-label="Single invoice due date"
          value={dueDate}
          onChange={(e) => setDueDate(e.target.value)}
          className="px-2.5 py-2 text-xs border border-slate-300 rounded-md"
        />
      </div>

      <div className="space-y-2">
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium text-slate-700">Fee line items</span>
          <button
            type="button"
            onClick={() => setLines((prev) => [...prev, newDraftLine()])}
            className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Add line item
          </button>
        </div>
        {lines.map((line, index) => (
          <div key={line.id} className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-center">
            <select
              aria-label={`Category for line ${index + 1}`}
              value={line.categoryId}
              onChange={(e) => updateLine(line.id, { categoryId: e.target.value })}
              className="sm:col-span-4 px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white"
            >
              <option value="">Optional fee category</option>
              {activeCategories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
            <input
              required
              minLength={2}
              aria-label={`Description for line ${index + 1}`}
              value={line.description}
              onChange={(e) => updateLine(line.id, { description: e.target.value })}
              placeholder="Line item description"
              className="sm:col-span-5 px-2.5 py-2 text-xs border border-slate-300 rounded-md"
            />
            <input
              type="number"
              step="0.01"
              min="0.01"
              required
              aria-label={`Amount for line ${index + 1}`}
              value={line.amount}
              onChange={(e) => updateLine(line.id, { amount: e.target.value })}
              placeholder="0.00"
              className="sm:col-span-2 px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-md"
            />
            <button
              type="button"
              disabled={lines.length === 1}
              aria-label={`Remove line ${index + 1}`}
              onClick={() => setLines((prev) => prev.filter((item) => item.id !== line.id))}
              className="sm:col-span-1 inline-flex items-center justify-center p-2 text-slate-500 hover:text-rose-700 disabled:opacity-30"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-3 pt-2">
        <input
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          placeholder="Optional invoice notes..."
          className="flex-1 min-w-[200px] px-2.5 py-2 text-xs border border-slate-300 rounded-md"
        />
        <button
          type="submit"
          disabled={submitting}
          className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-md"
        >
          {submitting ? 'Creating invoice...' : 'Create single invoice'}
        </button>
      </div>
    </form>
  );
}
