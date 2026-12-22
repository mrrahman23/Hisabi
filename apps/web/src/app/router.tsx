import { useQuery } from '@tanstack/react-query';
import { lazy, Suspense } from 'react';
import { createBrowserRouter, Navigate, Outlet, useLocation } from 'react-router';
import { useAuth } from '@/auth/AuthProvider';
import { LoginPage } from '@/auth/LoginPage';
import { type Me, meQueryKey, SessionProvider, useMeQuery } from '@/auth/session';
import { AppShell } from '@/components/layout/AppShell';
import { RouteError } from '@/components/layout/RouteError';
import { Button, ErrorState, Skeleton } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import { modules } from './modules';

const PosRegistersPage = lazy(async () => ({ default: (await import('@/features/sales/pos/PosPage')).PosRegistersPage }));
const TillPage = lazy(async () => ({ default: (await import('@/features/sales/pos/PosPage')).TillPage }));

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

const POS_ME = 'hisabi.pos.me';

/**
 * The till, full screen and without the app shell. It must open with no connection: who is signed
 * in is kept on the device (the token stays where sign-in put it), and the till sends its work
 * when the connection comes back.
 */
function PosGate() {
  const { isAuthenticated } = useAuth();
  const location = useLocation();
  const me = useQuery({
    queryKey: meQueryKey,
    enabled: isAuthenticated,
    retry: false,
    queryFn: async () => {
      try {
        const m = await api<Me>('/v1/iam/me', { keepSession: true });
        localStorage.setItem(POS_ME, JSON.stringify(m));
        return m;
      } catch (err) {
        const kept = localStorage.getItem(POS_ME);
        if (err instanceof ApiError && (err.status === 0 || err.status >= 500) && kept) return JSON.parse(kept) as Me;
        throw err;
      }
    },
  });
  if (!isAuthenticated) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname)}`} replace />;
  if (me.isPending) return <div className="flex min-h-dvh items-center justify-center"><Skeleton className="h-8 w-48" /></div>;
  if (me.isError) {
    if (me.error instanceof ApiError && me.error.status === 401) return <Navigate to={`/login?next=${encodeURIComponent(location.pathname)}`} replace />;
    return <div className="mx-auto max-w-md pt-24"><ErrorState error={me.error} onRetry={() => void me.refetch()} /></div>;
  }
  return (
    <SessionProvider me={me.data}>
      <Suspense fallback={<div className="flex min-h-dvh items-center justify-center"><Skeleton className="h-8 w-48" /></div>}><Outlet /></Suspense>
    </SessionProvider>
  );
}

export const router = createBrowserRouter([
  {
    path: '/pos',
    element: <PosGate />,
    errorElement: <RouteError />,
    children: [
      { index: true, element: <PosRegistersPage /> },
      { path: ':registerId', element: <TillPage /> },
    ],
  },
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
