import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { BarChart3, Download, Printer, RefreshCw, Settings2 } from 'lucide-react';
import type { AuthenticatedUser } from '../../../shared/schemas/auth.ts';
import { DATE_FORMATS, type ExportDataset } from '../../../shared/schemas/settings.ts';
import { apiRequest, ApiClientError } from '../../lib/api.ts';
import { can } from '../../lib/permissions.ts';

interface ReportsSettingsViewProps {
  currentUser: AuthenticatedUser;
}

type TabKey = 'summary' | 'exports' | 'settings';

interface OverviewReport {
  generatedAt: string;
  students: { total: number; active: number };
  staff: { total: number; active: number; teachers: number };
  academics: { active_classes: number; active_sections: number; current_year: string | null };
  attendanceToday: {
    total_marked: number;
    present_count: number;
    absent_count: number;
    late_count: number;
  };
  exams: { total: number; published: number };
  finance: {
    net_billed: string;
    total_collected: string;
    total_outstanding: string;
    invoice_count: number;
  };
  library: {
    total_titles: number;
    total_copies: number;
    active_loans: number;
    overdue_loans: number;
  };
  transport: { active_vehicles: number; active_routes: number; active_passengers: number };
  communications: { published_announcements: number; active_events: number };
}

interface ExportHistoryItem {
  id: string;
  dataset: string;
  row_count: number;
  created_at: string;
  exported_by_name: string | null;
}

interface SchoolSettings {
  schoolName: string;
  schoolCode: string | null;
  tagline: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  website: string | null;
  logoUrl: string | null;
  timezone: string;
  currencyCode: string;
  currencySymbol: string;
  dateFormat: (typeof DATE_FORMATS)[number];
  allowMultipleActiveAcademicYears: boolean;
  reportFooterText: string | null;
  updatedAt: string | null;
}

const EXPORT_ITEMS: Array<{
  dataset: ExportDataset;
  label: string;
  description: string;
  requiresAudit?: boolean;
}> = [
  { dataset: 'students', label: 'Students directory', description: 'Codes, admission numbers, demographics, and lifecycle status.' },
  { dataset: 'staff', label: 'Teachers & staff', description: 'Employee codes, departments, designations, and contact info.' },
  { dataset: 'invoices', label: 'Fee invoices', description: 'Billing periods, subtotal, discount, net, paid, and balance amounts.' },
  { dataset: 'payments', label: 'Fee payments', description: 'Sequential receipts, payment methods, dates, and status.' },
  { dataset: 'library-books', label: 'Library catalog', description: 'Book metadata with total and currently available copy counts.' },
  { dataset: 'attendance', label: 'Student attendance', description: 'Daily attendance marks by class, section, and student.' },
  {
    dataset: 'audit-logs',
    label: 'Security audit logs',
    description: 'Event trail including actor, target, severity, and IP address.',
    requiresAudit: true,
  },
];

export function ReportsSettingsView({ currentUser }: ReportsSettingsViewProps) {
  const canReadReports = can(currentUser, 'reports.read');
  const canExport = can(currentUser, 'reports.export');
  const canManageSettings = can(currentUser, 'settings.manage');
  const canReadAudit = can(currentUser, 'audit.read');

  const initialTab: TabKey = canReadReports
    ? 'summary'
    : canExport
      ? 'exports'
      : 'settings';

  const [tab, setTab] = useState<TabKey>(initialTab);
  const [overview, setOverview] = useState<OverviewReport | null>(null);
  const [exportHistory, setExportHistory] = useState<ExportHistoryItem[]>([]);
  const [currencySymbol, setCurrencySymbol] = useState('$');
  const [downloading, setDownloading] = useState<ExportDataset | null>(null);

  const [settings, setSettings] = useState<SchoolSettings>({
    schoolName: 'School Monitor',
    schoolCode: '',
    tagline: '',
    address: '',
    phone: '',
    email: '',
    website: '',
    logoUrl: '',
    timezone: 'UTC',
    currencyCode: 'USD',
    currencySymbol: '$',
    dateFormat: 'YYYY-MM-DD',
    allowMultipleActiveAcademicYears: false,
    reportFooterText: '',
    updatedAt: null,
  });

  const [loading, setLoading] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const s = await apiRequest<SchoolSettings>('/api/settings');
      setCurrencySymbol(s.currencySymbol || '$');
      if (tab === 'summary' && canReadReports) {
        const rep = await apiRequest<OverviewReport>('/api/reports/overview');
        setOverview(rep);
      } else if (tab === 'exports' && canExport) {
        const hist = await apiRequest<{ items: ExportHistoryItem[] }>('/api/reports/exports/history');
        setExportHistory(hist.items);
      } else if (tab === 'settings' && canManageSettings) {
        setSettings({
          ...s,
          schoolCode: s.schoolCode ?? '',
          tagline: s.tagline ?? '',
          address: s.address ?? '',
          phone: s.phone ?? '',
          email: s.email ?? '',
          website: s.website ?? '',
          logoUrl: s.logoUrl ?? '',
          reportFooterText: s.reportFooterText ?? '',
        });
      }
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Unable to load reports and settings.');
    } finally {
      setLoading(false);
    }
  }, [tab, canReadReports, canExport, canManageSettings]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleExport(dataset: ExportDataset) {
    setDownloading(dataset);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`/api/reports/export/${dataset}`, {
        method: 'GET',
        credentials: 'include',
        headers: { 'X-Requested-With': 'XMLHttpRequest' },
      });
      if (!res.ok) {
        let msg = `Export failed (${res.status}).`;
        try {
          const json = await res.json();
          if (json?.error?.message) msg = json.error.message;
        } catch {
          // ignore non-JSON body
        }
        throw new Error(msg);
      }
      const blob = await res.blob();
      const cd = res.headers.get('content-disposition') ?? '';
      const match = cd.match(/filename="([^"]+)"/);
      const filename = match?.[1] ?? `school-monitor-${dataset}.csv`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      setNotice(`Downloaded ${filename}.`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'CSV export failed.');
    } finally {
      setDownloading(null);
    }
  }

  async function handleSaveSettings(e: FormEvent) {
    e.preventDefault();
    setSavingSettings(true);
    setError(null);
    setNotice(null);
    try {
      await apiRequest('/api/settings', {
        method: 'PUT',
        body: JSON.stringify({
          schoolName: settings.schoolName,
          schoolCode: settings.schoolCode || null,
          tagline: settings.tagline || null,
          address: settings.address || null,
          phone: settings.phone || null,
          email: settings.email || null,
          website: settings.website || null,
          logoUrl: settings.logoUrl || null,
          timezone: settings.timezone,
          currencyCode: settings.currencyCode,
          currencySymbol: settings.currencySymbol,
          dateFormat: settings.dateFormat,
          allowMultipleActiveAcademicYears: settings.allowMultipleActiveAcademicYears,
          reportFooterText: settings.reportFooterText || null,
        }),
      });
      setNotice('Institutional settings saved.');
      await loadData();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to save settings.');
    } finally {
      setSavingSettings(false);
    }
  }

  const tabs: Array<{ key: TabKey; label: string; icon: typeof BarChart3; show: boolean }> = [
    { key: 'summary', label: 'Executive summary', icon: BarChart3, show: canReadReports },
    { key: 'exports', label: 'CSV exports', icon: Download, show: canExport },
    { key: 'settings', label: 'School settings', icon: Settings2, show: canManageSettings },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 print:hidden">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
            Reports &amp; settings
          </h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Live SQL-aggregated institutional metrics, formula-safe CSV exports, and school profile configuration.
          </p>
        </div>
        {tab === 'summary' && canReadReports && (
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void loadData()}
              className="inline-flex items-center gap-2 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 rounded-md"
            >
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              Refresh
            </button>
            <button
              type="button"
              onClick={() => window.print()}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-white bg-blue-700 hover:bg-blue-800 rounded-md"
            >
              <Printer className="h-3.5 w-3.5" aria-hidden="true" />
              Print report
            </button>
          </div>
        )}
      </div>

      <div className="border-b border-slate-200 flex gap-6 overflow-x-auto print:hidden">
        {tabs
          .filter((t) => t.show)
          .map(({ key, label, icon: Icon }) => (
            <button
              key={key}
              type="button"
              onClick={() => {
                setTab(key);
                setError(null);
                setNotice(null);
              }}
              className={`pb-3 text-sm font-medium inline-flex items-center gap-2 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
                tab === key
                  ? 'border-blue-700 text-blue-700'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon className="h-4 w-4" aria-hidden="true" />
              {label}
            </button>
          ))}
      </div>

      {error && (
        <div className="p-3.5 text-sm text-red-800 bg-red-50 border border-red-200 rounded-md">
          {error}
        </div>
      )}
      {notice && (
        <div className="p-3.5 text-sm text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-md">
          {notice}
        </div>
      )}

      {/* Executive Summary Tab */}
      {tab === 'summary' && canReadReports && (
        <div className="space-y-6">
          {loading && !overview ? (
            <p className="text-sm text-slate-500">Running institutional SQL aggregates…</p>
          ) : overview ? (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                <div className="bg-white border border-slate-200 rounded-lg p-5">
                  <p className="text-xs text-slate-500">Active students</p>
                  <p className="font-mono text-2xl font-semibold tabular-nums text-slate-900 mt-1">
                    {overview.students.active}
                  </p>
                  <p className="text-xs text-slate-500 mt-1">
                    Total records: {overview.students.total}
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-5">
                  <p className="text-xs text-slate-500">Active staff &amp; faculty</p>
                  <p className="font-mono text-2xl font-semibold tabular-nums text-slate-900 mt-1">
                    {overview.staff.active}
                  </p>
                  <p className="text-xs text-slate-500 mt-1">
                    Teachers: {overview.staff.teachers} · Total: {overview.staff.total}
                  </p>
                </div>
                <div className="bg-white border border-slate-200 rounded-lg p-5">
                  <p className="text-xs text-slate-500">Fee collection</p>
                  <p className="font-mono text-2xl font-semibold tabular-nums text-slate-900 mt-1">
                    {currencySymbol}
                    {Number(overview.finance.total_collected).toLocaleString(undefined, {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}
                  </p>
                  <p className="text-xs text-slate-500 mt-1">
                    Outstanding: {currencySymbol}
                    {Number(overview.finance.total_outstanding).toLocaleString(undefined, {
                      minimumFractionDigits: 2,
                      maximumFractionDigits: 2,
                    })}
                  </p>
                </div>
              </div>

              <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-900">
                    Cross-module operational snapshot
                  </h2>
                  <span className="font-mono text-xs tabular-nums text-slate-500">
                    Generated {new Date(overview.generatedAt).toLocaleString()}
                  </span>
                </div>
                <div className="divide-y divide-slate-200 text-sm">
                  <div className="px-6 py-3 grid grid-cols-1 md:grid-cols-12 gap-2">
                    <span className="md:col-span-4 font-medium text-slate-900">Academics</span>
                    <span className="md:col-span-8 text-slate-600 font-mono text-xs tabular-nums">
                      Current year: {overview.academics.current_year ?? 'None set'} · Active classes:{' '}
                      {overview.academics.active_classes} · Sections:{' '}
                      {overview.academics.active_sections}
                    </span>
                  </div>
                  <div className="px-6 py-3 grid grid-cols-1 md:grid-cols-12 gap-2">
                    <span className="md:col-span-4 font-medium text-slate-900">
                      Attendance today
                    </span>
                    <span className="md:col-span-8 text-slate-600 font-mono text-xs tabular-nums">
                      Marked: {overview.attendanceToday.total_marked} · Present:{' '}
                      {overview.attendanceToday.present_count} · Absent:{' '}
                      {overview.attendanceToday.absent_count} · Late:{' '}
                      {overview.attendanceToday.late_count}
                    </span>
                  </div>
                  <div className="px-6 py-3 grid grid-cols-1 md:grid-cols-12 gap-2">
                    <span className="md:col-span-4 font-medium text-slate-900">Examinations</span>
                    <span className="md:col-span-8 text-slate-600 font-mono text-xs tabular-nums">
                      Active exams: {overview.exams.total} · Published: {overview.exams.published}
                    </span>
                  </div>
                  <div className="px-6 py-3 grid grid-cols-1 md:grid-cols-12 gap-2">
                    <span className="md:col-span-4 font-medium text-slate-900">Finance ledger</span>
                    <span className="md:col-span-8 text-slate-600 font-mono text-xs tabular-nums">
                      Invoices: {overview.finance.invoice_count} · Net billed: {currencySymbol}
                      {Number(overview.finance.net_billed).toFixed(2)} · Collected: {currencySymbol}
                      {Number(overview.finance.total_collected).toFixed(2)}
                    </span>
                  </div>
                  <div className="px-6 py-3 grid grid-cols-1 md:grid-cols-12 gap-2">
                    <span className="md:col-span-4 font-medium text-slate-900">Library</span>
                    <span className="md:col-span-8 text-slate-600 font-mono text-xs tabular-nums">
                      Titles: {overview.library.total_titles} · Copies:{' '}
                      {overview.library.total_copies} · Active loans:{' '}
                      {overview.library.active_loans} · Overdue: {overview.library.overdue_loans}
                    </span>
                  </div>
                  <div className="px-6 py-3 grid grid-cols-1 md:grid-cols-12 gap-2">
                    <span className="md:col-span-4 font-medium text-slate-900">Transport</span>
                    <span className="md:col-span-8 text-slate-600 font-mono text-xs tabular-nums">
                      Active vehicles: {overview.transport.active_vehicles} · Routes:{' '}
                      {overview.transport.active_routes} · Passengers:{' '}
                      {overview.transport.active_passengers}
                    </span>
                  </div>
                  <div className="px-6 py-3 grid grid-cols-1 md:grid-cols-12 gap-2">
                    <span className="md:col-span-4 font-medium text-slate-900">Communication</span>
                    <span className="md:col-span-8 text-slate-600 font-mono text-xs tabular-nums">
                      Published announcements: {overview.communications.published_announcements} ·
                      Active calendar events: {overview.communications.active_events}
                    </span>
                  </div>
                </div>
              </div>
            </>
          ) : null}
        </div>
      )}

      {/* Exports Tab */}
      {tab === 'exports' && canExport && (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-lg divide-y divide-slate-200">
            {EXPORT_ITEMS.filter((i) => !i.requiresAudit || canReadAudit).map((item) => (
              <div
                key={item.dataset}
                className="p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3"
              >
                <div>
                  <h3 className="text-sm font-medium text-slate-900">{item.label}</h3>
                  <p className="text-xs text-slate-500 mt-0.5">{item.description}</p>
                </div>
                <button
                  type="button"
                  disabled={downloading === item.dataset}
                  onClick={() => void handleExport(item.dataset)}
                  className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-md whitespace-nowrap shrink-0"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  {downloading === item.dataset ? 'Preparing…' : 'Export CSV'}
                </button>
              </div>
            ))}
          </div>

          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200">
              <h2 className="text-sm font-semibold text-slate-900">Recent export history</h2>
            </div>
            {exportHistory.length === 0 ? (
              <p className="p-5 text-sm text-slate-500">No CSV exports recorded yet.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 text-xs text-slate-500 bg-slate-50">
                      <th className="py-2.5 px-4 font-medium">Dataset</th>
                      <th className="py-2.5 px-4 font-medium">Rows</th>
                      <th className="py-2.5 px-4 font-medium">Exported by</th>
                      <th className="py-2.5 px-4 font-medium">Timestamp</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {exportHistory.map((h) => (
                      <tr key={h.id}>
                        <td className="py-2.5 px-4 font-medium text-slate-900">{h.dataset}</td>
                        <td className="py-2.5 px-4 font-mono text-xs tabular-nums text-slate-600">
                          {h.row_count}
                        </td>
                        <td className="py-2.5 px-4 text-slate-600">{h.exported_by_name ?? '—'}</td>
                        <td className="py-2.5 px-4 font-mono text-xs tabular-nums text-slate-500">
                          {new Date(h.created_at).toLocaleString()}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Settings Tab */}
      {tab === 'settings' && canManageSettings && (
        <form
          onSubmit={(e) => void handleSaveSettings(e)}
          className="bg-white border border-slate-200 rounded-lg p-6 space-y-6"
        >
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>School name</span>
              <input
                required
                value={settings.schoolName}
                onChange={(e) => setSettings((s) => ({ ...s, schoolName: e.target.value }))}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>School code</span>
              <input
                value={settings.schoolCode ?? ''}
                onChange={(e) => setSettings((s) => ({ ...s, schoolCode: e.target.value }))}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700 md:col-span-2">
              <span>Tagline / motto</span>
              <input
                value={settings.tagline ?? ''}
                onChange={(e) => setSettings((s) => ({ ...s, tagline: e.target.value }))}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700 md:col-span-2">
              <span>Address</span>
              <textarea
                rows={2}
                value={settings.address ?? ''}
                onChange={(e) => setSettings((s) => ({ ...s, address: e.target.value }))}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Official phone</span>
              <input
                value={settings.phone ?? ''}
                onChange={(e) => setSettings((s) => ({ ...s, phone: e.target.value }))}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Official email</span>
              <input
                type="email"
                value={settings.email ?? ''}
                onChange={(e) => setSettings((s) => ({ ...s, email: e.target.value }))}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Website URL</span>
              <input
                type="url"
                placeholder="https://"
                value={settings.website ?? ''}
                onChange={(e) => setSettings((s) => ({ ...s, website: e.target.value }))}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Logo URL (optional)</span>
              <input
                type="url"
                placeholder="https://"
                value={settings.logoUrl ?? ''}
                onChange={(e) => setSettings((s) => ({ ...s, logoUrl: e.target.value }))}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Timezone</span>
              <input
                required
                value={settings.timezone}
                onChange={(e) => setSettings((s) => ({ ...s, timezone: e.target.value }))}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Date format</span>
              <select
                value={settings.dateFormat}
                onChange={(e) =>
                  setSettings((s) => ({
                    ...s,
                    dateFormat: e.target.value as (typeof DATE_FORMATS)[number],
                  }))
                }
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              >
                {DATE_FORMATS.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Currency code (ISO 4217)</span>
              <input
                required
                maxLength={3}
                value={settings.currencyCode}
                onChange={(e) =>
                  setSettings((s) => ({ ...s, currencyCode: e.target.value.toUpperCase() }))
                }
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-md"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700">
              <span>Currency symbol</span>
              <input
                required
                maxLength={6}
                value={settings.currencySymbol}
                onChange={(e) => setSettings((s) => ({ ...s, currencySymbol: e.target.value }))}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </label>
            <label className="block space-y-1 text-xs font-medium text-slate-700 md:col-span-2">
              <span>Printed report footer text</span>
              <input
                value={settings.reportFooterText ?? ''}
                onChange={(e) => setSettings((s) => ({ ...s, reportFooterText: e.target.value }))}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-md"
              />
            </label>
            <label className="flex items-center gap-2.5 text-sm text-slate-700 md:col-span-2">
              <input
                type="checkbox"
                checked={settings.allowMultipleActiveAcademicYears}
                onChange={(e) =>
                  setSettings((s) => ({
                    ...s,
                    allowMultipleActiveAcademicYears: e.target.checked,
                  }))
                }
                className="h-4 w-4 rounded border-slate-300 text-blue-700 focus:ring-blue-600"
              />
              Allow multiple concurrent active academic years
            </label>
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-slate-200">
            <p className="text-xs text-slate-500">
              {settings.updatedAt
                ? `Last updated ${new Date(settings.updatedAt).toLocaleString()}`
                : 'Using default configuration'}
            </p>
            <button
              type="submit"
              disabled={savingSettings}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-50 rounded-md"
            >
              {savingSettings ? 'Saving…' : 'Save settings'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
