import type { AuthenticatedUser } from '../../shared/schemas/auth.ts';

interface OverviewViewProps {
  user: AuthenticatedUser;
}

const FOUNDATION_ITEMS = [
  {
    layer: 'Phase 0 · Foundation',
    detail: 'React 19, Express 5, native pg pool, checksum SQL migrations, Zod, CSRF, scrypt sessions',
  },
  {
    layer: 'Module 1 · Users & RBAC',
    detail: 'User directory, lifecycle activation/deactivation, password reset, session revocation, role-permission matrix, and audit logs',
  },
  {
    layer: 'Module 2 · Students & Guardians',
    detail: 'Admissions, Student 360° profile, multi-student guardians, protected documents, CSV bulk import, and historical placement lifecycle',
  },
  {
    layer: 'Module 3 · Teachers & Staff',
    detail: 'Faculty and non-teaching directory, optional user account links, qualifications, protected documents, and append-only employment history',
  },
  {
    layer: 'Module 4 · Academics & Routines',
    detail: 'Academic years, classes, sections with capacities, subjects, history-preserving teacher assignments, and conflict-checked weekly timetables',
  },
  {
    layer: 'Module 5 · Attendance',
    detail: 'Daily student section roll call, sheet locking, staff check-in/out attendance, and SQL-aggregated attendance rate summaries',
  },
  {
    layer: 'Module 6 · Examinations & Report Cards',
    detail: 'Configurable grading scales, conflict-checked exam schedules, assessment components, marks workflow with corrections audit, GPA/ranking, and printable report cards',
  },
  {
    layer: 'Module 7 · Fees & Finance',
    detail: 'Fee categories and structures, duplicate-safe bulk invoicing, sequential receipts, audited waivers, payment reversals, and immutable financial ledger',
  },
  {
    layer: 'Module 8 · Library Management',
    detail: 'Separate book catalog and copy inventory, unique accession numbers, row-locked circulation, reservation queue, and Finance-linked fine assessments',
  },
  {
    layer: 'Module 9 · Transport Management',
    detail: 'Fleet vehicles, routes, pickup/drop stops, capacity-checked student and staff assignments, and vehicle maintenance logs',
  },
  {
    layer: 'Module 10 · Communication & Calendar',
    detail: 'Audience-scoped announcements with draft/schedule/publish/archive history, unified academic calendar, personal inbox notifications, and external delivery adapter',
  },
  {
    layer: 'Module 11 · Reports, Exports & Settings',
    detail: 'Live cross-module SQL summary reports, formula-safe CSV exports with audit history, and institutional profile settings',
  },
];

const UPCOMING_PHASES = [
  'Final production audit, live PostgreSQL migration verification, and release readiness',
];

function formatDate(iso: string | null): string {
  if (!iso) return 'First session';
  return new Date(iso).toLocaleString();
}

export function OverviewView({ user }: OverviewViewProps) {
  return (
    <div className="space-y-8">
      <section className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-slate-900">
          Workspace overview
        </h1>
        <p className="text-sm text-slate-600">
          Signed in as <span className="font-medium text-slate-900">{user.fullName}</span>
          <span aria-hidden="true" className="mx-2 text-slate-300">
            ·
          </span>
          <span className="capitalize">{user.role}</span>
          <span aria-hidden="true" className="mx-2 text-slate-300">
            ·
          </span>
          <span className="font-mono text-xs tabular-nums text-slate-500">
            {formatDate(user.lastLoginAt)}
          </span>
        </p>
      </section>

      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200">
          <h2 className="text-sm font-semibold text-slate-900">Implemented modules</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Completed backend and frontend modules wired to PostgreSQL.
          </p>
        </div>
        <div className="divide-y divide-slate-200">
          {FOUNDATION_ITEMS.map((item) => (
            <div
              key={item.layer}
              className="px-6 py-3.5 grid grid-cols-1 md:grid-cols-12 gap-2 md:gap-6 items-baseline text-sm"
            >
              <span className="md:col-span-4 font-medium text-slate-900">{item.layer}</span>
              <span className="md:col-span-8 text-slate-600">{item.detail}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200">
          <h2 className="text-sm font-semibold text-slate-900">Remaining ERP modules</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Scheduled sequentially next. No placeholder dashboards or mock data are rendered.
          </p>
        </div>
        <ul className="divide-y divide-slate-200">
          {UPCOMING_PHASES.map((label, index) => (
            <li
              key={label}
              className="px-6 py-3 flex items-baseline gap-4 text-sm text-slate-700"
            >
              <span className="font-mono text-xs tabular-nums text-slate-400">
                {String(index + 12).padStart(2, '0')}
              </span>
              <span>{label}</span>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
