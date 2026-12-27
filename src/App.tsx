import { AppShell } from './components/AppShell.tsx';
import { AuthView } from './components/AuthView.tsx';
import { AuthProvider, useAuth } from './context/AuthContext.tsx';

function AppContent() {
  const { session, loading, error } = useAuth();

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <p className="text-sm text-slate-500">Checking session...</p>
      </div>
    );
  }

  if (session?.authenticated && session.user) {
    return <AppShell user={session.user} />;
  }

  return <AuthView session={session} loadError={error} />;
}

export function App() {
  return (
    <AuthProvider>
      <AppContent />
    </AuthProvider>
  );
}

export default App;
