import { createBrowserRouter, Navigate, useLocation } from 'react-router';
import { useAuth } from '@/auth/AuthProvider';
import { LoginPage } from '@/auth/LoginPage';
import { SessionProvider, useMeQuery } from '@/auth/session';
import { AppShell } from '@/components/layout/AppShell';
import { RouteError } from '@/components/layout/RouteError';
import { Button, ErrorState, Skeleton } from '@/components/ui';
import { modules } from './modules';

/** Requires a session, loads /me (permissions), then renders the shell. */
function AuthGate() {
  const { isAuthenticated, signOut } = useAuth();
  const location = useLocation();
  const me = useMeQuery(isAuthenticated);
  if (!isAuthenticated) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname + location.search)}`} replace />;
  if (me.isPending) {
    return (
      <div className="flex min-h-dvh items-center justify-center">
        <div className="w-64 space-y-3"><Skeleton className="h-8 w-8 rounded-lg" /><Skeleton className="h-4" /><Skeleton className="h-4 w-2/3" /></div>
      </div>
    );
  }
  if (me.isError) {
    return (
      <div className="mx-auto max-w-md pt-24">
        <ErrorState error={me.error} onRetry={() => void me.refetch()} />
        <div className="text-center"><Button variant="link" onClick={signOut}>Sign in as someone else</Button></div>
      </div>
    );
  }
  return (
    <SessionProvider me={me.data}>
      <AppShell />
    </SessionProvider>
  );
}

export const router = createBrowserRouter([
  { path: '/login', element: <LoginPage />, errorElement: <RouteError /> },
  {
    path: '/',
    element: <AuthGate />,
    errorElement: <RouteError />,
    children: [
      ...modules.flatMap((m) => m.routes),
      { path: '*', element: <RouteError /> },
    ],
  },
]);
