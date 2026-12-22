import { Target, TrendingDown, TrendingUp } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import { useCan } from '@/auth/session';
import { BarList, ChartCard, DailyBars, FiguresTable, Legend, WeekHeatmap } from '@/components/charts';
import { CountUp } from '@/components/CountUp';
import { Button, Card, ErrorState, PageHeader, Select, Skeleton } from '@/components/ui';
import { fmtDate, money } from '@/features/accounting/shared';
import { qty } from '@/features/inventory/shared';
import { cn } from '@/lib/utils';
import { type SalesAnalytics, useRegisters, useSalesAnalytics } from './api';
import { GoalDialog, useMonthSales } from './goal';

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const n = (v: string) => Number(v);
const fmt = (v: number) => money(v.toFixed(2));
const SPANS = [7, 30, 90] as const;

export function SalesAnalyticsPage() {
  const [span, setSpan] = useState<(typeof SPANS)[number]>(30);
  const [registerId, setRegisterId] = useState('');
  const regs = useRegisters();
  const to = new Date(), from = new Date(); from.setDate(to.getDate() - (span - 1));
  const q = useSalesAnalytics({ from: iso(from), to: iso(to), registerId: registerId || undefined });
  const d = q.data;

  return (
    <>
      <PageHeader title="Sales analytics" description="What the registers sold, against the period before of the same length."
        actions={<>
          {(regs.data?.length ?? 0) > 1 && (
            <Select value={registerId || 'all'} onValueChange={(v) => setRegisterId(v === 'all' ? '' : v)} className="h-10 w-full sm:w-56" aria-label="Register"
              options={[{ value: 'all', label: 'All registers' }, ...(regs.data ?? []).map((r) => ({ value: r.id, label: r.name }))]} />
          )}
          <Segmented value={span} onChange={setSpan} options={SPANS.map((s) => ({ value: s, label: `${s} days` }))} />
        </>} />
      {q.isError ? <Card><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Card> : (
        <div className="space-y-4">
          <Totals d={d} span={span} />
          <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)]">
            <Daily d={d} span={span} />
            <GoalCard />
          </div>
          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
            <TopItems d={d} />
            <ByRegister d={d} />
            <WhenCard d={d} />
            <Customers d={d} />
          </div>
        </div>
      )}
    </>
  );
}

function Segmented<T extends string | number>({ value, onChange, options }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[] }) {
  return (
    <div role="tablist" aria-label="Period" className="flex rounded-full bg-muted p-1 text-xs font-bold">
      {options.map((o) => (
        <button key={String(o.value)} role="tab" aria-selected={value === o.value} onClick={() => onChange(o.value)}
          className={cn('rounded-full px-3 py-1.5 transition-colors', value === o.value ? 'bg-card text-foreground shadow-card' : 'text-muted-foreground hover:text-foreground')}>{o.label}</button>
      ))}
    </div>
  );
}

/* ---------- headline figures ---------- */

function Change({ now, before }: { now: number; before: number }) {
  if (!before) return <span className="text-xs font-semibold text-muted-foreground">{now ? 'nothing before to compare' : ''}</span>;
  const pct = ((now - before) / Math.abs(before)) * 100;
  const up = pct >= 0, Icon = up ? TrendingUp : TrendingDown;
  return <span className={cn('inline-flex items-center gap-0.5 text-xs font-bold tabular', up ? 'text-success' : 'text-destructive')}><Icon className="size-3.5" /> {Math.abs(pct).toFixed(1)}% <span className="font-medium text-muted-foreground">vs before</span></span>;
}

function Kpi({ label, value, change }: { label: string; value: ReactNode; change?: ReactNode }) {
  return (
    <div data-enter="item" className="h-full min-w-0 rounded-card border bg-card p-4 shadow-card sm:px-5">
      <div className="text-sm font-semibold text-muted-foreground">{label}</div>
      <div className="mt-1.5 truncate text-xl font-semibold tracking-[-0.02em] tabular sm:text-[22px]">{value}</div>
      <div className="mt-1 min-h-4 truncate">{change}</div>
    </div>
  );
}

function Totals({ d, span }: { d?: SalesAnalytics; span: number }) {
  const t = d?.totals;
  const sk = <Skeleton className="h-7 w-24" />;
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
      <Kpi label={`Sales, ${span} days`} value={t ? <CountUp text={money(t.revenue)} /> : sk} change={t && <Change now={n(t.revenue)} before={n(t.prevRevenue)} />} />
      <Kpi label="Number of sales" value={t ? <CountUp text={String(t.sales)} /> : sk} change={t && <Change now={t.sales} before={t.prevSales} />} />
      <Kpi label="Average sale" value={t ? <CountUp text={money(t.average)} /> : sk} change={t && <Change now={n(t.average)} before={n(t.prevAverage)} />} />
      <Kpi label="Returns" value={t ? <CountUp text={money(t.returns)} /> : sk} change={t && <span className="text-xs font-medium text-muted-foreground">{t.returnCount} {t.returnCount === 1 ? 'return' : 'returns'}{n(t.revenue) > 0 ? ` · ${((n(t.returns) / (n(t.revenue) + n(t.returns))) * 100).toFixed(1)}% of sales` : ''}</span>} />
    </div>
  );
}

/* ---------- day by day, with the period before ---------- */

function Daily({ d, span }: { d?: SalesAnalytics; span: number }) {
  const cur = d?.days.map((x) => n(x.amount)) ?? [];
  const prev = d?.days.map((x) => n(x.prevAmount)) ?? [];
  const best = cur.reduce((b, v, i) => (v > (cur[b] ?? 0) ? i : b), 0);
  return (
    <ChartCard title="Sales by day" description={d ? `${fmtDate(d.from)} – ${fmtDate(d.to)}, against ${fmtDate(d.prevFrom)} – ${fmtDate(d.prevTo)}` : `Last ${span} days`}
      table={d && <FiguresTable head={['Date', 'Sales', 'Number', 'Day before period']} rows={[...d.days].reverse().map((x) => [fmtDate(x.date), money(x.amount), String(x.sales), `${fmtDate(x.prevDate)}: ${money(x.prevAmount)}`])} />}>
      {!d ? <Skeleton className="h-[230px] w-full" /> : cur.every((v) => v === 0) && prev.every((v) => v === 0) ? (
        <p className="py-16 text-center text-sm text-muted-foreground">No register sales in this period or the one before.</p>
      ) : (
        <>
          <Legend items={[{ label: 'This period', color: 'var(--series-1)' }, { label: 'Period before (dashed)', color: 'var(--series-2)' }]} />
          <DailyBars key={span} days={d.days.map((x) => x.date)} values={cur} format={fmt} name="Sales" line={prev} lineDays={d.days.map((x) => x.prevDate)} avgName="Before" />
          {cur[best] ? <p className="mt-2 text-sm font-medium text-muted-foreground">Best day: <b className="font-bold text-foreground">{fmtDate(d.days[best]?.date)}</b> ({fmt(cur[best] ?? 0)}).</p> : null}
        </>
      )}
    </ChartCard>
  );
}

/* ---------- the month's goal ---------- */

function GoalCard() {
  const m = useMonthSales();
  const canGoal = useCan('sales.register:manage');
  const [editing, setEditing] = useState(false);
  const pct = Math.min(100, m.share * 100);
  return (
    <Card className="p-4 sm:p-5">
      <div className="mb-3 flex items-start justify-between gap-2">
        <div><h2 className="text-[15px] font-semibold">{m.monthName} goal</h2><p className="text-sm text-muted-foreground">Register sales, the whole business</p></div>
        {canGoal && <Button size="sm" variant="outline" onClick={() => setEditing(true)}><Target /> {m.goal !== null ? 'Edit' : 'Set goal'}</Button>}
      </div>
      {!m.ready ? <Skeleton className="h-28 w-full rounded-2xl" /> : m.goal === null ? (
        <div className="rounded-2xl bg-muted/70 p-4 text-sm text-muted-foreground">
          No goal for {m.monthName} yet. So far <b className="font-bold text-foreground">{money(m.amountText)}</b> from {m.count} sales{m.last ? `; ${m.prevName} made ${fmt(m.last)}` : ''}.
        </div>
      ) : (
        <>
          <div className="flex items-baseline justify-between gap-3">
            <span className="text-[28px] font-semibold tracking-[-0.03em] tabular"><CountUp text={pct.toFixed(1)} />%</span>
            <span className="text-sm text-muted-foreground tabular">{money(m.amountText)} of {fmt(m.goal)}</span>
          </div>
          <div className="mt-2 h-2.5 overflow-hidden rounded-full bg-foreground/[0.07]" role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label="Share of the goal reached">
            <div className="anim-width h-full rounded-full bg-primary" style={{ width: `${Math.max(1.5, pct)}%` }} />
          </div>
          <p className="mt-3 text-sm text-muted-foreground">
            {m.now >= m.goal ? <>Goal reached, <b className="font-bold text-foreground">{fmt(m.now - m.goal)}</b> over.</>
              : <><b className="font-bold text-foreground">{fmt(m.goal - m.now)}</b> to go in {m.daysLeft} {m.daysLeft === 1 ? 'day' : 'days'}: about <b className="font-bold text-foreground">{fmt((m.goal - m.now) / Math.max(1, m.daysLeft))}</b> a day.</>}
          </p>
        </>
      )}
      {editing && <GoalDialog month={m.month} monthName={m.monthName} current={m.goal} suggest={m.last || undefined} onClose={() => setEditing(false)} />}
    </Card>
  );
}

/* ---------- what sold, where, when, to whom ---------- */

function Panel({ title, description, children, action }: { title: string; description?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <Card className="p-4 sm:p-5">
      <div className="mb-3 flex items-start justify-between gap-2"><div><h2 className="text-[15px] font-semibold">{title}</h2>{description && <p className="text-sm text-muted-foreground">{description}</p>}</div>{action}</div>
      {children}
    </Card>
  );
}

function TopItems({ d }: { d?: SalesAnalytics }) {
  const total = d ? d.items.reduce((s, i) => s + n(i.amount), 0) : 0;
  return (
    <Panel title="Best sellers" description="By sales value in the period">
      {!d ? <Skeleton className="h-48 w-full rounded-2xl" /> : (
        <BarList empty="Nothing sold in this period" limit={8} format={fmt}
          rows={d.items.map((i) => ({ key: i.itemId + i.unitCode, to: `/inventory/items/${i.itemId}`, value: n(i.amount),
            label: i.name, hint: `${qty(i.qty)} ${i.unitCode}${total ? ` · ${((n(i.amount) / total) * 100).toFixed(1)}%` : ''}` }))} />
      )}
    </Panel>
  );
}

function ByRegister({ d }: { d?: SalesAnalytics }) {
  return (
    <Panel title="By register" description="Which till took the money">
      {!d ? <Skeleton className="h-48 w-full rounded-2xl" /> : (
        <BarList empty="No register sales in this period" format={fmt} color="var(--series-2)"
          rows={d.registers.map((r) => ({ key: r.registerId, value: n(r.amount), label: r.name, hint: `${r.code} · ${r.sales} ${r.sales === 1 ? 'sale' : 'sales'}` }))} />
      )}
    </Panel>
  );
}

function WhenCard({ d }: { d?: SalesAnalytics }) {
  const counts = Array.from({ length: 7 }, () => Array<number>(24).fill(0));
  for (const h of d?.hours ?? []) {
    const t = new Date(h.hour);
    const row = counts[(t.getDay() + 6) % 7]!;
    row[t.getHours()] = (row[t.getHours()] ?? 0) + h.sales;
  }
  let best: [number, number, number] = [0, 0, 0];
  counts.forEach((r, di) => r.forEach((v, hi) => { if (v > best[2]) best = [di, hi, v]; }));
  const WEEK = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  const hr = (h: number) => new Date(2000, 0, 1, h).toLocaleTimeString('en-US', { hour: 'numeric' });
  return (
    <ChartCard title="When sales happen" description={best[2] ? `Busiest: ${WEEK[best[0]]} ${hr(best[1])}–${hr((best[1] + 1) % 24)} · ${best[2]} sales` : 'Weekday and hour, in your time zone'}
      table={d && <FiguresTable head={['Weekday', 'Hour', 'Sales']} rows={counts.flatMap((r, di) => r.map((v, hi) => (v ? [WEEK[di], hr(hi), String(v)] : null)).filter(Boolean) as string[][])} />}>
      {!d ? <Skeleton className="h-52 w-full rounded-2xl" /> : d.hours.length === 0 ? <p className="py-12 text-center text-sm text-muted-foreground">No sales in this period.</p> : <WeekHeatmap counts={counts} />}
    </ChartCard>
  );
}

function Customers({ d }: { d?: SalesAnalytics }) {
  return (
    <Panel title="Top customers" description="Named customers by sales value" action={<Link to="/parties" className="text-sm font-semibold text-primary hover:underline">Customers</Link>}>
      {!d ? <Skeleton className="h-48 w-full rounded-2xl" /> : d.customers.length === 0 ? <p className="py-10 text-center text-sm text-muted-foreground">No named customers in this period.</p> : (
        <ul className="space-y-2">
          {d.customers.map((c, i) => {
            const initials = c.name.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
            const body = (
              <>
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-accent text-xs font-bold text-accent-foreground">{initials}</span>
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{c.name}</span><span className="block truncate text-xs text-muted-foreground">{c.sales} {c.sales === 1 ? 'sale' : 'sales'} · last {fmtDate(c.last.slice(0, 10))}{c.phone ? ` · ${c.phone}` : ''}</span></span>
                <span className="shrink-0 text-sm font-semibold tabular">{money(c.amount)}</span>
              </>
            );
            return (
              <li key={c.partyId ?? `${c.name}-${i}`} data-enter="row">
                {c.partyId ? <Link to={`/parties/${c.partyId}`} className="flex items-center gap-3 rounded-2xl bg-muted/70 p-2.5 pr-3 hover:bg-muted">{body}</Link>
                  : <div className="flex items-center gap-3 rounded-2xl bg-muted/70 p-2.5 pr-3">{body}</div>}
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}
