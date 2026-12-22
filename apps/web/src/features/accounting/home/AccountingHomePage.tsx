import { ChevronRight, Plus } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { AGEING_BUCKETS, AGEING_LABELS, type PartySide } from '@erp/accounting-contracts';
import { Can, useCan } from '@/auth/session';
import { BarList, ChartCard, FiguresTable, GroupedBars, SegmentBar, TrendArea } from '@/components/charts';
import { Button, Card, CardBody, CardHeader, ErrorState, PageHeader, Skeleton } from '@/components/ui';
import { toDecimal } from '@/lib/money';
import { type Book, type Dashboard, useDashboard, useJournals, usePartyBalances, useReport } from '../api';
import { groupUrl, ledgerUrl } from '../drill';
import { fmtDate, JournalStatusBadge, money, Stat, WithBook, UnpostedNotice } from '../shared';

export function AccountingHomePage() {
  return <WithBook>{(book) => <Home book={book} />}</WithBook>;
}

const num = (v: string) => Number(v);
const fmt = (v: number) => money(v.toFixed(2));
const SERIES = { income: 'var(--series-1)', expense: 'var(--series-2)' };
const SEQ = ['var(--seq-1)', 'var(--seq-2)', 'var(--seq-3)', 'var(--seq-4)', 'var(--seq-5)'];

function Home({ book }: { book: Book }) {
  const navigate = useNavigate();
  const d = useDashboard();
  const pl = useReport('income_statement', {});
  const net = pl.data?.rows.find((r) => r.key === 'net_profit')?.values.current ?? null;

  return (
    <>
      <PageHeader
        title="Accounting"
        description={`${book.name} · ${book.baseCurrency} · as at ${fmtDate(book.today)}`}
        actions={<Can permission="accounting.journal:create"><Button onClick={() => navigate('/accounting/journals/new')}><Plus /> New journal</Button></Can>}
      />
      <UnpostedNotice />
      {d.isError ? <Card><ErrorState error={d.error} onRetry={() => void d.refetch()} /></Card> : (
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
            <Link to={groupUrl({ subtypes: ['cash', 'bank'] }, { to: book.today }, 'Cash & bank')} className="rounded-card hover:ring-2 hover:ring-primary/40">
              <Stat label="Cash & bank" value={d.data ? money(d.data.cashAndBank) : <Skeleton className="h-7 w-24" />} hint="See accounts →" />
            </Link>
            <Link to={groupUrl({ subtypes: ['receivable'] }, { to: book.today }, 'Receivables')} className="rounded-card hover:ring-2 hover:ring-primary/40">
              <Stat label="Receivables" value={d.data ? money(d.data.receivables) : <Skeleton className="h-7 w-24" />} hint="Owed to you →" />
            </Link>
            <Link to={groupUrl({ subtypes: ['payable'] }, { to: book.today }, 'Payables')} className="rounded-card hover:ring-2 hover:ring-primary/40">
              <Stat label="Payables" value={d.data ? money(d.data.payables) : <Skeleton className="h-7 w-24" />} hint="You owe →" />
            </Link>
            <Stat
              label="Net profit, this FY"
              value={net === null ? (pl.isPending ? <Skeleton className="h-7 w-24" /> : '—') : money(net)}
              tone={net !== null && toDecimal(net).isNegative() ? 'danger' : undefined}
              hint={<Link to="/accounting/reports/view/income_statement" className="hover:underline">Income statement →</Link>}
            />
          </div>

          {d.data ? <Charts data={d.data} /> : (
            <div className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
              <Card><CardBody><Skeleton className="h-64 w-full" /></CardBody></Card>
              <Card><CardBody><Skeleton className="h-64 w-full" /></CardBody></Card>
            </div>
          )}

          <div className="grid gap-4 lg:grid-cols-3">
            <Ageing kind="customer" />
            <Ageing kind="supplier" />
            <TopExpenses data={d.data} />
          </div>

          <RecentJournals />
        </div>
      )}
    </>
  );
}

/** Income vs expenses by month, and where cash & bank stood at each month end. */
function Charts({ data }: { data: Dashboard }) {
  const m = data.months;
  const labels = m.map((x) => x.month);
  const income = m.map((x) => num(x.income)), expense = m.map((x) => num(x.expense)), cash = m.map((x) => num(x.cash));
  const totalNet = income.reduce((s, v) => s + v, 0) - expense.reduce((s, v) => s + v, 0);
  return (
    <div className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
      <ChartCard
        title="Income and expenses"
        description={<>Last six months · net <span className={totalNet < 0 ? 'font-semibold text-destructive' : 'font-semibold text-foreground'}>{fmt(totalNet)}</span></>}
        table={<FiguresTable head={['Month', 'Income', 'Expenses', 'Net']} rows={m.map((x, i) => [x.month, fmt(income[i]!), fmt(expense[i]!), fmt(income[i]! - expense[i]!)])} />}
      >
        <GroupedBars
          labels={labels}
          format={fmt}
          series={[{ label: 'Income', color: SERIES.income, values: income }, { label: 'Expenses', color: SERIES.expense, values: expense }]}
          extra={(i) => {
            const n = income[i]! - expense[i]!;
            return <div className="mt-1.5 flex justify-between border-t pt-1.5"><span>Net</span><span className={n < 0 ? 'tabular font-semibold text-destructive' : 'tabular font-semibold'}>{fmt(n)}</span></div>;
          }}
        />
      </ChartCard>
      <ChartCard
        title="Cash & bank"
        description={`Balance at each month end · now ${fmt(cash[cash.length - 1] ?? 0)}`}
        table={<FiguresTable head={['Month end', 'Cash & bank']} rows={m.map((x, i) => [x.month, fmt(cash[i]!)])} />}
      >
        <TrendArea labels={labels} values={cash} format={fmt} name="Cash & bank" />
      </ChartCard>
    </div>
  );
}

/** Who owes (customers) or is owed (suppliers), split by how overdue. */
function Ageing({ kind }: { kind: PartySide }) {
  const canRead = useCan('accounting.report:read');
  const q = usePartyBalances({ kind }, canRead);
  const customer = kind === 'customer';
  const to = customer ? '/accounting/reports/receivables' : '/accounting/reports/payables';
  const t = q.data?.totals;
  const segments = AGEING_BUCKETS.map((b, i) => ({ key: b, label: AGEING_LABELS[b], value: Math.max(0, num(t?.ageing[b] ?? '0')), color: SEQ[i]! }));
  const total = segments.reduce((s, x) => s + x.value, 0);
  const overdue = total - (segments[0]?.value ?? 0);
  return (
    <ChartCard
      title={customer ? 'Receivables by age' : 'Payables by age'}
      description={t ? <>{customer ? 'Owed to you' : 'You owe'} {fmt(total)}{overdue > 0 && <> · <span className="font-semibold text-foreground">{fmt(overdue)} overdue</span></>}</> : 'Customers and suppliers in the books'}
      actions={<Link to={to} className="text-sm font-semibold text-primary hover:underline">Details</Link>}
    >
      {!canRead ? <p className="py-8 text-center text-sm text-muted-foreground">Needs access to reports</p>
        : q.isPending ? <Skeleton className="h-40 w-full" />
        : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        : total === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">{customer ? 'Nobody owes you anything' : 'Nothing owed to suppliers'}</p>
        : <SegmentBar segments={segments} total={total} format={fmt} to={() => to} />}
    </ChartCard>
  );
}

function TopExpenses({ data }: { data: Dashboard | undefined }) {
  const rows = (data?.topExpenses ?? []).map((e) => ({ key: e.accountId, label: e.name, value: num(e.amount), to: ledgerUrl(e.accountId, { from: data?.months[0]?.from, to: data?.asOf }) }));
  return (
    <ChartCard title="Where the money went" description="Biggest expense accounts, last six months">
      {data ? <BarList rows={rows} format={fmt} color="var(--series-2)" limit={6} otherLabel="Other expenses" empty="No expenses yet" /> : <Skeleton className="h-40 w-full" />}
    </ChartCard>
  );
}

function RecentJournals() {
  const recent = useJournals({ limit: 6 });
  return (
    <Card className="min-w-0">
      <CardHeader title="Recent journals" actions={<Link to="/accounting/journals" className="text-sm font-semibold text-primary hover:underline">All</Link>} />
      <ul className="divide-y">
        {(recent.data?.items ?? []).map((j) => (
          <li key={j.id}>
            <Link to={`/accounting/journals/${j.id}`} className="flex items-center gap-3 px-4 py-3 hover:bg-foreground/[0.03] sm:px-5">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 text-sm">{j.number && <span className="font-semibold tabular">{j.number}</span>} <JournalStatusBadge status={j.status} /></div>
                <div className="truncate text-xs text-muted-foreground">{fmtDate(j.date)} · {j.memo || '—'}</div>
              </div>
              <span className="text-sm font-semibold tabular">{money(j.total)}</span>
              <ChevronRight className="size-4 text-muted-foreground" />
            </Link>
          </li>
        ))}
        {recent.data?.items.length === 0 && <li className="px-4 py-6 text-center text-sm text-muted-foreground">No journals yet</li>}
      </ul>
    </Card>
  );
}
