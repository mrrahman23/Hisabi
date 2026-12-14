import { AlertTriangle, CheckCircle2, FolderOpen, X } from 'lucide-react';
import { useMemo } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { Button, Card, Checkbox, DataToolbar, EmptyState, ErrorState, Field, ListSkeleton, PageHeader } from '@/components/ui';
import { cn } from '@/lib/utils';
import { useTrialBalance } from '../api';
import { groupUrl, ledgerUrl, selectorFromSearch } from '../drill';
import { DateInput, fmtDate, money, WithBook } from '../shared';

/** Trial balance; with an account selection in the URL it is the group-wise ledger view. */
export function TrialBalancePage() {
  return <WithBook>{() => <TB />}</WithBook>;
}

function TB() {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const from = params.get('from') ?? undefined;
  const to = params.get('to') ?? undefined;
  const title = params.get('title') ?? undefined;
  const select = useMemo(() => selectorFromSearch(params), [params]);
  const isGroupView = Object.keys(select).length > 0;
  // the group view shows sub-groups by default so each can be opened in turn
  const hierarchy = params.has('hierarchy') ? params.get('hierarchy') === 'true' : isGroupView;
  const q = useTrialBalance({ from, to, hierarchy, select });
  const d = (v: string) => money(v, { zeroAsDash: true });

  const set = (k: string, v: string | undefined) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v); else n.delete(k);
    setParams(n, { replace: true });
  };
  const period = { from: q.data?.from ?? from, to: q.data?.to ?? to };

  return (
    <>
      <PageHeader
        title={isGroupView ? (title ?? 'Group ledger') : 'Trial balance'}
        description={q.data ? `${fmtDate(q.data.from)} to ${fmtDate(q.data.to)} · ${q.data.currency}${isGroupView ? ' · tap a group to open it, an account to see its entries' : ''}` : undefined}
      />
      <Card>
        <DataToolbar>
          <div className="grid w-full grid-cols-2 gap-2 sm:flex sm:w-auto">
            <Field label="From"><DateInput value={from ?? q.data?.from ?? undefined} onChange={(v) => set('from', v)} /></Field>
            <Field label="To"><DateInput value={to ?? q.data?.to ?? undefined} onChange={(v) => set('to', v)} /></Field>
          </div>
          <label className="flex h-10 items-center gap-2 text-sm">
            <Checkbox checked={hierarchy} onCheckedChange={(c) => set('hierarchy', c === true ? 'true' : 'false')} /> Show groups
          </label>
          {isGroupView && (
            <Button variant="outline" onClick={() => navigate(`/accounting/reports/trial-balance${from || to ? `?${new URLSearchParams({ ...(from ? { from } : {}), ...(to ? { to } : {}) })}` : ''}`)}>
              <X /> All accounts
            </Button>
          )}
        </DataToolbar>
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : q.data.rows.length === 0 ? (
          <EmptyState icon={<FolderOpen />} title="No balances" description="None of these accounts has a balance or entries in this period." />
        ) : (
          <>
            {!isGroupView && (
              <div className={cn('flex items-center gap-2 border-b px-4 py-2.5 text-sm', q.data.balanced ? 'bg-success/10' : 'bg-destructive/10 text-destructive')}>
                {q.data.balanced ? <CheckCircle2 className="size-4 text-success" /> : <AlertTriangle className="size-4" />}
                {q.data.balanced ? 'Debits equal credits.' : 'Out of balance. Contact support: the database should prevent this.'}
              </div>
            )}
            <div className="overflow-x-auto">
              <table className="w-full min-w-[44rem] text-sm">
                <thead>
                  <tr className="border-b bg-muted/50 text-xs uppercase tracking-wide text-muted-foreground">
                    <th rowSpan={2} className="sticky left-0 min-w-44 bg-muted px-4 py-2 text-left font-medium sm:min-w-56">Account</th>
                    <th colSpan={2} className="border-l px-4 pt-2 text-center font-medium">Opening{q.data.from && <span className="block font-normal normal-case">{fmtDate(q.data.from)}</span>}</th>
                    <th colSpan={2} className="border-l px-4 pt-2 text-center font-medium">Movement</th>
                    <th colSpan={2} className="border-l px-4 pt-2 text-center font-medium">Closing{q.data.to && <span className="block font-normal normal-case">{fmtDate(q.data.to)}</span>}</th>
                  </tr>
                  <tr className="border-b bg-muted/50 text-xs text-muted-foreground">
                    {['Debit', 'Credit', 'Debit', 'Credit', 'Debit', 'Credit'].map((h, i) => (
                      <th key={i} className={cn('w-36 px-4 pb-2 text-right font-medium', i % 2 === 0 && 'border-l')}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {q.data.rows.map((r) => {
                    const href = r.isGroup
                      ? groupUrl({ ...select, accountIds: [r.accountId] }, period, `${r.code} ${r.name}`)
                      : ledgerUrl(r.accountId, period);
                    return (
                      <tr key={r.accountId} className={cn('border-b', r.isGroup && 'bg-muted/30 font-semibold')}>
                        <td className={cn('sticky left-0 px-4 py-2 lg:whitespace-nowrap', r.isGroup ? 'bg-[color-mix(in_oklab,var(--muted)_30%,var(--card))]' : 'bg-card')} style={{ paddingLeft: `${1 + (hierarchy ? Math.max(0, r.level - minLevel(q.data.rows)) : 0) * 1.1}rem` }}>
                          <Link to={href} className="hover:text-primary hover:underline" title={r.isGroup ? 'Open this group' : 'Open the ledger'}>
                            <span className="tabular text-muted-foreground">{r.code}</span> {r.name}
                          </Link>
                        </td>
                        <td className="border-l px-4 py-2 text-right tabular">{d(r.openingDebit)}</td>
                        <td className="px-4 py-2 text-right tabular">{d(r.openingCredit)}</td>
                        <td className="border-l px-4 py-2 text-right tabular">{d(r.debit)}</td>
                        <td className="px-4 py-2 text-right tabular">{d(r.credit)}</td>
                        <td className="border-l px-4 py-2 text-right tabular">{d(r.closingDebit)}</td>
                        <td className="px-4 py-2 text-right tabular">{d(r.closingCredit)}</td>
                      </tr>
                    );
                  })}
                </tbody>
                <tfoot>
                  <tr className="border-t-2 font-semibold">
                    <td className="sticky left-0 bg-card px-4 py-3">Total</td>
                    {(['openingDebit', 'openingCredit', 'debit', 'credit', 'closingDebit', 'closingCredit'] as const).map((k, i) => (
                      <td key={k} className={cn('px-4 py-3 text-right tabular', i % 2 === 0 && 'border-l')}>{money(q.data.totals[k])}</td>
                    ))}
                  </tr>
                </tfoot>
              </table>
            </div>
          </>
        )}
      </Card>
    </>
  );
}

const minLevel = (rows: { level: number }[]) => rows.reduce((m, r) => Math.min(m, r.level), Infinity);
