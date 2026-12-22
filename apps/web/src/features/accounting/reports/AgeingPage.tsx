import { Search } from 'lucide-react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { AGEING_BUCKETS, AGEING_LABELS, type PartySide } from '@erp/accounting-contracts';
import { useCan } from '@/auth/session';
import { Badge, Card, Checkbox, DataToolbar, EmptyState, ErrorState, Field, Input, ListSkeleton, PageHeader, Select } from '@/components/ui';
import { usePartyGroups } from '@/features/parties/api';
import { cn } from '@/lib/utils';
import { usePartyBalances } from '../api';
import { DateInput, fmtDate, money, Stat, WithBook } from '../shared';

/** /accounting/reports/receivables and /payables: who owes what, and for how long. */
export function AgeingPage() {
  return <WithBook>{() => <Ageing />}</WithBook>;
}

function Ageing() {
  const kind: PartySide = useLocation().pathname.endsWith('/payables') ? 'supplier' : 'customer';
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const asOf = params.get('asOf') ?? undefined;
  const groupId = params.get('groupId') ?? undefined;
  const search = params.get('q') ?? '';
  const all = params.get('all') === '1';
  const canParties = useCan('parties.party:read');
  const groups = usePartyGroups(canParties);
  const q = usePartyBalances({ kind, asOf, groupId, all, search: search || undefined });
  const set = (k: string, v: string | undefined) => {
    const n = new URLSearchParams(params);
    if (v) n.set(k, v); else n.delete(k);
    setParams(n, { replace: true });
  };
  const customer = kind === 'customer';
  const d = q.data;
  const overdue = d ? AGEING_BUCKETS.filter((b) => b !== 'notDue').reduce((s, b) => s + Number(d.totals.ageing[b]), 0) : 0;
  return (
    <>
      <PageHeader
        title={customer ? 'Receivables' : 'Payables'}
        description={customer ? 'What each customer owes, by how long it is past due (invoice date plus their credit days). Payments settle the oldest invoices first.' : 'What we owe each supplier, by how long it is past due.'}
        actions={
          <div className="flex rounded-md border p-0.5 text-sm">
            {(['receivables', 'payables'] as const).map((s) => (
              <Link key={s} to={`/accounting/reports/${s}`} className={cn('rounded px-3 py-1.5', (s === 'payables') === !customer ? 'bg-muted font-medium' : 'text-muted-foreground')}>{s === 'receivables' ? 'Receivables' : 'Payables'}</Link>
            ))}
          </div>
        }
      />
      <Card>
        <DataToolbar>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input value={search} onChange={(e) => set('q', e.target.value)} placeholder={`Find a ${kind}…`} className="pl-9" aria-label="Search" />
          </div>
          {canParties && (
            <div className="w-full sm:w-52">
              <Select value={groupId ?? '_'} onValueChange={(v) => set('groupId', v === '_' ? undefined : v)} aria-label="Group"
                options={[{ value: '_', label: 'All groups' }, ...(groups.data ?? []).filter((g) => g.kind === kind).map((g) => ({ value: g.id, label: g.name }))]} />
            </div>
          )}
          <Field label="As of"><DateInput value={asOf ?? d?.asOf} onChange={(v) => set('asOf', v)} /></Field>
          <label className="flex items-center gap-2 text-sm text-muted-foreground"><Checkbox checked={all} onCheckedChange={(v) => set('all', v === true ? '1' : undefined)} /> Include settled</label>
        </DataToolbar>
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : d && (
          <>
            <div className="grid grid-cols-2 gap-3 p-3 sm:grid-cols-4">
              <Stat label={customer ? 'Total receivable' : 'Total payable'} value={money(d.totals.balance)} hint={`${d.rows.length} ${kind}${d.rows.length === 1 ? '' : 's'} · ${fmtDate(d.asOf)}`} />
              <Stat label="Not yet due" value={money(d.totals.ageing.notDue)} />
              <Stat label="Overdue" value={money(String(overdue))} tone={overdue > 0 ? 'danger' : undefined} />
              <Stat label="Over 90 days" value={money(d.totals.ageing.d90plus)} tone={Number(d.totals.ageing.d90plus) > 0 ? 'danger' : undefined} />
            </div>
            {!d.rows.length ? <EmptyState title={`Nothing ${customer ? 'receivable' : 'payable'}`} description={`No ${kind} balances on ${fmtDate(d.asOf)}.`} /> : (
              <div className="overflow-x-auto">
                <table className="w-full min-w-[52rem] text-sm">
                  <thead>
                    <tr className="border-y bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                      <th className="px-4 py-2.5">{customer ? 'Customer' : 'Supplier'}</th>
                      {AGEING_BUCKETS.map((b) => <th key={b} className="px-3 py-2.5 text-right">{AGEING_LABELS[b]}</th>)}
                      <th className="px-4 py-2.5 text-right">Balance</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.rows.map((r) => (
                      <tr key={r.partyId} className={cn('border-b', canParties && 'cursor-pointer hover:bg-muted/40')} onClick={canParties ? () => navigate(`/parties/${r.partyId}`) : undefined}>
                        <td className="max-w-xs px-4 py-2">
                          <div className="flex items-center gap-2 truncate font-medium">{r.name}{r.overLimit && <Badge tone="danger">Over limit</Badge>}{!r.isActive && <Badge tone="outline">Inactive</Badge>}</div>
                          <div className="truncate text-xs text-muted-foreground">{[r.code, r.groupName, r.creditDays ? `${r.creditDays} days` : 'cash terms', r.lastDate ? `last ${fmtDate(r.lastDate)}` : null].filter(Boolean).join(' · ')}</div>
                        </td>
                        {AGEING_BUCKETS.map((b) => (
                          <td key={b} className={cn('px-3 py-2 text-right tabular', b !== 'notDue' && Number(r.ageing[b]) > 0 && (b === 'd1_30' ? 'text-warning' : 'text-destructive'))}>{money(r.ageing[b], { zeroAsDash: true })}</td>
                        ))}
                        <td className="px-4 py-2 text-right font-medium tabular">{money(r.balance)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-muted/30 font-medium">
                      <td className="px-4 py-2.5">Total</td>
                      {AGEING_BUCKETS.map((b) => <td key={b} className="px-3 py-2.5 text-right tabular">{money(d.totals.ageing[b], { zeroAsDash: true })}</td>)}
                      <td className="px-4 py-2.5 text-right tabular">{money(d.totals.balance)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </>
        )}
      </Card>
    </>
  );
}
