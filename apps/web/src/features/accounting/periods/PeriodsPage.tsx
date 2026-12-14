import { CalendarPlus, Lock, LockOpen } from 'lucide-react';
import { useMemo } from 'react';
import { Can, useCan } from '@/auth/session';
import { Badge, Button, Card, CardHeader, ConfirmDialog, EmptyState, ErrorState, ListSkeleton, PageHeader } from '@/components/ui';
import { formatDateTime } from '@/lib/utils';
import { type Book, type Period, useGenerateYear, usePeriodAction, usePeriods } from '../api';
import { fmtDate, WithBook } from '../shared';

export function PeriodsPage() {
  return <WithBook>{(book) => <Periods book={book} />}</WithBook>;
}

function Periods({ book }: { book: Book }) {
  const q = usePeriods();
  const action = usePeriodAction();
  const gen = useGenerateYear();
  const canClose = useCan('accounting.period:close');

  const years = useMemo(() => {
    const m = new Map<string, Period[]>();
    for (const p of [...(q.data ?? [])].sort((a, b) => b.startDate.localeCompare(a.startDate))) {
      m.set(p.fiscalYear, [...(m.get(p.fiscalYear) ?? []), p]);
    }
    return [...m.entries()];
  }, [q.data]);

  const nextStart = useMemo(() => {
    const last = [...(q.data ?? [])].sort((a, b) => b.endDate.localeCompare(a.endDate))[0];
    return last ? Number(last.endDate.slice(0, 4)) + (Number(last.endDate.slice(5, 7)) === 12 ? 1 : 0) : Number(book.today.slice(0, 4));
  }, [q.data, book.today]);

  return (
    <>
      <PageHeader
        title="Accounting periods"
        description="Close a month once its books are final: nothing can be posted into a closed period. Reopen it if you must correct something."
        actions={
          <Can permission="accounting.period:close">
            <Button variant="outline" onClick={() => gen.mutate(nextStart)} loading={gen.isPending}><CalendarPlus /> Add next fiscal year</Button>
          </Can>
        }
      />
      {q.isPending ? <Card><ListSkeleton /></Card> : q.isError ? <Card><ErrorState error={q.error} /></Card> : years.length === 0 ? (
        <Card><EmptyState title="No periods" /></Card>
      ) : (
        <div className="space-y-4">
          {years.map(([fy, periods]) => (
            <Card key={fy}>
              <CardHeader title={`Fiscal year ${fy}`} description={`${periods.filter((p) => p.status === 'closed').length} of ${periods.length} months closed`} />
              <ul className="divide-y">
                {[...periods].reverse().map((p) => {
                  const current = p.startDate <= book.today && book.today <= p.endDate;
                  return (
                    <li key={p.id} className="flex items-center gap-3 px-4 py-2.5">
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 font-medium">
                          {p.name}
                          {current && <Badge tone="primary">Current</Badge>}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {fmtDate(p.startDate)} – {fmtDate(p.endDate)}{p.closedAt && ` · closed ${formatDateTime(p.closedAt)}`}
                        </div>
                      </div>
                      {p.status === 'closed' ? <Badge><Lock className="size-3" /> Closed</Badge> : <Badge tone="success">Open</Badge>}
                      {canClose && (
                        <ConfirmDialog
                          trigger={
                            <Button variant="ghost" size="sm" aria-label={`${p.status === 'open' ? 'Close' : 'Reopen'} ${p.name}`}>
                              {p.status === 'open' ? <><Lock /> <span className="hidden sm:inline">Close</span></> : <><LockOpen /> <span className="hidden sm:inline">Reopen</span></>}
                            </Button>
                          }
                          title={p.status === 'open' ? `Close ${p.name}?` : `Reopen ${p.name}?`}
                          description={p.status === 'open' ? 'No journal can be posted, reversed into or edited in this month until it is reopened.' : 'Entries can be posted into this month again. Reopening is recorded in the audit log.'}
                          confirmLabel={p.status === 'open' ? 'Close period' : 'Reopen'}
                          destructive={p.status === 'closed'}
                          onConfirm={() => action.mutateAsync({ id: p.id, action: p.status === 'open' ? 'close' : 'reopen' })}
                        />
                      )}
                    </li>
                  );
                })}
              </ul>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
