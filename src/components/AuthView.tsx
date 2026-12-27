import { useState, type FormEvent } from 'react';
import { AlertCircle, ArrowRight, Database, Lock, RefreshCw, School, UserPlus } from 'lucide-react';
import {
  bootstrapAdminSchema,
  loginSchema,
  type AuthSessionState,
} from '../../shared/schemas/auth.ts';
import { useAuth } from '../context/AuthContext.tsx';
import { ApiClientError } from '../lib/api.ts';

interface AuthViewProps {
  session: AuthSessionState | null;
  loadError: string | null;
}

export function AuthView({ session, loadError }: AuthViewProps) {
  const { login, bootstrapAdmin, refreshSession } = useAuth();

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  const isBootstrapMode = Boolean(session?.databaseReady && session.setupRequired);
  const isDatabaseBlocked = !session || !session.databaseConfigured || !session.databaseReady;

  async function handleRetry() {
    setRetrying(true);
    try {
      await refreshSession();
    } finally {
      setRetrying(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFormError(null);
    setFieldErrors({});

    if (isBootstrapMode) {
      const parsed = bootstrapAdminSchema.safeParse({
        fullName,
        email,
        password,
        confirmPassword,
      });
      if (!parsed.success) {
        const nextErrors: Record<string, string> = {};
        for (const issue of parsed.error.issues) {
          const key = issue.path[0];
          if (typeof key === 'string' && !nextErrors[key]) {
            nextErrors[key] = issue.message;
          }
        }
        setFieldErrors(nextErrors);
        return;
      }

      setSubmitting(true);
      try {
        await bootstrapAdmin(parsed.data);
      } catch (err) {
        if (err instanceof ApiClientError && err.details) {
          const nextErrors: Record<string, string> = {};
          for (const detail of err.details) {
            nextErrors[detail.field] = detail.message;
          }
          setFieldErrors(nextErrors);
        }
        setFormError(err instanceof Error ? err.message : 'Unable to create administrator account.');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    const parsed = loginSchema.safeParse({ email, password });
    if (!parsed.success) {
      const nextErrors: Record<string, string> = {};
      for (const issue of parsed.error.issues) {
        const key = issue.path[0];
        if (typeof key === 'string' && !nextErrors[key]) {
          nextErrors[key] = issue.message;
        }
      }
      setFieldErrors(nextErrors);
      return;
    }

    setSubmitting(true);
    try {
      await login(parsed.data);
    } catch (err) {
      if (err instanceof ApiClientError && err.details) {
        const nextErrors: Record<string, string> = {};
        for (const detail of err.details) {
          nextErrors[detail.field] = detail.message;
        }
        setFieldErrors(nextErrors);
      }
      setFormError(err instanceof Error ? err.message : 'Unable to sign in.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      <header className="h-16 border-b border-slate-200 bg-white px-6 lg:px-10 flex items-center justify-between gap-8">
        <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
          <School className="h-5 w-5 text-blue-700" aria-hidden="true" />
          <span className="text-base font-semibold tracking-tight text-slate-900">
            School Management System
          </span>
        </div>
        <span className="text-xs text-slate-500 whitespace-nowrap shrink-0">
          Phase 0 Foundation
        </span>
      </header>

      <main className="flex-1 flex items-center justify-center px-6 py-12">
        <div className="w-full max-w-5xl grid grid-cols-1 lg:grid-cols-12 gap-12 items-start">
          <section className="lg:col-span-6 space-y-6 pt-2">
            <div className="space-y-3">
              <p className="text-xs font-medium text-blue-700">
                Institutional Platform · Foundation
              </p>
              <h1
                className="text-3xl lg:text-4xl font-semibold tracking-tight text-slate-900 leading-tight"
                style={{ textWrap: 'balance' }}
              >
                Core architecture ready for PostgreSQL-backed school operations.
              </h1>
              <p className="text-[15px] leading-relaxed text-slate-600 max-w-xl">
                This application uses React 19, TypeScript, Express, native{' '}
                <span className="font-mono text-[13px] text-slate-800">pg</span>, Zod validation,
                and session-based authentication stored directly in PostgreSQL. No mock accounts or
                simulated data are enabled.
              </p>
            </div>

            <div className="border-t border-slate-200 pt-6 space-y-3">
              <div className="flex items-baseline justify-between gap-4 py-1.5 border-b border-slate-200/80 text-sm">
                <span className="text-slate-500">Frontend</span>
                <span className="font-medium text-slate-900">React 19 · TypeScript · Tailwind CSS</span>
              </div>
              <div className="flex items-baseline justify-between gap-4 py-1.5 border-b border-slate-200/80 text-sm">
                <span className="text-slate-500">Backend API</span>
                <span className="font-medium text-slate-900">Node.js · Express 5 · Zod</span>
              </div>
              <div className="flex items-baseline justify-between gap-4 py-1.5 border-b border-slate-200/80 text-sm">
                <span className="text-slate-500">Data Layer</span>
                <span className="font-medium text-slate-900">PostgreSQL · Native pg (No ORM)</span>
              </div>
              <div className="flex items-baseline justify-between gap-4 py-1.5 text-sm">
                <span className="text-slate-500">Authentication</span>
                <span className="font-medium text-slate-900">PostgreSQL Sessions · scrypt</span>
              </div>
            </div>
          </section>

          <section className="lg:col-span-6 bg-white border border-slate-200 rounded-lg p-8">
            {isDatabaseBlocked ? (
              <div className="space-y-5">
                <div className="flex items-start gap-3">
                  <Database className="h-5 w-5 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
                  <div className="space-y-1.5">
                    <h2 className="text-lg font-semibold text-slate-900">
                      PostgreSQL configuration required
                    </h2>
                    <p className="text-sm leading-relaxed text-slate-600">
                      {loadError
                        ? loadError
                        : session && !session.databaseConfigured
                          ? 'Sign in and administrator setup are disabled until PostgreSQL credentials are configured on the server.'
                          : 'Server credentials are present, but PostgreSQL is not reachable or the initial schema migration has not been applied.'}
                    </p>
                  </div>
                </div>

                <div className="border-t border-slate-200 pt-4 space-y-2.5 text-sm text-slate-700">
                  <p className="font-medium text-slate-900">Required configuration steps</p>
                  <ol className="list-decimal list-inside space-y-1.5 text-slate-600">
                    <li>
                      Set <code className="font-mono text-xs text-slate-900">DATABASE_URL</code> or{' '}
                      <code className="font-mono text-xs text-slate-900">PGHOST</code>,{' '}
                      <code className="font-mono text-xs text-slate-900">PGDATABASE</code>,{' '}
                      <code className="font-mono text-xs text-slate-900">PGUSER</code>, and{' '}
                      <code className="font-mono text-xs text-slate-900">PGPASSWORD</code>.
                    </li>
                    <li>
                      Run <code className="font-mono text-xs text-slate-900">npm run db:migrate</code>{' '}
                      to create the <code className="font-mono text-xs text-slate-900">users</code>,{' '}
                      <code className="font-mono text-xs text-slate-900">sessions</code>, and{' '}
                      <code className="font-mono text-xs text-slate-900">audit_logs</code> tables.
                    </li>
                    <li>Retry to complete first-run administrator account setup.</li>
                  </ol>
                </div>

                <button
                  type="button"
                  onClick={() => void handleRetry()}
                  disabled={retrying}
                  className="inline-flex items-center justify-center gap-2 w-full sm:w-auto px-4 py-2.5 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  <RefreshCw className={`h-4 w-4 ${retrying ? 'animate-spin' : ''}`} aria-hidden="true" />
                  {retrying ? 'Checking connection' : 'Check connection'}
                </button>
              </div>
            ) : (
              <form onSubmit={(e) => void handleSubmit(e)} noValidate className="space-y-5">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-slate-900">
                    {isBootstrapMode ? (
                      <UserPlus className="h-5 w-5 text-blue-700" aria-hidden="true" />
                    ) : (
                      <Lock className="h-5 w-5 text-blue-700" aria-hidden="true" />
                    )}
                    <h2 className="text-lg font-semibold">
                      {isBootstrapMode ? 'Create administrator account' : 'Sign in'}
                    </h2>
                  </div>
                  <p className="text-sm text-slate-600">
                    {isBootstrapMode
                      ? 'No accounts exist yet. Create the initial administrator account to lock setup.'
                      : 'Sign in with your institutional account credentials.'}
                  </p>
                </div>

                {formError && (
                  <div
                    role="alert"
                    className="flex items-start gap-2.5 border border-red-200 bg-red-50 px-3.5 py-2.5 rounded-md text-sm text-red-800"
                  >
                    <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" aria-hidden="true" />
                    <span>{formError}</span>
                  </div>
                )}

                {isBootstrapMode && (
                  <div className="space-y-1.5">
                    <label htmlFor="fullName" className="block text-sm font-medium text-slate-800">
                      Full name
                    </label>
                    <input
                      id="fullName"
                      name="fullName"
                      type="text"
                      autoComplete="name"
                      value={fullName}
                      onChange={(e) => setFullName(e.target.value)}
                      className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400"
                      placeholder="Dr. Amina Rahman"
                    />
                    {fieldErrors.fullName && (
                      <p className="text-xs text-red-700">{fieldErrors.fullName}</p>
                    )}
                  </div>
                )}

                <div className="space-y-1.5">
                  <label htmlFor="email" className="block text-sm font-medium text-slate-800">
                    Email address
                  </label>
                  <input
                    id="email"
                    name="email"
                    type="email"
                    autoComplete="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400"
                    placeholder="admin@school.edu"
                  />
                  {fieldErrors.email && <p className="text-xs text-red-700">{fieldErrors.email}</p>}
                </div>

                <div className="space-y-1.5">
                  <label htmlFor="password" className="block text-sm font-medium text-slate-800">
                    Password
                  </label>
                  <input
                    id="password"
                    name="password"
                    type="password"
                    autoComplete={isBootstrapMode ? 'new-password' : 'current-password'}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400"
                    placeholder={isBootstrapMode ? 'Minimum 10 characters' : 'Enter password'}
                  />
                  {fieldErrors.password && (
                    <p className="text-xs text-red-700">{fieldErrors.password}</p>
                  )}
                </div>

                {isBootstrapMode && (
                  <div className="space-y-1.5">
                    <label
                      htmlFor="confirmPassword"
                      className="block text-sm font-medium text-slate-800"
                    >
                      Confirm password
                    </label>
                    <input
                      id="confirmPassword"
                      name="confirmPassword"
                      type="password"
                      autoComplete="new-password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className="w-full h-10 px-3 text-sm bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400"
                      placeholder="Re-enter password"
                    />
                    {fieldErrors.confirmPassword && (
                      <p className="text-xs text-red-700">{fieldErrors.confirmPassword}</p>
                    )}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex items-center justify-center gap-2 w-full h-10 px-4 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-md transition-colors whitespace-nowrap shrink-0"
                >
                  <span>
                    {submitting
                      ? isBootstrapMode
                        ? 'Creating account'
                        : 'Signing in'
                      : isBootstrapMode
                        ? 'Create administrator account'
                        : 'Sign in'}
                  </span>
                  <ArrowRight className="h-4 w-4" aria-hidden="true" />
                </button>
              </form>
            )}
          </section>
        </div>
      </main>
    </div>
  );
}
