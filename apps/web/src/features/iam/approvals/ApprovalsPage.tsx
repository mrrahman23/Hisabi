import { CheckCircle2, ChevronRight, Clock, XCircle } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { Badge, Card, EmptyState, ErrorState, ListSkeleton, PageHeader, TabsList, TabsRoot, TabsTrigger } from '@/components/ui';
import { formatMoney } from '@/lib/money';
import { formatDateTime } from '@/lib/utils';
import { type ApprovalStatus, useApprovals, useNameLookup } from '../api';

export function ApprovalStatusBadge({ status }: { status: ApprovalStatus }) {
  const map = {
    pending: <Badge tone="warning"><Clock className="size-3" /> Pending</Badge>,
    approved: <Badge tone="success"><CheckCircle2 className="size-3" /> Approved</Badge>,
    rejected: <Badge tone="danger"><XCircle className="size-3" /> Rejected</Badge>,
    cancelled: <Badge>Cancelled</Badge>,
  } as const;
  return map[status];
}

export const docLabel = (t: string) => t.split('.').map((s) => s.replaceAll('_', ' ')).join(' · ');

export function ApprovalsPage() {
  const [tab, setTab] = useState<'mine' | 'all'>('mine');
  const q = useApprovals(tab === 'mine' ? { mine: true } : {});
  const { userName } = useNameLookup();

  return (
    <>
      <PageHeader title="Approvals" description="Documents waiting for a decision." />
      <TabsRoot value={tab} onValueChange={(v) => setTab(v as 'mine' | 'all')}>
        <TabsList className="mb-4">
          <TabsTrigger value="mine">Waiting for me</TabsTrigger>
          <TabsTrigger value="all">All requests</TabsTrigger>
        </TabsList>
      </TabsRoot>
      <Card>
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : q.data.length === 0 ? (
          <EmptyState icon={<CheckCircle2 />} title={tab === 'mine' ? 'All caught up' : 'No approval requests'} description={tab === 'mine' ? 'Nothing is waiting for your decision.' : undefined} />
        ) : (
          <ul className="divide-y">
            {q.data.map((r) => (
              <li key={r.id}>
                <Link to={`/approvals/${r.id}`} className="flex items-center gap-3 px-4 py-4 hover:bg-muted/40 active:bg-muted sm:px-5">
                  <div className="min-w-0 flex-1 sm:flex sm:items-center sm:gap-3">
                    <div className="min-w-0 sm:flex-1">
                      <div className="flex flex-wrap items-baseline gap-x-2">
                        <span className="font-medium capitalize">{docLabel(r.documentType)}</span>
                        {typeof r.snapshot.title === 'string' && r.snapshot.title
                          ? <span className="truncate text-sm">{r.snapshot.title}</span>
                          : <span className="truncate font-mono text-sm text-muted-foreground">{r.documentId}</span>}
                      </div>
                      <div className="mt-0.5 text-xs text-muted-foreground">
                        {r.requestedByName ?? userName(r.requestedBy)} · {formatDateTime(r.createdAt)}{r.status === 'pending' && ` · step ${r.currentSeq}`}
                      </div>
                    </div>
                    <div className="mt-2 flex items-center justify-between gap-3 sm:mt-0 sm:justify-end">
                      {typeof r.snapshot.amount === 'number' || typeof r.snapshot.amount === 'string' ? (
                        <span className="tabular whitespace-nowrap text-right font-semibold">{formatMoney(r.snapshot.amount as number)}</span>
                      ) : <span />}
                      <ApprovalStatusBadge status={r.status} />
                    </div>
                  </div>
                  <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </>
  );
}
