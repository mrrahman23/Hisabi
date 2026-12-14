import { ArrowRight, ShieldCheck, User, Users } from 'lucide-react';
import { useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { Card } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { useAuth } from './AuthProvider';

const DEV_USERS = [
  { subject: 'dev-owner', name: 'Demo Owner', detail: 'Owner · Demo organization', icon: ShieldCheck },
  { subject: 'dev-clerk', name: 'Demo Clerk', detail: 'No roles yet · Demo organization', icon: User },
  { subject: 'dev-other-owner', name: 'Other Owner', detail: 'Owner · a different organization', icon: Users },
];

export function LoginPage() {
  const { isAuthenticated, signIn } = useAuth();
  const { t } = useI18n();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const next = params.get('next');
  const target = next && next.startsWith('/') && !next.startsWith('//') ? next : '/';

  if (isAuthenticated && !busy) return <Navigate to={target} replace />;

  const go = async (subject: string) => {
    setBusy(subject);
    setError(null);
    try {
      await signIn({ subject });
      navigate(target, { replace: true });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="flex min-h-dvh items-center justify-center bg-muted/40 p-4">
      <Card className="w-full max-w-sm p-6">
        <div className="mb-6 flex items-center gap-3">
          <img src="/icon.svg" alt="" className="size-10" />
          <div>
            <h1 className="text-xl font-semibold">{t('login.title')}</h1>
            <p className="text-sm text-muted-foreground">Hisabi</p>
          </div>
        </div>
        <p className="mb-4 rounded-md bg-warning/15 p-3 text-xs">{t('login.devNotice')}</p>
        <ul className="space-y-2">
          {DEV_USERS.map((u) => (
            <li key={u.subject}>
              <button
                onClick={() => void go(u.subject)}
                disabled={!!busy}
                className="flex w-full items-center gap-3 rounded-lg border bg-card p-3 text-left transition-colors hover:border-primary hover:bg-accent/40 disabled:opacity-60"
              >
                <span className="rounded-full bg-accent p-2 text-accent-foreground"><u.icon className="size-4" /></span>
                <span className="flex-1">
                  <span className="block text-sm font-medium">{u.name}</span>
                  <span className="block text-xs text-muted-foreground">{u.detail}</span>
                </span>
                <ArrowRight className={busy === u.subject ? 'size-4 animate-pulse' : 'size-4 text-muted-foreground'} />
              </button>
            </li>
          ))}
        </ul>
        {error && <p role="alert" className="mt-4 text-sm text-destructive">{error}</p>}
      </Card>
    </div>
  );
}
