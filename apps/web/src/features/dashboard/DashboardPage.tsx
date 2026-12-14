import { CheckSquare, ChevronRight } from 'lucide-react';
import { Link } from 'react-router';
import { useLabel } from '@/app/label';
import { useCan, useSession } from '@/auth/session';
import { useNav } from '@/components/layout/use-nav';
import { Card, CardBody, PageHeader, Skeleton } from '@/components/ui';
import { useApprovals } from '@/features/iam/api';
import { useI18n } from '@/lib/i18n';

export function DashboardPage() {
  const { me } = useSession();
  const { t } = useI18n();
  const label = useLabel();
  const { items } = useNav();
  const canApprovals = useCan('iam.approval:read');

  return (
    <>
      <PageHeader title={t('dashboard.welcome', { name: me.user.displayName.split(' ')[0] ?? '' })} />
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {canApprovals && <PendingCard />}
      </div>
      <h2 className="mb-3 mt-8 text-sm font-semibold uppercase tracking-wider text-muted-foreground">{t('dashboard.quickLinks')}</h2>
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
        {items.filter((i) => i.to !== '/').map((i) => (
          <Link key={i.to} to={i.to} className="group flex min-h-16 items-center gap-3 rounded-xl border bg-card p-3 hover:border-primary sm:p-4">
            <span className="shrink-0 rounded-lg bg-accent p-2 text-accent-foreground"><i.icon className="size-5" /></span>
            <span className="line-clamp-2 min-w-0 flex-1 text-sm font-medium leading-snug">{label(i.label)}</span>
          </Link>
        ))}
      </div>
    </>
  );
}

function PendingCard() {
  const { t } = useI18n();
  const q = useApprovals({ mine: true });
  return (
    <Link to="/approvals" className="block rounded-xl lg:col-span-2">
      <Card className="transition-colors hover:border-primary">
        <CardBody className="flex items-center gap-4">
          <span className="shrink-0 rounded-xl bg-warning/20 p-3"><CheckSquare className="size-6" /></span>
          <div className="min-w-0 flex-1">
            <div className="text-sm text-muted-foreground">{t('dashboard.pending')}</div>
            {q.isPending ? <Skeleton className="mt-1 h-7 w-10" /> : <div className="text-2xl font-semibold tabular">{q.data?.length ?? '—'}</div>}
          </div>
          <ChevronRight className="size-5 shrink-0 text-muted-foreground" />
        </CardBody>
      </Card>
    </Link>
  );
}
