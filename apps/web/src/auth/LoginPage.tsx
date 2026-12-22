import { ArrowRight, Calculator, Eye, Landmark, Pill, ShieldCheck, User, Users, Warehouse, Wine } from 'lucide-react';
import { useState } from 'react';
import { Navigate, useNavigate, useSearchParams } from 'react-router';
import { Card } from '@/components/ui';
import { BrandMark } from '@/components/layout/TopBar';
import { errorMessage } from '@/lib/api';
import { useI18n } from '@/lib/i18n';
import { useAuth } from './AuthProvider';

const DEV_GROUPS = [
  {
    // built by `pnpm demo:shop`
    title: 'Shapla Mart (demo shop)',
    users: [
      { subject: 'dev-owner', name: 'Arif Hossain', detail: 'Owner · clothing and grocery shop, Dhanmondi', icon: ShieldCheck },
      { subject: 'dev-clerk', name: 'Mitu Akter', detail: 'Cashier · Shapla Mart counters', icon: User },
      { subject: 'dev-other-owner', name: 'Other Organization Owner', detail: 'Owner · a different, empty organization', icon: Users },
    ],
  },
  {
    // built by `node --env-file=.env scripts/demo.mjs`
    title: 'Kashful Group (client demo)',
    users: [
      { subject: 'dev-kashful-md', name: 'Nusrat Jahan', detail: 'Managing Director · Owner, all companies', icon: ShieldCheck },
      { subject: 'dev-kashful-cfo', name: 'Tanvir Ahmed', detail: 'CFO · Chief accountant, approves branch spending', icon: Landmark },
      { subject: 'dev-kashful-ctg', name: 'Sumaiya Akter', detail: 'Accountant · Chattogram depot only', icon: Calculator },
      { subject: 'dev-kashful-store', name: 'Rakib Hasan', detail: 'Storekeeper · Kashful Foods (factory and depots)', icon: Warehouse },
      { subject: 'dev-kashful-pharmacy', name: 'Farzana Rahman', detail: 'Pharmacy manager · Mirpur counter only', icon: Pill },
      { subject: 'dev-kashful-bar', name: 'Imran Chowdhury', detail: 'Lounge manager · Banani lounge & bar', icon: Wine },
      { subject: 'dev-kashful-auditor', name: 'Mahmudul Karim', detail: 'Auditor · read-only, everything', icon: Eye },
    ],
  },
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
    <div className="flex min-h-dvh items-center justify-center p-4">
      <Card className="w-full max-w-sm p-6 shadow-pop sm:p-8 md:max-w-md">
        <div className="mb-6 flex items-center gap-3.5">
          <BrandMark className="size-[52px]" />
          <div>
            <h1 className="text-[22px] font-semibold tracking-[-0.02em]">{t('login.title')}</h1>
            <p className="text-sm text-muted-foreground">Hisabi</p>
          </div>
        </div>
        <p className="mb-4 rounded-2xl bg-warning/15 p-3.5 text-xs font-semibold">{t('login.devNotice')}</p>
        {DEV_GROUPS.map((g) => (
          <section key={g.title} className="mt-4 first-of-type:mt-0">
            <h2 className="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">{g.title}</h2>
            <ul className="space-y-2">
              {g.users.map((u) => (
                <li key={u.subject}>
                  <button
                    onClick={() => void go(u.subject)}
                    disabled={!!busy}
                    className="flex w-full items-center gap-3 rounded-2xl border border-transparent bg-muted p-3 text-left transition-colors hover:border-primary/40 hover:bg-accent/60 disabled:opacity-60"
                  >
                    <span className="rounded-full bg-accent p-2.5 text-accent-foreground"><u.icon className="size-4" /></span>
                    <span className="flex-1">
                      <span className="block text-sm font-bold">{u.name}</span>
                      <span className="block text-xs text-muted-foreground">{u.detail}</span>
                    </span>
                    <ArrowRight className={busy === u.subject ? 'size-4 animate-pulse' : 'size-4 text-muted-foreground'} />
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
        {error && <p role="alert" className="mt-4 text-sm text-destructive">{error}</p>}
      </Card>
    </div>
  );
}
