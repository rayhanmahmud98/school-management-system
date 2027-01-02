import { useState } from 'react';
import {
  BarChart3,
  BookOpen,
  Briefcase,
  Bus,
  CalendarCheck2,
  ClipboardCheck,
  Contact,
  CreditCard,
  FileText,
  GraduationCap,
  KeyRound,
  LayoutDashboard,
  Library,
  LogOut,
  Megaphone,
  Menu,
  School,
  ShieldCheck,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import type { AuthenticatedUser } from '../../shared/schemas/auth.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { can, formatRoleLabel } from '../lib/permissions.ts';
import { AcademicsView } from './academics/AcademicsView.tsx';
import { AccountSessionsView } from './AccountSessionsView.tsx';
import { AuditLogsView } from './admin/AuditLogsView.tsx';
import { RolesPermissionsView } from './admin/RolesPermissionsView.tsx';
import { UsersView } from './admin/UsersView.tsx';
import { AttendanceView } from './attendance/AttendanceView.tsx';
import { ChangePasswordModal } from './ChangePasswordModal.tsx';
import { CommunicationsView } from './communications/CommunicationsView.tsx';
import { ExamsView } from './exams/ExamsView.tsx';
import { FinanceView } from './finance/FinanceView.tsx';
import { LibraryView } from './library/LibraryView.tsx';
import { OverviewView } from './OverviewView.tsx';
import { ReportsSettingsView } from './reports/ReportsSettingsView.tsx';
import { StaffView } from './staff/StaffView.tsx';
import { GuardiansDirectoryView } from './students/GuardiansDirectoryView.tsx';
import { StudentsView } from './students/StudentsView.tsx';
import { TransportView } from './transport/TransportView.tsx';

type NavKey =
  | 'overview'
  | 'sessions'
  | 'students'
  | 'guardians'
  | 'staff'
  | 'academics'
  | 'attendance'
  | 'exams'
  | 'finance'
  | 'library'
  | 'transport'
  | 'communications'
  | 'reports'
  | 'users'
  | 'roles'
  | 'audit';

interface AppShellProps {
  user: AuthenticatedUser;
}

interface NavItem {
  key: NavKey;
  label: string;
  icon: typeof LayoutDashboard;
  permission?: string;
}

const GENERAL_NAV: NavItem[] = [
  { key: 'overview', label: 'Overview', icon: LayoutDashboard },
  { key: 'sessions', label: 'Active sessions', icon: ShieldCheck },
];

const STUDENT_NAV: NavItem[] = [
  { key: 'students', label: 'Students', icon: GraduationCap, permission: 'students.read' },
  { key: 'guardians', label: 'Guardians', icon: Contact, permission: 'students.read' },
];

const STAFF_NAV: NavItem[] = [
  { key: 'staff', label: 'Teachers & staff', icon: Briefcase, permission: 'staff.read' },
];

const ACADEMIC_NAV: NavItem[] = [
  { key: 'academics', label: 'Academics & routines', icon: BookOpen, permission: 'academics.read' },
  { key: 'attendance', label: 'Attendance', icon: CalendarCheck2, permission: 'attendance.read' },
  { key: 'exams', label: 'Exams & report cards', icon: ClipboardCheck, permission: 'exams.read' },
];

const FINANCE_NAV: NavItem[] = [
  { key: 'finance', label: 'Fees & finance', icon: CreditCard, permission: 'finance.read' },
];

const OPERATIONS_NAV: NavItem[] = [
  { key: 'library', label: 'Library', icon: Library, permission: 'library.read' },
  { key: 'transport', label: 'Transport', icon: Bus, permission: 'transport.read' },
  { key: 'communications', label: 'Communications', icon: Megaphone },
];

const ADMIN_NAV: NavItem[] = [
  { key: 'reports', label: 'Reports & settings', icon: BarChart3 },
  { key: 'users', label: 'Users', icon: Users, permission: 'users.read' },
  { key: 'roles', label: 'Roles & permissions', icon: UserCog, permission: 'roles.read' },
  { key: 'audit', label: 'Audit logs', icon: FileText, permission: 'audit.read' },
];

export function AppShell({ user }: AppShellProps) {
  const { logout } = useAuth();
  const [activeNav, setActiveNav] = useState<NavKey>('overview');
  const [openStudentId, setOpenStudentId] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [passwordModalOpen, setPasswordModalOpen] = useState(false);

  const visibleStudentNav = STUDENT_NAV.filter(
    (item) => !item.permission || can(user, item.permission),
  );
  const visibleStaffNav = STAFF_NAV.filter(
    (item) => !item.permission || can(user, item.permission),
  );
  const visibleAcademicNav = ACADEMIC_NAV.filter(
    (item) => !item.permission || can(user, item.permission),
  );
  const visibleFinanceNav = FINANCE_NAV.filter(
    (item) => !item.permission || can(user, item.permission),
  );
  const visibleOperationsNav = OPERATIONS_NAV.filter(
    (item) => !item.permission || can(user, item.permission),
  );
  const canAccessReportsOrSettings =
    can(user, 'reports.read') || can(user, 'reports.export') || can(user, 'settings.manage');
  const visibleAdminNav = ADMIN_NAV.filter((item) => {
    if (item.key === 'reports') return canAccessReportsOrSettings;
    return !item.permission || can(user, item.permission);
  });
  const allNavItems = [
    ...GENERAL_NAV,
    ...visibleStudentNav,
    ...visibleStaffNav,
    ...visibleAcademicNav,
    ...visibleFinanceNav,
    ...visibleOperationsNav,
    ...visibleAdminNav,
  ];
  const activeLabel = allNavItems.find((item) => item.key === activeNav)?.label ?? 'Overview';

  async function handleLogout() {
    setSigningOut(true);
    try {
      await logout();
    } finally {
      setSigningOut(false);
    }
  }

  function renderNavGroup(title: string | null, items: NavItem[], onSelect?: () => void) {
    if (items.length === 0) return null;
    return (
      <div className={title ? 'pt-5 space-y-1' : 'space-y-1'}>
        {title && <p className="px-3 pb-1 text-xs font-medium text-slate-400">{title}</p>}
        {items.map(({ key, label, icon: Icon }) => {
          const active = activeNav === key;
          return (
            <button
              key={key}
              type="button"
              onClick={() => {
                setActiveNav(key);
                if (key !== 'students') setOpenStudentId(null);
                onSelect?.();
              }}
              className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                active
                  ? 'bg-slate-100 text-slate-900'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <Icon className="h-4 w-4 shrink-0" aria-hidden="true" />
              <span>{label}</span>
            </button>
          );
        })}
      </div>
    );
  }

  function renderNavButtons(onSelect?: () => void) {
    return (
      <>
        {renderNavGroup(null, GENERAL_NAV, onSelect)}
        {renderNavGroup('Student records', visibleStudentNav, onSelect)}
        {renderNavGroup('Human resources', visibleStaffNav, onSelect)}
        {renderNavGroup('Academics', visibleAcademicNav, onSelect)}
        {renderNavGroup('Finance', visibleFinanceNav, onSelect)}
        {renderNavGroup('Operations', visibleOperationsNav, onSelect)}
        {renderNavGroup('Administration', visibleAdminNav, onSelect)}
      </>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-60 shrink-0 border-r border-slate-200 bg-white">
        <div className="h-16 px-5 border-b border-slate-200 flex items-center gap-2.5">
          <School className="h-5 w-5 text-blue-700 shrink-0" aria-hidden="true" />
          <span className="text-sm font-semibold tracking-tight text-slate-900 truncate">
            School Monitor
          </span>
        </div>

        <nav className="flex-1 p-3" aria-label="Primary navigation">
          {renderNavButtons()}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-2">
          <div className="space-y-0.5">
            <p className="text-sm font-medium text-slate-900 truncate">{user.fullName}</p>
            <p className="text-xs text-slate-500 truncate">
              {formatRoleLabel(user.role)} · {user.email}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setPasswordModalOpen(true)}
            className="w-full inline-flex items-center justify-center gap-2 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 rounded-md"
          >
            <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
            Change password
          </button>
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-40 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setMobileMenuOpen(false)}
            aria-hidden="true"
          />
          <aside className="relative z-50 w-64 max-w-[85vw] bg-white h-full border-r border-slate-200 flex flex-col">
            <div className="h-16 px-5 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <School className="h-5 w-5 text-blue-700" aria-hidden="true" />
                <span className="text-sm font-semibold text-slate-900">School Monitor</span>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Close navigation menu"
                className="p-1.5 text-slate-600 hover:text-slate-900 rounded-md"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
            <nav className="flex-1 p-3">{renderNavButtons(() => setMobileMenuOpen(false))}</nav>
          </aside>
        </div>
      )}

      {/* Main Content */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-16 border-b border-slate-200 bg-white px-4 lg:px-8 flex items-center justify-between gap-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation menu"
              className="lg:hidden p-2 text-slate-600 hover:text-slate-900 rounded-md"
            >
              <Menu className="h-5 w-5" aria-hidden="true" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0">
              <span className="text-slate-500 hidden sm:inline whitespace-nowrap">
                School Monitor
              </span>
              <span aria-hidden="true" className="text-slate-300 hidden sm:inline">
                /
              </span>
              <span className="font-medium text-slate-900 truncate">{activeLabel}</span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => void handleLogout()}
            disabled={signingOut}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 hover:bg-slate-50 disabled:opacity-50 rounded-md transition-colors whitespace-nowrap shrink-0"
          >
            <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
            {signingOut ? 'Signing out' : 'Sign out'}
          </button>
        </header>

        <main className="flex-1 p-6 lg:p-8 max-w-6xl w-full mx-auto">
          {activeNav === 'overview' && (
            <OverviewView
              user={user}
              onNavigate={(target) => {
                if (allNavItems.some((item) => item.key === target)) {
                  setActiveNav(target);
                  if (target !== 'students') setOpenStudentId(null);
                }
              }}
            />
          )}
          {activeNav === 'sessions' && <AccountSessionsView />}
          {activeNav === 'students' && can(user, 'students.read') && (
            <StudentsView
              currentUser={user}
              initialStudentId={openStudentId}
              onClearInitialStudent={() => setOpenStudentId(null)}
            />
          )}
          {activeNav === 'guardians' && can(user, 'students.read') && (
            <GuardiansDirectoryView
              currentUser={user}
              onOpenStudent={(studentId) => {
                setOpenStudentId(studentId);
                setActiveNav('students');
              }}
            />
          )}
          {activeNav === 'staff' && can(user, 'staff.read') && (
            <StaffView currentUser={user} />
          )}
          {activeNav === 'academics' && can(user, 'academics.read') && (
            <AcademicsView currentUser={user} />
          )}
          {activeNav === 'attendance' && can(user, 'attendance.read') && (
            <AttendanceView currentUser={user} />
          )}
          {activeNav === 'exams' && can(user, 'exams.read') && (
            <ExamsView currentUser={user} />
          )}
          {activeNav === 'finance' && can(user, 'finance.read') && (
            <FinanceView currentUser={user} />
          )}
          {activeNav === 'library' && can(user, 'library.read') && (
            <LibraryView currentUser={user} />
          )}
          {activeNav === 'transport' && can(user, 'transport.read') && (
            <TransportView currentUser={user} />
          )}
          {activeNav === 'communications' && <CommunicationsView currentUser={user} />}
          {activeNav === 'reports' && canAccessReportsOrSettings && (
            <ReportsSettingsView currentUser={user} />
          )}
          {activeNav === 'users' && can(user, 'users.read') && <UsersView currentUser={user} />}
          {activeNav === 'roles' && can(user, 'roles.read') && (
            <RolesPermissionsView currentUser={user} />
          )}
          {activeNav === 'audit' && can(user, 'audit.read') && <AuditLogsView />}
        </main>
      </div>

      {(passwordModalOpen || user.mustChangePassword) && (
        <ChangePasswordModal
          forced={user.mustChangePassword}
          onClose={() => setPasswordModalOpen(false)}
        />
      )}
    </div>
  );
}
