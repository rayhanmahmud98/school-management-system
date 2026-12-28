import { useCallback, useEffect, useState } from 'react';
import { BookPlus, RotateCcw, Settings } from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import {
  RETURN_OUTCOMES,
  type CopyStatus,
} from '../../../shared/schemas/library.ts';
import { ApiClientError, apiRequest } from '../../lib/api.ts';
import { can } from '../../lib/permissions.ts';

type LibraryTab =
  | 'catalog'
  | 'inventory'
  | 'circulation'
  | 'reservations'
  | 'fines'
  | 'settings'
  | 'reports';

interface LibraryViewProps {
  currentUser: AuthenticatedUser;
}

interface BookListItem {
  id: string;
  title: string;
  isbn: string | null;
  edition: string | null;
  publicationYear: number | null;
  status: string;
  authorName: string | null;
  publisherName: string | null;
  categoryName: string | null;
  languageName: string | null;
  shelfCode: string | null;
  totalCopies: number;
  availableCopies: number;
}

interface CopyItem {
  id: string;
  book_id: string;
  title: string;
  isbn: string | null;
  accession_number: string;
  status: CopyStatus;
  shelf_code: string | null;
  location_name: string | null;
}

interface LoanItem {
  id: string;
  copy_id: string;
  accession_number: string;
  title: string;
  borrower_type: 'student' | 'staff';
  student_name: string | null;
  student_code: string | null;
  staff_name: string | null;
  employee_code: string | null;
  issue_date: string;
  due_date: string;
  return_date: string | null;
  status: string;
  renewal_count: number;
  late_days: number;
}

interface ReservationItem {
  id: string;
  book_id: string;
  title: string;
  borrower_type: string;
  student_name: string | null;
  staff_name: string | null;
  status: string;
  reserved_at: string;
  expires_at: string | null;
  accession_number: string | null;
}

interface FineItem {
  id: string;
  borrower_type: string;
  student_name: string | null;
  staff_name: string | null;
  title: string;
  accession_number: string;
  fine_type: string;
  amount: string;
  waived_amount: string;
  status: string;
  invoice_number: string | null;
  reason: string;
  waiver_reason: string | null;
}

interface LibrarySettings {
  libraryName: string;
  openingHours: string | null;
  contactEmail: string | null;
  contactPhone: string | null;
  studentMaxBooks: number;
  staffMaxBooks: number;
  studentLoanDays: number;
  staffLoanDays: number;
  maxRenewals: number;
  gracePeriodDays: number;
  dailyLateFee: number;
  maxLateFee: number;
  defaultLostCharge: number;
  defaultDamageCharge: number;
  blockOnOverdue: boolean;
  reservationHoldDays: number;
}

interface LibraryRefs {
  categories: Array<{ id: string; name: string; code: string }>;
  authors: Array<{ id: string; full_name: string }>;
  publishers: Array<{ id: string; name: string }>;
  languages: Array<{ id: string; name: string; code: string }>;
  locations: Array<{ id: string; name: string; shelf_code: string }>;
}

interface LibraryReport {
  summary: {
    totalTitles: number;
    totalCopies: number;
    availableCopies: number;
    issuedCopies: number;
    lostDamagedCopies: number;
    overdueLoans: number;
    totalFinesAssessed: number;
    totalFinesWaived: number;
    issuedToday: number;
    returnedToday: number;
  };
  byCategory: Array<{ category_name: string; book_count: number; copy_count: number }>;
  popularBooks: Array<{ title: string; loan_count: number }>;
}

function labelize(v: string): string {
  return v.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

export function LibraryView({ currentUser }: LibraryViewProps) {
  const today = new Date().toISOString().slice(0, 10);
  const isStudentOrParent = currentUser.role === 'student' || currentUser.role === 'parent';

  const [tab, setTab] = useState<LibraryTab>('catalog');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [refs, setRefs] = useState<LibraryRefs>({
    categories: [],
    authors: [],
    publishers: [],
    languages: [],
    locations: [],
  });
  const [books, setBooks] = useState<BookListItem[]>([]);
  const [bookSearch, setBookSearch] = useState('');
  const [copies, setCopies] = useState<CopyItem[]>([]);
  const [loans, setLoans] = useState<LoanItem[]>([]);
  const [loanFilter, setLoanFilter] = useState('');
  const [reservations, setReservations] = useState<ReservationItem[]>([]);
  const [fines, setFines] = useState<FineItem[]>([]);
  const [settings, setSettings] = useState<LibrarySettings | null>(null);
  const [report, setReport] = useState<LibraryReport | null>(null);

  const [students, setStudents] = useState<Array<{ id: string; fullName: string; studentCode: string }>>([]);
  const [staff, setStaff] = useState<Array<{ id: string; fullName: string; employeeCode: string }>>([]);
  const [confirmCancelResId, setConfirmCancelResId] = useState<string | null>(null);

  // Book form
  const [bkTitle, setBkTitle] = useState('');
  const [bkIsbn, setBkIsbn] = useState('');
  const [bkCatId, setBkCatId] = useState('');
  const [bkAuthorId, setBkAuthorId] = useState('');
  const [bkYear, setBkYear] = useState('');
  const [bkLocId, setBkLocId] = useState('');

  // Copy form
  const [cpBookId, setCpBookId] = useState('');
  const [cpAccession, setCpAccession] = useState('');
  const [cpLocId, setCpLocId] = useState('');

  // Issue form
  const [issCopyId, setIssCopyId] = useState('');
  const [issBorrowerType, setIssBorrowerType] = useState<'student' | 'staff'>('student');
  const [issStudentId, setIssStudentId] = useState('');
  const [issStaffId, setIssStaffId] = useState('');
  const [issDate, setIssDate] = useState(today);

  // Return modal
  const [returningLoan, setReturningLoan] = useState<LoanItem | null>(null);
  const [retDate, setRetDate] = useState(today);
  const [retOutcome, setRetOutcome] = useState<(typeof RETURN_OUTCOMES)[number]>('returned');
  const [retCharge, setRetCharge] = useState('');
  const [retRemarks, setRetRemarks] = useState('');

  // Reservation form
  const [rsvBookId, setRsvBookId] = useState('');
  const [rsvBorrowerType, setRsvBorrowerType] = useState<'student' | 'staff'>('student');
  const [rsvStudentId, setRsvStudentId] = useState('');
  const [rsvStaffId, setRsvStaffId] = useState('');

  // Fine waiver modal
  const [waivingFine, setWaivingFine] = useState<FineItem | null>(null);
  const [waiveAmt, setWaiveAmt] = useState('');
  const [waiveReason, setWaiveReason] = useState('');

  // Config quick adds
  const [catName, setCatName] = useState('');
  const [catCode, setCatCode] = useState('');
  const [locName, setLocName] = useState('');
  const [locCode, setLocCode] = useState('');

  const canConfig = can(currentUser, 'library.config.manage');
  const canCatalog = can(currentUser, 'library.catalog.manage');
  const canInventory = can(currentUser, 'library.inventory.manage');
  const canIssue = can(currentUser, 'library.circulation.issue');
  const canReturn = can(currentUser, 'library.circulation.return');
  const canRenew = can(currentUser, 'library.circulation.renew');
  const canReserve = can(currentUser, 'library.reservations.manage');
  const canFines = can(currentUser, 'library.fines.manage');
  const canReports = can(currentUser, 'library.reports.read');

  const loadBooks = useCallback(async () => {
    try {
      const qs = new URLSearchParams();
      if (bookSearch.trim()) qs.set('search', bookSearch.trim());
      const res = await apiRequest<{ items: BookListItem[] }>(`/api/library/books?${qs.toString()}`);
      setBooks(res.items);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load catalog.');
    }
  }, [bookSearch]);

  const loadRefs = useCallback(async () => {
    try {
      const res = await apiRequest<LibraryRefs>('/api/library/refs');
      setRefs(res);
    } catch {
      // ignore
    }
  }, []);

  const loadCopies = useCallback(async () => {
    try {
      const res = await apiRequest<{ items: CopyItem[] }>('/api/library/copies');
      setCopies(res.items);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load copies.');
    }
  }, []);

  const loadLoans = useCallback(async () => {
    try {
      const qs = loanFilter ? `?status=${encodeURIComponent(loanFilter)}` : '';
      const res = await apiRequest<{ items: LoanItem[] }>(`/api/library/loans${qs}`);
      setLoans(res.items);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load loans.');
    }
  }, [loanFilter]);

  const loadReservations = useCallback(async () => {
    try {
      const res = await apiRequest<{ items: ReservationItem[] }>('/api/library/reservations');
      setReservations(res.items);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load reservations.');
    }
  }, []);

  const loadFines = useCallback(async () => {
    try {
      const res = await apiRequest<{ items: FineItem[] }>('/api/library/fines');
      setFines(res.items);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load fines.');
    }
  }, []);

  const loadSettings = useCallback(async () => {
    try {
      setSettings(await apiRequest<LibrarySettings>('/api/library/settings'));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load settings.');
    }
  }, []);

  const loadReports = useCallback(async () => {
    if (!canReports) return;
    try {
      setReport(await apiRequest<LibraryReport>('/api/library/reports/summary'));
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load library report.');
    }
  }, [canReports]);

  useEffect(() => {
    void loadRefs();
    void loadBooks();
    if (!isStudentOrParent) {
      if (can(currentUser, 'students.read')) {
        void apiRequest<{ items: Array<{ id: string; fullName: string; studentCode: string }> }>(
          '/api/students?pageSize=100',
        )
          .then((r) => setStudents(r.items))
          .catch(() => {});
      }
      if (can(currentUser, 'staff.read')) {
        void apiRequest<{ items: Array<{ id: string; fullName: string; employeeCode: string }> }>(
          '/api/staff?pageSize=100',
        )
          .then((r) => setStaff(r.items))
          .catch(() => {});
      }
    }
  }, [currentUser, isStudentOrParent, loadRefs, loadBooks]);

  useEffect(() => {
    if (tab === 'inventory') void loadCopies();
    if (tab === 'circulation') {
      void loadLoans();
      void loadCopies();
    }
    if (tab === 'reservations') void loadReservations();
    if (tab === 'fines') void loadFines();
    if (tab === 'settings') void loadSettings();
    if (tab === 'reports') void loadReports();
  }, [tab, loadCopies, loadLoans, loadReservations, loadFines, loadSettings, loadReports]);

  async function handleCreateBook(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/library/books', {
        method: 'POST',
        body: JSON.stringify({
          title: bkTitle,
          isbn: bkIsbn || null,
          categoryId: bkCatId || null,
          authorId: bkAuthorId || null,
          publicationYear: bkYear ? Number(bkYear) : null,
          defaultLocationId: bkLocId || null,
        }),
      });
      setNotice('Book title added to catalog.');
      setBkTitle('');
      setBkIsbn('');
      setBkYear('');
      await loadBooks();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to add book.');
    }
  }

  async function handleRegisterCopy(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/library/copies', {
        method: 'POST',
        body: JSON.stringify({
          bookId: cpBookId,
          accessionNumber: cpAccession,
          locationId: cpLocId || null,
        }),
      });
      setNotice('Physical copy registered.');
      setCpAccession('');
      await loadCopies();
      await loadBooks();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to register copy.');
    }
  }

  async function handleIssue(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ dueDate: string }>('/api/library/loans/issue', {
        method: 'POST',
        body: JSON.stringify({
          copyId: issCopyId,
          borrowerType: issBorrowerType,
          studentId: issBorrowerType === 'student' ? issStudentId : null,
          staffId: issBorrowerType === 'staff' ? issStaffId : null,
          issueDate: issDate,
        }),
      });
      setNotice(`Book issued. Due date: ${res.dueDate}`);
      setIssCopyId('');
      await loadLoans();
      await loadCopies();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to issue book.');
    }
  }

  async function handleReturn(e: React.FormEvent) {
    e.preventDefault();
    if (!returningLoan) return;
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ lateDays: number; assessedFineTotal: number }>(
        `/api/library/loans/${returningLoan.id}/return`,
        {
          method: 'POST',
          body: JSON.stringify({
            returnDate: retDate,
            outcome: retOutcome,
            damageCharge: retCharge ? Number(retCharge) : undefined,
            remarks: retRemarks || null,
          }),
        },
      );
      setNotice(
        `Processed (${res.lateDays} late day(s)). Fine assessed: ${res.assessedFineTotal.toFixed(2)}.`,
      );
      setReturningLoan(null);
      setRetCharge('');
      setRetRemarks('');
      await loadLoans();
      await loadCopies();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to process return.');
    }
  }

  async function handleRenew(loanId: string) {
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ newDueDate: string }>(`/api/library/loans/${loanId}/renew`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Borrower renewal' }),
      });
      setNotice(`Loan renewed. New due date: ${res.newDueDate}`);
      await loadLoans();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to renew loan.');
    }
  }

  async function handleCreateReservation(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/library/reservations', {
        method: 'POST',
        body: JSON.stringify({
          bookId: rsvBookId,
          borrowerType: rsvBorrowerType,
          studentId: rsvBorrowerType === 'student' ? rsvStudentId : null,
          staffId: rsvBorrowerType === 'staff' ? rsvStaffId : null,
        }),
      });
      setNotice('Reservation queued.');
      await loadReservations();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to create reservation.');
    }
  }

  async function handleWaiveFine(e: React.FormEvent) {
    e.preventDefault();
    if (!waivingFine) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest(`/api/library/fines/${waivingFine.id}/waive`, {
        method: 'POST',
        body: JSON.stringify({ amount: Number(waiveAmt), reason: waiveReason }),
      });
      setNotice('Library fine waiver recorded.');
      setWaivingFine(null);
      setWaiveAmt('');
      setWaiveReason('');
      await loadFines();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to waive fine.');
    }
  }

  async function handleInvoiceFine(fineId: string) {
    setError(null);
    setNotice(null);
    try {
      const res = await apiRequest<{ invoiceNumber: string }>(`/api/library/fines/${fineId}/invoice`, {
        method: 'POST',
        body: JSON.stringify({ dueDate: today }),
      });
      setNotice(`Forwarded to Finance as invoice ${res.invoiceNumber}.`);
      await loadFines();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to invoice fine.');
    }
  }

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!settings) return;
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/library/settings', {
        method: 'PUT',
        body: JSON.stringify(settings),
      });
      setNotice('Library settings saved.');
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to save settings.');
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">Library management</h1>
        <p className="text-sm text-slate-600 mt-0.5">
          Catalog, physical copy inventory, row-locked circulation, reservation queue, and Finance-linked fine assessments.
        </p>
      </div>

      <div className="border-b border-slate-200 flex overflow-x-auto gap-6">
        {(
          [
            { key: 'catalog', label: 'Catalog' },
            ...(!isStudentOrParent ? [{ key: 'inventory', label: 'Inventory' }] : []),
            { key: 'circulation', label: isStudentOrParent ? 'My loans' : 'Issue & return' },
            { key: 'reservations', label: 'Reservations' },
            { key: 'fines', label: isStudentOrParent ? 'My fines' : 'Fines' },
            ...(canConfig ? [{ key: 'settings', label: 'Settings' }] : []),
            ...(canReports ? [{ key: 'reports', label: 'Reports' }] : []),
          ] as Array<{ key: LibraryTab; label: string }>
        ).map((t) => (
          <button
            key={t.key}
            type="button"
            onClick={() => setTab(t.key)}
            className={`pb-3 text-sm font-medium border-b-2 whitespace-nowrap ${
              tab === t.key
                ? 'border-blue-700 text-blue-700'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="p-3 text-sm text-rose-800 bg-rose-50 border border-rose-200 rounded-md">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3 text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md">
          {notice}
        </div>
      )}

      {tab === 'catalog' && (
        <div className="space-y-6">
          <div className="flex gap-2">
            <input
              value={bookSearch}
              onChange={(e) => setBookSearch(e.target.value)}
              placeholder="Search title, ISBN, or author..."
              className="px-3 py-2 text-sm border border-slate-300 rounded-md bg-white w-80"
            />
            <button
              type="button"
              onClick={() => void loadBooks()}
              className="px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md"
            >
              Search
            </button>
          </div>

          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {books.length === 0 ? (
              <p className="p-6 text-sm text-slate-500">No books found in catalog.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs font-medium text-slate-500">
                    <tr>
                      <th className="px-5 py-3">Title</th>
                      <th className="px-5 py-3">ISBN</th>
                      <th className="px-5 py-3">Category / Shelf</th>
                      <th className="px-5 py-3 text-right">Available / Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {books.map((b) => (
                      <tr key={b.id}>
                        <td className="px-5 py-3">
                          <p className="font-medium text-slate-900">{b.title}</p>
                          <p className="text-xs text-slate-500">
                            {b.authorName ?? 'Unknown author'}
                            {b.publicationYear ? ` · ${b.publicationYear}` : ''}
                          </p>
                        </td>
                        <td className="px-5 py-3 font-mono text-xs text-slate-600">{b.isbn ?? '—'}</td>
                        <td className="px-5 py-3 text-xs text-slate-600">
                          {b.categoryName ?? '—'}
                          {b.shelfCode ? ` · Shelf ${b.shelfCode}` : ''}
                        </td>
                        <td className="px-5 py-3 text-right font-mono text-xs tabular-nums">
                          {b.availableCopies} / {b.totalCopies}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {canCatalog && (
            <form onSubmit={(e) => void handleCreateBook(e)} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
                <BookPlus className="h-4 w-4" aria-hidden="true" />
                Add book title
              </h2>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
                <input required value={bkTitle} onChange={(e) => setBkTitle(e.target.value)} placeholder="Book title" className="px-3 py-2 text-xs border border-slate-300 rounded-md" />
                <input value={bkIsbn} onChange={(e) => setBkIsbn(e.target.value)} placeholder="ISBN (optional)" className="px-3 py-2 text-xs font-mono border border-slate-300 rounded-md" />
                <input type="number" value={bkYear} onChange={(e) => setBkYear(e.target.value)} placeholder="Publication year" className="px-3 py-2 text-xs border border-slate-300 rounded-md" />
                <select value={bkCatId} onChange={(e) => setBkCatId(e.target.value)} className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white">
                  <option value="">Category (optional)</option>
                  {refs.categories.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </select>
                <select value={bkAuthorId} onChange={(e) => setBkAuthorId(e.target.value)} className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white">
                  <option value="">Author (optional)</option>
                  {refs.authors.map((a) => <option key={a.id} value={a.id}>{a.full_name}</option>)}
                </select>
                <select value={bkLocId} onChange={(e) => setBkLocId(e.target.value)} className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white">
                  <option value="">Default shelf (optional)</option>
                  {refs.locations.map((l) => <option key={l.id} value={l.id}>{l.shelf_code} — {l.name}</option>)}
                </select>
              </div>
              <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md">
                Add to catalog
              </button>
            </form>
          )}
        </div>
      )}

      {tab === 'inventory' && !isStudentOrParent && (
        <div className="space-y-6">
          {canInventory && (
            <form onSubmit={(e) => void handleRegisterCopy(e)} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900">Register physical copy</h2>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
                <select required value={cpBookId} onChange={(e) => setCpBookId(e.target.value)} className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white">
                  <option value="">Select book title</option>
                  {books.map((b) => <option key={b.id} value={b.id}>{b.title}</option>)}
                </select>
                <input required value={cpAccession} onChange={(e) => setCpAccession(e.target.value)} placeholder="Unique accession # (e.g. ACC-1001)" className="px-3 py-2 text-xs font-mono border border-slate-300 rounded-md" />
                <select value={cpLocId} onChange={(e) => setCpLocId(e.target.value)} className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white">
                  <option value="">Shelf (optional)</option>
                  {refs.locations.map((l) => <option key={l.id} value={l.id}>{l.shelf_code} — {l.name}</option>)}
                </select>
                <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md">
                  Register copy
                </button>
              </div>
            </form>
          )}

          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {copies.length === 0 ? (
              <p className="p-6 text-sm text-slate-500">No physical copies registered yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="px-5 py-3">Accession #</th>
                      <th className="px-5 py-3">Title</th>
                      <th className="px-5 py-3">Shelf</th>
                      <th className="px-5 py-3">Status</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {copies.map((cp) => (
                      <tr key={cp.id}>
                        <td className="px-5 py-2.5 font-mono font-medium">{cp.accession_number}</td>
                        <td className="px-5 py-2.5 text-slate-900">{cp.title}</td>
                        <td className="px-5 py-2.5 text-slate-600">{cp.shelf_code ?? '—'}</td>
                        <td className="px-5 py-2.5 text-slate-700">{labelize(cp.status)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {tab === 'circulation' && (
        <div className="space-y-6">
          {canIssue && (
            <form onSubmit={(e) => void handleIssue(e)} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900">Issue book copy</h2>
              <div className="grid grid-cols-1 md:grid-cols-5 gap-2">
                <select required value={issCopyId} onChange={(e) => setIssCopyId(e.target.value)} className="px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white">
                  <option value="">Available copy</option>
                  {copies.filter((c) => c.status === 'available' || c.status === 'reserved').map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.accession_number} — {c.title}
                    </option>
                  ))}
                </select>
                <select value={issBorrowerType} onChange={(e) => setIssBorrowerType(e.target.value as 'student' | 'staff')} className="px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white">
                  <option value="student">Student</option>
                  <option value="staff">Staff</option>
                </select>
                {issBorrowerType === 'student' ? (
                  <select required value={issStudentId} onChange={(e) => setIssStudentId(e.target.value)} className="px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white">
                    <option value="">Select student</option>
                    {students.map((s) => <option key={s.id} value={s.id}>{s.fullName} ({s.studentCode})</option>)}
                  </select>
                ) : (
                  <select required value={issStaffId} onChange={(e) => setIssStaffId(e.target.value)} className="px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white">
                    <option value="">Select staff</option>
                    {staff.map((s) => <option key={s.id} value={s.id}>{s.fullName} ({s.employeeCode})</option>)}
                  </select>
                )}
                <input type="date" required value={issDate} onChange={(e) => setIssDate(e.target.value)} className="px-2.5 py-2 text-xs border border-slate-300 rounded-md" />
                <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md">
                  Issue copy
                </button>
              </div>
            </form>
          )}

          <div className="flex gap-2">
            <select value={loanFilter} onChange={(e) => setLoanFilter(e.target.value)} className="px-3 py-2 text-xs border border-slate-300 rounded-md bg-white">
              <option value="">All loans</option>
              <option value="issued">Currently issued</option>
              <option value="overdue">Overdue</option>
              <option value="returned">Returned</option>
            </select>
          </div>

          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {loans.length === 0 ? (
              <p className="p-6 text-sm text-slate-500">No circulation records found.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                    <tr>
                      <th className="px-4 py-3">Book / Copy</th>
                      <th className="px-4 py-3">Borrower</th>
                      <th className="px-4 py-3">Issue / Due</th>
                      <th className="px-4 py-3">Status</th>
                      <th className="px-4 py-3">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {loans.map((l) => (
                      <tr key={l.id}>
                        <td className="px-4 py-2.5">
                          <p className="font-medium text-slate-900">{l.title}</p>
                          <p className="font-mono text-slate-500">{l.accession_number}</p>
                        </td>
                        <td className="px-4 py-2.5">
                          {l.student_name ?? l.staff_name}
                          <span className="block text-slate-500 capitalize">{l.borrower_type}</span>
                        </td>
                        <td className="px-4 py-2.5 font-mono tabular-nums text-slate-600">
                          {l.issue_date} → {l.due_date}
                          {l.renewal_count > 0 ? ` (${l.renewal_count}× renewed)` : ''}
                        </td>
                        <td className="px-4 py-2.5">{labelize(l.status)}</td>
                        <td className="px-4 py-2.5 space-x-2 whitespace-nowrap">
                          {canRenew && l.status === 'issued' && (
                            <button type="button" onClick={() => void handleRenew(l.id)} className="text-blue-700 hover:underline">
                              Renew
                            </button>
                          )}
                          {canReturn && l.status === 'issued' && (
                            <button type="button" onClick={() => setReturningLoan(l)} className="inline-flex items-center gap-1 text-slate-800 font-medium hover:underline">
                              <RotateCcw className="h-3 w-3" aria-hidden="true" />
                              Return
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>
      )}

      {tab === 'reservations' && (
        <div className="space-y-6">
          {canReserve && (
            <form onSubmit={(e) => void handleCreateReservation(e)} className="bg-white border border-slate-200 rounded-lg p-5 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900">Queue reservation</h2>
              <div className="grid grid-cols-1 md:grid-cols-4 gap-2">
                <select required value={rsvBookId} onChange={(e) => setRsvBookId(e.target.value)} className="px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white">
                  <option value="">Select book title</option>
                  {books.map((b) => <option key={b.id} value={b.id}>{b.title}</option>)}
                </select>
                <select value={rsvBorrowerType} onChange={(e) => setRsvBorrowerType(e.target.value as 'student' | 'staff')} className="px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white">
                  <option value="student">Student</option>
                  <option value="staff">Staff</option>
                </select>
                {rsvBorrowerType === 'student' ? (
                  <select required value={rsvStudentId} onChange={(e) => setRsvStudentId(e.target.value)} className="px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white">
                    <option value="">Select student</option>
                    {students.map((s) => <option key={s.id} value={s.id}>{s.fullName}</option>)}
                  </select>
                ) : (
                  <select required value={rsvStaffId} onChange={(e) => setRsvStaffId(e.target.value)} className="px-2.5 py-2 text-xs border border-slate-300 rounded-md bg-white">
                    <option value="">Select staff</option>
                    {staff.map((s) => <option key={s.id} value={s.id}>{s.fullName}</option>)}
                  </select>
                )}
                <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md">
                  Reserve book
                </button>
              </div>
            </form>
          )}
          <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            {reservations.length === 0 ? (
              <p className="p-6 text-sm text-slate-500">No active reservations.</p>
            ) : (
              <ul className="divide-y divide-slate-200 text-xs">
                {reservations.map((r) => (
                  <li key={r.id} className="px-5 py-3 flex items-center justify-between gap-4">
                    <div>
                      <p className="font-medium text-slate-900">{r.title}</p>
                      <p className="text-slate-500">
                        {r.student_name ?? r.staff_name} · {labelize(r.status)}
                        {r.accession_number ? ` · Held copy ${r.accession_number}` : ''}
                      </p>
                    </div>
                    {canReserve && ['queued', 'ready'].includes(r.status) && (
                      confirmCancelResId === r.id ? (
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              setError(null);
                              void apiRequest(`/api/library/reservations/${r.id}/cancel`, { method: 'POST' })
                                .then(() => {
                                  setConfirmCancelResId(null);
                                  setNotice('Reservation cancelled.');
                                  return loadReservations();
                                })
                                .catch((err: unknown) => {
                                  setError(err instanceof ApiClientError ? err.message : 'Unable to cancel reservation.');
                                  setConfirmCancelResId(null);
                                });
                            }}
                            className="text-rose-700 font-semibold hover:underline"
                          >
                            Confirm
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmCancelResId(null)}
                            className="text-slate-600 hover:underline"
                          >
                            Keep
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmCancelResId(r.id)}
                          className="text-rose-700 hover:underline"
                        >
                          Cancel
                        </button>
                      )
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}

      {tab === 'fines' && (
        <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          {fines.length === 0 ? (
            <p className="p-6 text-sm text-slate-500">No library fine assessments recorded.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="px-5 py-3">Borrower / Book</th>
                    <th className="px-5 py-3">Type / Reason</th>
                    <th className="px-5 py-3 text-right">Amount / Waived</th>
                    <th className="px-5 py-3">Status / Finance Invoice</th>
                    <th className="px-5 py-3">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  {fines.map((f) => (
                    <tr key={f.id}>
                      <td className="px-5 py-3">
                        <p className="font-medium text-slate-900">{f.student_name ?? f.staff_name}</p>
                        <p className="text-slate-500">{f.title} · {f.accession_number}</p>
                      </td>
                      <td className="px-5 py-3">
                        {labelize(f.fine_type)}
                        <span className="block text-slate-500">{f.reason}</span>
                      </td>
                      <td className="px-5 py-3 text-right font-mono tabular-nums">
                        {Number(f.amount).toFixed(2)} / {Number(f.waived_amount).toFixed(2)}
                      </td>
                      <td className="px-5 py-3">
                        {labelize(f.status)}
                        {f.invoice_number ? ` · ${f.invoice_number}` : ''}
                      </td>
                      <td className="px-5 py-3 space-x-2 whitespace-nowrap">
                        {canFines && f.status === 'assessed' && (
                          <>
                            <button type="button" onClick={() => setWaivingFine(f)} className="text-slate-700 hover:underline">
                              Waive
                            </button>
                            {f.borrower_type === 'student' && (
                              <button type="button" onClick={() => void handleInvoiceFine(f.id)} className="text-blue-700 font-medium hover:underline">
                                Invoice in Finance
                              </button>
                            )}
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      {tab === 'settings' && canConfig && settings && (
        <div className="space-y-6">
          <form onSubmit={(e) => void handleSaveSettings(e)} className="bg-white border border-slate-200 rounded-lg p-6 space-y-4">
            <h2 className="text-sm font-semibold text-slate-900 flex items-center gap-1.5">
              <Settings className="h-4 w-4" aria-hidden="true" />
              Library profile & borrowing policies
            </h2>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3 text-xs">
              <label className="col-span-2 space-y-1">
                <span>Library name</span>
                <input value={settings.libraryName} onChange={(e) => setSettings({ ...settings, libraryName: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-md" />
              </label>
              <label className="space-y-1">
                <span>Student max books</span>
                <input type="number" value={settings.studentMaxBooks} onChange={(e) => setSettings({ ...settings, studentMaxBooks: Number(e.target.value) })} className="w-full px-3 py-2 border border-slate-300 rounded-md" />
              </label>
              <label className="space-y-1">
                <span>Staff max books</span>
                <input type="number" value={settings.staffMaxBooks} onChange={(e) => setSettings({ ...settings, staffMaxBooks: Number(e.target.value) })} className="w-full px-3 py-2 border border-slate-300 rounded-md" />
              </label>
              <label className="space-y-1">
                <span>Student loan days</span>
                <input type="number" value={settings.studentLoanDays} onChange={(e) => setSettings({ ...settings, studentLoanDays: Number(e.target.value) })} className="w-full px-3 py-2 border border-slate-300 rounded-md" />
              </label>
              <label className="space-y-1">
                <span>Staff loan days</span>
                <input type="number" value={settings.staffLoanDays} onChange={(e) => setSettings({ ...settings, staffLoanDays: Number(e.target.value) })} className="w-full px-3 py-2 border border-slate-300 rounded-md" />
              </label>
              <label className="space-y-1">
                <span>Max renewals</span>
                <input type="number" value={settings.maxRenewals} onChange={(e) => setSettings({ ...settings, maxRenewals: Number(e.target.value) })} className="w-full px-3 py-2 border border-slate-300 rounded-md" />
              </label>
              <label className="space-y-1">
                <span>Grace days</span>
                <input type="number" value={settings.gracePeriodDays} onChange={(e) => setSettings({ ...settings, gracePeriodDays: Number(e.target.value) })} className="w-full px-3 py-2 border border-slate-300 rounded-md" />
              </label>
              <label className="space-y-1">
                <span>Daily late fee</span>
                <input type="number" step="0.01" value={settings.dailyLateFee} onChange={(e) => setSettings({ ...settings, dailyLateFee: Number(e.target.value) })} className="w-full px-3 py-2 border border-slate-300 rounded-md" />
              </label>
              <label className="space-y-1">
                <span>Max late fee</span>
                <input type="number" step="0.01" value={settings.maxLateFee} onChange={(e) => setSettings({ ...settings, maxLateFee: Number(e.target.value) })} className="w-full px-3 py-2 border border-slate-300 rounded-md" />
              </label>
              <label className="space-y-1">
                <span>Lost book charge</span>
                <input type="number" step="0.01" value={settings.defaultLostCharge} onChange={(e) => setSettings({ ...settings, defaultLostCharge: Number(e.target.value) })} className="w-full px-3 py-2 border border-slate-300 rounded-md" />
              </label>
              <label className="space-y-1">
                <span>Damage charge</span>
                <input type="number" step="0.01" value={settings.defaultDamageCharge} onChange={(e) => setSettings({ ...settings, defaultDamageCharge: Number(e.target.value) })} className="w-full px-3 py-2 border border-slate-300 rounded-md" />
              </label>
            </div>
            <div className="flex items-center justify-between pt-2">
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input type="checkbox" checked={settings.blockOnOverdue} onChange={(e) => setSettings({ ...settings, blockOnOverdue: e.target.checked })} />
                Block issuing new books to borrowers with overdue loans
              </label>
              <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md">
                Save policy
              </button>
            </div>
          </form>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setError(null);
                void apiRequest('/api/library/categories', { method: 'POST', body: JSON.stringify({ name: catName, code: catCode }) })
                  .then(() => {
                    setCatName('');
                    setCatCode('');
                    setNotice('Category added.');
                    return loadRefs();
                  })
                  .catch((err: unknown) => {
                    setError(err instanceof ApiClientError ? err.message : 'Unable to add category.');
                  });
              }}
              className="bg-white border border-slate-200 rounded-lg p-4 space-y-2"
            >
              <p className="text-xs font-semibold text-slate-900">Add category</p>
              <div className="flex gap-2">
                <input required value={catName} onChange={(e) => setCatName(e.target.value)} placeholder="Science" className="flex-1 px-2.5 py-1.5 text-xs border border-slate-300 rounded-md" />
                <input required value={catCode} onChange={(e) => setCatCode(e.target.value)} placeholder="SCI" className="w-24 px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md" />
                <button type="submit" className="px-3 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md">Add</button>
              </div>
            </form>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                setError(null);
                void apiRequest('/api/library/locations', { method: 'POST', body: JSON.stringify({ name: locName, shelfCode: locCode }) })
                  .then(() => {
                    setLocName('');
                    setLocCode('');
                    setNotice('Shelf location added.');
                    return loadRefs();
                  })
                  .catch((err: unknown) => {
                    setError(err instanceof ApiClientError ? err.message : 'Unable to add shelf location.');
                  });
              }}
              className="bg-white border border-slate-200 rounded-lg p-4 space-y-2"
            >
              <p className="text-xs font-semibold text-slate-900">Add shelf / location</p>
              <div className="flex gap-2">
                <input required value={locName} onChange={(e) => setLocName(e.target.value)} placeholder="Main Hall Rack A" className="flex-1 px-2.5 py-1.5 text-xs border border-slate-300 rounded-md" />
                <input required value={locCode} onChange={(e) => setLocCode(e.target.value)} placeholder="A-1" className="w-24 px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md" />
                <button type="submit" className="px-3 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md">Add</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {tab === 'reports' && canReports && report && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-slate-500">Titles / Copies</p>
              <p className="text-lg font-mono font-semibold tabular-nums mt-1">
                {report.summary.totalTitles} / {report.summary.totalCopies}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-slate-500">Available / Issued</p>
              <p className="text-lg font-mono font-semibold tabular-nums mt-1">
                {report.summary.availableCopies} / {report.summary.issuedCopies}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-slate-500">Overdue / Lost & damaged</p>
              <p className="text-lg font-mono font-semibold tabular-nums mt-1">
                {report.summary.overdueLoans} / {report.summary.lostDamagedCopies}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-lg p-4">
              <p className="text-xs text-slate-500">Fines assessed / waived</p>
              <p className="text-lg font-mono font-semibold tabular-nums mt-1">
                {report.summary.totalFinesAssessed.toFixed(2)} / {report.summary.totalFinesWaived.toFixed(2)}
              </p>
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            <section className="bg-white border border-slate-200 rounded-lg p-5">
              <h3 className="text-sm font-semibold text-slate-900 mb-3">Inventory by category</h3>
              <ul className="divide-y divide-slate-200 text-xs">
                {report.byCategory.map((c) => (
                  <li key={c.category_name} className="py-2 flex justify-between">
                    <span>{c.category_name}</span>
                    <span className="font-mono tabular-nums">{c.book_count} titles · {c.copy_count} copies</span>
                  </li>
                ))}
              </ul>
            </section>
            <section className="bg-white border border-slate-200 rounded-lg p-5">
              <h3 className="text-sm font-semibold text-slate-900 mb-3">Most circulated books</h3>
              <ul className="divide-y divide-slate-200 text-xs">
                {report.popularBooks.length === 0 ? (
                  <li className="py-2 text-slate-500">No loans recorded yet.</li>
                ) : (
                  report.popularBooks.map((p) => (
                    <li key={p.title} className="py-2 flex justify-between">
                      <span>{p.title}</span>
                      <span className="font-mono tabular-nums">{p.loan_count} loans</span>
                    </li>
                  ))
                )}
              </ul>
            </section>
          </div>
        </div>
      )}

      {returningLoan && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form onSubmit={(e) => void handleReturn(e)} className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-md space-y-3">
            <h3 className="text-base font-semibold text-slate-900">Return book</h3>
            <p className="text-xs text-slate-600">{returningLoan.title} ({returningLoan.accession_number})</p>
            <div className="grid grid-cols-2 gap-2 text-xs">
              <input type="date" required value={retDate} onChange={(e) => setRetDate(e.target.value)} className="px-2.5 py-2 border border-slate-300 rounded-md" />
              <select value={retOutcome} onChange={(e) => setRetOutcome(e.target.value as (typeof RETURN_OUTCOMES)[number])} className="px-2.5 py-2 border border-slate-300 rounded-md bg-white">
                {RETURN_OUTCOMES.map((o) => <option key={o} value={o}>{labelize(o)}</option>)}
              </select>
            </div>
            {retOutcome !== 'returned' && (
              <input type="number" step="0.01" min="0" value={retCharge} onChange={(e) => setRetCharge(e.target.value)} placeholder="Lost/damage charge (optional override)" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md" />
            )}
            <input value={retRemarks} onChange={(e) => setRetRemarks(e.target.value)} placeholder="Condition / remarks" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setReturningLoan(null)} className="px-3 py-2 text-xs border border-slate-300 rounded-md">Cancel</button>
              <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md">Confirm return</button>
            </div>
          </form>
        </div>
      )}

      {waivingFine && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form onSubmit={(e) => void handleWaiveFine(e)} className="bg-white border border-slate-200 rounded-lg p-6 w-full max-w-md space-y-3">
            <h3 className="text-base font-semibold text-slate-900">Waive library fine</h3>
            <input type="number" step="0.01" min="0.01" required value={waiveAmt} onChange={(e) => setWaiveAmt(e.target.value)} placeholder="Waiver amount" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md" />
            <textarea required minLength={3} value={waiveReason} onChange={(e) => setWaiveReason(e.target.value)} placeholder="Mandatory waiver reason" className="w-full px-3 py-2 text-xs border border-slate-300 rounded-md" />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setWaivingFine(null)} className="px-3 py-2 text-xs border border-slate-300 rounded-md">Cancel</button>
              <button type="submit" className="px-4 py-2 text-xs font-medium text-white bg-blue-700 rounded-md">Apply waiver</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
