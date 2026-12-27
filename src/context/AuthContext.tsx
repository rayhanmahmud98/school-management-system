import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import type {
  AuthSessionState,
  AuthenticatedUser,
  BootstrapAdminInput,
  LoginInput,
} from '../../shared/schemas/auth.ts';
import { apiRequest } from '../lib/api.ts';

interface AuthContextValue {
  session: AuthSessionState | null;
  loading: boolean;
  error: string | null;
  refreshSession: () => Promise<void>;
  login: (input: LoginInput) => Promise<void>;
  bootstrapAdmin: (input: BootstrapAdminInput) => Promise<void>;
  logout: () => Promise<void>;
  logoutAll: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

interface AuthMutationResponse {
  authenticated: true;
  user: AuthenticatedUser;
  sessionId: string;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<AuthSessionState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const refreshSession = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<AuthSessionState>('/api/auth/session');
      setSession(data);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unable to reach the authentication service.',
      );
      setSession(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refreshSession();
  }, [refreshSession]);

  const login = useCallback(async (input: LoginInput) => {
    const data = await apiRequest<AuthMutationResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    setSession({
      authenticated: true,
      user: data.user,
      sessionId: data.sessionId,
      databaseConfigured: true,
      databaseReady: true,
      setupRequired: false,
    });
  }, []);

  const bootstrapAdmin = useCallback(async (input: BootstrapAdminInput) => {
    const data = await apiRequest<AuthMutationResponse>('/api/auth/bootstrap-admin', {
      method: 'POST',
      body: JSON.stringify(input),
    });
    setSession({
      authenticated: true,
      user: data.user,
      sessionId: data.sessionId,
      databaseConfigured: true,
      databaseReady: true,
      setupRequired: false,
    });
  }, []);

  const logout = useCallback(async () => {
    await apiRequest<{ success: true }>('/api/auth/logout', { method: 'POST' });
    await refreshSession();
  }, [refreshSession]);

  const logoutAll = useCallback(async () => {
    await apiRequest<{ success: true }>('/api/auth/logout-all', { method: 'POST' });
    await refreshSession();
  }, [refreshSession]);

  return (
    <AuthContext.Provider
      value={{
        session,
        loading,
        error,
        refreshSession,
        login,
        bootstrapAdmin,
        logout,
        logoutAll,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used inside AuthProvider.');
  }
  return context;
}
