import {
  ArrowDownLeft, ArrowLeftRight, ArrowUpRight, BookOpen, CalendarClock, CheckSquare, ChevronRight, Factory, PackageOpen, PackagePlus,
  Scale, ShoppingCart, SlidersHorizontal, Target, TrendingDown, TrendingUp, Truck, Wallet, Boxes, TriangleAlert, type LucideIcon,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import type { DocType } from '@erp/inventory-contracts';
import { useCan, useSession } from '@/auth/session';
import { ChartCard, FiguresTable, Legend, Sparkline, StripedBars, TickGauge } from '@/components/charts';
import { CountUp } from '@/components/CountUp';
import { Button, Card, Skeleton, TitleWords, Tooltip } from '@/components/ui';
import { type Dashboard, useDashboard } from '@/features/accounting/api';
import { money } from '@/features/accounting/shared';
import { useApprovals } from '@/features/iam/api';
import { type DocListRow, type InvDashboard, useDocuments, useInvDashboard, useStock, useWarehouses } from '@/features/inventory/api';
import { docLabel, storeScope, useActiveStoreValue } from '@/features/inventory/shared';
import { GoalDialog, useMonthSales } from '@/features/sales/goal';
import { useI18n } from '@/lib/i18n';
import { cn } from '@/lib/utils';

/* ---------- small helpers ---------- */

const n = (v: string | null | undefined) => Number(v ?? 0);
const fmt = (v: number) => money(v.toFixed(2));
const plural = (k: number, one: string, many = `${one}s`) => `${k.toLocaleString('en-IN')} ${k === 1 ? one : many}`;

function ago(when: string | null) {
  if (!when) return '';
  const s = (Date.now() - new Date(when).getTime()) / 1000;
  const rtf = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
  if (s < 60) return 'just now';
  if (s < 3600) return rtf.format(-Math.round(s / 60), 'minute');
  if (s < 86400) return rtf.format(-Math.round(s / 3600), 'hour');
  if (s < 86400 * 30) return rtf.format(-Math.round(s / 86400), 'day');
  return new Date(when).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

/** Change from the previous value, as "↗ 4.9%" in success or "↘ 3.2%" in danger. `upIsGood` flips the tone. */
function Delta({ now, before, upIsGood = true }: { now: number; before: number; upIsGood?: boolean }) {
  if (!before) return null;
  const pct = ((now - before) / Math.abs(before)) * 100;
  if (!Number.isFinite(pct) || Math.abs(pct) < 0.05) return <span className="text-xs font-semibold text-muted-foreground">no change</span>;
  const up = pct > 0, good = up === upIsGood;
  const Icon = up ? TrendingUp : TrendingDown;
  return (
    <span className={cn('inline-flex items-center gap-0.5 text-xs font-bold tabular', good ? 'text-success' : 'text-destructive')}>
      <Icon className="size-3.5" /> {Math.abs(pct).toFixed(1)}%
    </span>
  );
}

/** A glossy round icon, tinted with one colour. */
function Orb({ icon: Icon, color }: { icon: LucideIcon; color: string }) {
  return (
    <span className="grid size-11 shrink-0 place-items-center rounded-full text-white shadow-[0_6px_16px_-6px_var(--orb)]"
      style={{ ['--orb' as string]: color, background: `radial-gradient(circle at 32% 26%, color-mix(in oklab, ${color} 55%, white), ${color} 72%)` }}>
      <Icon className="size-5" strokeWidth={2.2} />
    </span>
  );
}

/* ---------- page ---------- */

export function DashboardPage() {
  const canMoney = useCan('accounting.report:read');
  const canStock = useCan('inventory.report:read');
  const canSales = useCan('sales.sale:read');
  const canApprovals = useCan('iam.approval:read');

  const stores = useWarehouses();
  const store = useActiveStoreValue(stores.data);
  const acc = useDashboard(canMoney);
  const inv = useInvDashboard(storeScope(store));
  const stock = useStock(storeScope(store));
  const approvals = useApprovals({ mine: true });

  const rows = canStock ? stock.data?.rows ?? [] : [];
  const low = rows.filter((r) => r.low).length;
  const expiring = rows.filter((r) => n(r.expiringQty) > 0).length;
  const pending = canApprovals ? approvals.data?.length ?? 0 : 0;

  return (
    <div className="space-y-4">
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-[minmax(0,1.45fr)_repeat(3,minmax(0,1fr))]">
        <Hero pending={pending} low={low} expiring={expiring} />
        {canMoney && <CashTile data={acc.data} />}
        {canStock && <StockTile data={inv.data} />}
        {canStock && <AttentionTile low={low} expiring={expiring} ready={!!stock.data} />}
      </div>

      {(canMoney || canStock || canSales) && (
        <div className="grid gap-4 xl:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)]">
          {(canMoney || canStock) && <MonthsChart acc={canMoney ? acc.data : undefined} inv={canStock ? inv.data : undefined} canMoney={canMoney} canStock={canStock} />}
          {canSales ? <SalesGauge /> : null}
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-2 xl:grid-cols-3">
        {canStock && <RecentActivity store={store} />}
        <Alerts pending={pending} low={low} expiring={expiring} store={store} canStock={canStock} canApprovals={canApprovals} />
        {canStock && <ByStore data={inv.data} />}
      </div>
    </div>
  );
}

/* ---------- greeting and the day in one sentence ---------- */

function Hero({ pending, low, expiring }: { pending: number; low: number; expiring: number }) {
  const { me } = useSession();
  const { t } = useI18n();
  const navigate = useNavigate();
  const first = me.user.displayName.split(' ')[0] ?? '';
  const now = new Date();
  const facts: ReactNode[] = [];
  if (pending) facts.push(<><b className="font-bold text-foreground">{plural(pending, 'approval')}</b> waiting for you</>);
  if (low) facts.push(<><b className="font-bold text-foreground">{plural(low, 'item')}</b> at or below reorder level</>);
  if (expiring) facts.push(<><b className="font-bold text-foreground">{plural(expiring, 'item')}</b> with batches expiring within 30 days</>);

  const actions = [
    { show: useCan('inventory.document:create'), label: 'Stock in', icon: PackagePlus, to: '/inventory/new/receipt' },
    { show: useCan('purchase.order:create'), label: 'Purchase order', icon: ShoppingCart, to: '/purchase/orders/new' },
    { show: useCan('accounting.journal:create'), label: 'New journal', icon: BookOpen, to: '/accounting/journals/new' },
  ].filter((a) => a.show).slice(0, 2);

  return (
    <div className="flex flex-col justify-center py-1 md:col-span-2 xl:col-span-1 xl:pr-2">
      <span data-enter="item" className="inline-flex w-fit items-center gap-2 rounded-full border bg-card px-3 py-1 text-xs font-semibold shadow-card">
        <span className="size-2 rounded-full bg-success" />
        {now.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'short' })} · {now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}
      </span>
      <h1 className="mt-3 text-[30px] font-semibold leading-[1.08] tracking-[-0.03em] sm:text-[34px]"><TitleWords text={t('dashboard.welcome', { name: first })} /></h1>
      <p data-enter="item" className="mt-2 max-w-md text-sm font-medium leading-relaxed text-muted-foreground">
        {facts.length === 0 ? 'Nothing needs you right now. Here’s how the business stands today.' : (
          <>Here’s what needs you today: {facts.map((f, i) => <span key={i}>{i > 0 && (i === facts.length - 1 ? ' and ' : ', ')}{f}</span>)}.</>
        )}
      </p>
      {actions.length > 0 && (
        <div data-enter="item" className="mt-4 flex flex-wrap gap-2">
          {actions.map((a, i) => (
            <Button key={a.to} variant={i === 0 ? 'default' : 'outline'} onClick={() => navigate(a.to)}><a.icon /> {a.label}</Button>
          ))}
        </div>
      )}
    </div>
  );
}

/* ---------- KPI tiles ---------- */

function Tile({ label, icon, color, to, children, foot, aside }: {
  label: string; icon: LucideIcon; color: string; to?: string; children: ReactNode; foot: ReactNode; aside?: ReactNode;
}) {
  const body = (
    <div data-enter="card" className="relative flex h-full min-h-[176px] flex-col overflow-hidden rounded-card border bg-card p-4 shadow-card transition-shadow sm:p-5 [a:hover>&]:shadow-pop">
      {/* soft rings in the corner, as on a coin */}
      <span aria-hidden className="pointer-events-none absolute -bottom-16 -right-10 size-44 rounded-full border-[14px] opacity-[0.05]" style={{ borderColor: color }} />
      <span aria-hidden className="pointer-events-none absolute -bottom-6 right-6 size-24 rounded-full border-[10px] opacity-[0.05]" style={{ borderColor: color }} />
      <div className="flex items-start justify-between gap-3">
        <span className="pt-1 text-sm font-semibold text-muted-foreground">{label}</span>
        <Orb icon={icon} color={color} />
      </div>
      <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-1">{children}</div>
      <div className="mt-auto flex items-end justify-between gap-3 pt-3">
        <span className="min-w-0 truncate text-xs font-semibold text-muted-foreground">{foot}</span>
        {aside && <div className="w-1/2 min-w-0 shrink-0 overflow-hidden">{aside}</div>}
      </div>
    </div>
  );
  return to ? <Link to={to} className="block rounded-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{body}</Link> : body;
}

const Big = ({ children }: { children: ReactNode }) => <span className="text-[26px] font-semibold leading-tight tracking-[-0.025em] tabular">{children}</span>;

function CashTile({ data }: { data: Dashboard | undefined }) {
  const cash = data?.months.map((m) => n(m.cash)) ?? [];
  return (
    <Tile label="Cash & bank" icon={Wallet} color="var(--primary)" to="/accounting" foot={data ? 'Month ends' : ''}
      aside={data && <Sparkline values={cash} color="var(--primary)" />}>
      {data ? <><Big><CountUp text={money(data.cashAndBank)} /></Big><Delta now={cash.at(-1) ?? 0} before={cash.at(-2) ?? 0} /></> : <Skeleton className="mt-1 h-8 w-32" />}
    </Tile>
  );
}

function StockTile({ data }: { data: InvDashboard | undefined }) {
  const v = data?.months.map((m) => n(m.closingValue)) ?? [];
  return (
    <Tile label="Stock value" icon={Boxes} color="var(--series-1)" to="/inventory" foot={data ? 'At cost' : ''}
      aside={data && <Sparkline values={v} color="var(--series-1)" />}>
      {data ? <><Big><CountUp text={fmt(v.at(-1) ?? 0)} /></Big><Delta now={v.at(-1) ?? 0} before={v.at(-2) ?? 0} /></> : <Skeleton className="mt-1 h-8 w-32" />}
    </Tile>
  );
}

function AttentionTile({ low, expiring, ready }: { low: number; expiring: number; ready: boolean }) {
  return (
    <Tile label="Low stock items" icon={TriangleAlert} color="var(--warning)" to="/inventory/reorder"
      foot={ready ? `${plural(expiring, 'item')} expiring in 30 days` : ''}>
      {ready ? (
        <>
          <Big><CountUp text={String(low)} /></Big>
          {low > 0 ? <span className="inline-flex items-center gap-1 text-xs font-bold text-destructive"><TriangleAlert className="size-3.5" /> to reorder</span>
            : <span className="text-xs font-bold text-success">all stocked</span>}
        </>
      ) : <Skeleton className="mt-1 h-8 w-16" />}
    </Tile>
  );
}

/* ---------- six months, money or stock ---------- */

function MonthsChart({ acc, inv, canMoney, canStock }: { acc?: Dashboard; inv?: InvDashboard; canMoney: boolean; canStock: boolean }) {
  const [view, setView] = useState<'money' | 'stock'>(canMoney ? 'money' : 'stock');
  const money6 = view === 'money';
  const months = money6 ? acc?.months : inv?.months;
  const series = money6
    ? [{ label: 'Income', color: 'var(--series-1)', values: acc?.months.map((m) => n(m.income)) ?? [] }, { label: 'Expenses', color: 'var(--series-2)', values: acc?.months.map((m) => n(m.expense)) ?? [] }]
    : [{ label: 'Stock in', color: 'var(--series-1)', values: inv?.months.map((m) => n(m.in)) ?? [] }, { label: 'Stock out', color: 'var(--series-2)', values: inv?.months.map((m) => n(m.out)) ?? [] }];
  const labels = months?.map((m) => m.month) ?? [];
  const [a, b] = series as [typeof series[0], typeof series[0]];
  const net = (i: number) => (a.values[i] ?? 0) - (b.values[i] ?? 0);
  const li = labels.length - 1;
  const goTo = money6 ? '/accounting' : '/inventory';

  const switcher = canMoney && canStock && (
    <div role="tablist" aria-label="Show" className="flex rounded-full bg-muted p-1 text-xs font-bold">
      {(['money', 'stock'] as const).map((k) => (
        <button key={k} role="tab" aria-selected={view === k} onClick={() => setView(k)}
          className={cn('rounded-full px-3 py-1.5 transition-colors', view === k ? 'bg-card text-foreground shadow-card' : 'text-muted-foreground hover:text-foreground')}>
          {k === 'money' ? 'Money' : 'Stock'}
        </button>
      ))}
    </div>
  );

  return (
    <ChartCard
      title={money6 ? 'Income and expenses' : 'Stock in and out'}
      description={money6 ? 'Last six months, as booked' : 'Value moved each month, at cost'}
      actions={<>
        {switcher}
        <Tooltip content={money6 ? 'Open Accounting' : 'Open Inventory'}>
          <Link to={goTo} aria-label={money6 ? 'Open Accounting' : 'Open Inventory'} className="grid size-9 place-items-center rounded-full border text-muted-foreground hover:bg-muted hover:text-foreground"><ArrowUpRight className="size-4" /></Link>
        </Tooltip>
      </>}
      table={months && <FiguresTable head={['Month', a.label, b.label, 'Net']} rows={labels.map((l, i) => [l, fmt(a.values[i] ?? 0), fmt(b.values[i] ?? 0), fmt(net(i))])} />}
    >
      {!months ? <Skeleton className="h-[270px] w-full" /> : (
        <>
          <Legend items={series} />
          <StripedBars key={view} labels={labels} series={series} format={fmt}
            extra={(i) => <div className="mt-1 flex justify-between border-t pt-1 font-semibold"><span>Net</span><span className="tabular">{fmt(net(i))}</span></div>} />
          <p className="mt-3 text-sm font-medium text-muted-foreground">
            {labels[li]?.split(' ')[0]} so far: <b className="font-bold text-foreground tabular">{fmt(a.values[li] ?? 0)}</b> {money6 ? 'in' : 'received'},{' '}
            <b className="font-bold text-foreground tabular">{fmt(b.values[li] ?? 0)}</b> {money6 ? 'out' : 'issued'} — net{' '}
            <b className={cn('font-bold tabular', net(li) >= 0 ? 'text-success' : 'text-destructive')}>{net(li) >= 0 ? '+' : '−'}{fmt(Math.abs(net(li)))}</b>
          </p>
        </>
      )}
    </ChartCard>
  );
}

/* ---------- this month's sales against the goal (or last month) ---------- */

function SalesGauge() {
  const m = useMonthSales();
  const canGoal = useCan('sales.register:manage');
  const [editing, setEditing] = useState(false);
  const versus = m.against === 'goal' ? `${m.monthName}’s goal` : m.against === 'last' ? `${m.prevName}’s total` : null;
  const left = m.target !== null ? m.target - m.now : 0;

  return (
    <Card className="flex flex-col p-4 sm:p-5">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-[15px] font-semibold">Sales this month</h2>
          <p className="text-sm text-muted-foreground">{versus ? `Against ${versus}` : 'Register sales'}</p>
        </div>
        <div className="flex gap-1.5">
          {canGoal && <Button size="sm" variant="outline" onClick={() => setEditing(true)}><Target /> {m.goal !== null ? 'Edit goal' : 'Set goal'}</Button>}
          <Tooltip content="Open sales analytics"><Link to="/sales/analytics" aria-label="Open sales analytics" className="grid size-9 place-items-center rounded-full border text-muted-foreground hover:bg-muted hover:text-foreground"><ArrowUpRight className="size-4" /></Link></Tooltip>
        </div>
      </div>
      {!m.ready ? <Skeleton className="mx-auto mt-6 h-40 w-full max-w-[320px]" /> : (
        <>
          <div className="mt-4 flex-1">
            <TickGauge share={m.share} label={m.target ? `${(m.share * 100).toFixed(1)}% of ${versus}` : 'Nothing to compare with yet'}>
              {m.target ? (
                <><div className="text-[34px] font-semibold leading-none tracking-[-0.03em] tabular"><CountUp text={(m.share * 100).toFixed(1)} />%</div><div className="mt-1 text-sm font-semibold text-muted-foreground">{m.against === 'goal' ? 'Sales goal' : `of ${m.prevName}`}</div></>
              ) : (
                <><div className="text-[34px] font-semibold leading-none tracking-[-0.03em] text-muted-foreground">—</div><div className="mt-1 text-sm font-semibold text-muted-foreground">no goal yet</div></>
              )}
            </TickGauge>
          </div>
          <div className="mt-4 flex items-end justify-between gap-3">
            <div><div className="text-xs font-semibold text-muted-foreground">Number of sales</div><div className="text-xl font-semibold tabular"><CountUp text={String(m.count)} /></div></div>
            <div className="text-right"><div className="text-xs font-semibold text-muted-foreground">Total sales</div><div className="text-xl font-semibold tabular"><CountUp text={money(m.amountText)} /></div></div>
          </div>
          <div className="mt-3 flex items-center gap-2 rounded-2xl bg-muted px-3 py-2.5 text-xs font-medium text-muted-foreground">
            {m.target !== null && left <= 0 ? <TrendingUp className="size-4 shrink-0 text-success" /> : <Target className="size-4 shrink-0" />}
            {m.target === null
              ? <span>No sales in {m.prevName} and no goal set.{canGoal ? ' Set a goal to measure the month against.' : ''}</span>
              : left <= 0
                ? <span><b className="font-bold text-foreground">{fmt(-left)}</b> past {versus}{m.daysLeft > 0 ? `, ${plural(m.daysLeft, 'day')} to go` : ''}.</span>
                : <span><b className="font-bold text-foreground">{fmt(left)}</b> to the <b className="font-bold text-foreground">{fmt(m.target)}</b> {m.against === 'goal' ? 'goal' : `of ${m.prevName}`}, {plural(m.daysLeft, 'day')} left.</span>}
          </div>
        </>
      )}
      {editing && <GoalDialog month={m.month} monthName={m.monthName} current={m.goal} suggest={m.last || undefined} onClose={() => setEditing(false)} />}
    </Card>
  );
}

/* ---------- what happened lately ---------- */

const DOC_ICON: Record<DocType, LucideIcon> = {
  opening: PackageOpen, receipt: ArrowDownLeft, issue: Truck, transfer: ArrowLeftRight, adjustment: SlidersHorizontal, production: Factory, cost: Scale,
};

function Panel({ title, description, action, children }: { title: string; description?: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Card className="flex flex-col p-4 sm:p-5">
      <div className="mb-3 flex items-start justify-between gap-2">
        <div className="min-w-0"><h2 className="text-[15px] font-semibold">{title}</h2>{description && <p className="text-sm text-muted-foreground">{description}</p>}</div>
        {action}
      </div>
      <div className="flex-1">{children}</div>
    </Card>
  );
}

function RecentActivity({ store }: { store: string | undefined }) {
  const q = useDocuments({ status: 'posted', ...storeScope(store), limit: 5 });
  const rows = q.data?.rows ?? [];
  const sub = (d: DocListRow) => [d.number, d.toWarehouseName ? `${d.warehouseName} → ${d.toWarehouseName}` : d.partyName ?? d.warehouseName].filter(Boolean).join(' · ');
  return (
    <Panel title="Recent activity" description="Stock documents posted" action={<Link to="/inventory/documents" className="text-sm font-semibold text-primary hover:underline">All</Link>}>
      {q.isPending ? <div className="space-y-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-[60px] w-full rounded-2xl" />)}</div>
        : rows.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">Nothing posted yet.</p> : (
          <ul className="space-y-2">
            {rows.map((d) => {
              const Icon = DOC_ICON[d.docType] ?? Boxes;
              return (
                <li key={d.id} data-enter="row">
                  <Link to={`/inventory/documents/${d.id}`} className="flex items-center gap-3 rounded-2xl bg-muted/70 p-2.5 pr-3 transition-colors hover:bg-muted">
                    <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-card text-muted-foreground shadow-card"><Icon className="size-[18px]" /></span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold">{docLabel(d.docType, d.purpose)}</span>
                      <span className="block truncate text-xs text-muted-foreground">{sub(d)}</span>
                    </span>
                    <span className="shrink-0 text-xs font-medium text-muted-foreground">{ago(d.postedAt ?? d.createdAt)}</span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
    </Panel>
  );
}

/* ---------- what needs a look: tinted rows, each with an icon and words (never colour alone) ---------- */

function Alerts({ pending, low, expiring, store, canStock, canApprovals }: { pending: number; low: number; expiring: number; store: string | undefined; canStock: boolean; canApprovals: boolean }) {
  const transit = useDocuments({ docType: 'transfer', status: 'in_transit', ...storeScope(store), limit: 1 }, canStock);
  const onTheWay = transit.data?.total ?? 0;
  const items = [
    canApprovals && { key: 'appr', icon: CheckSquare, tone: 'primary', title: 'Approvals', text: pending ? `${plural(pending, 'request')} waiting for you` : 'Nothing waiting for you', to: '/approvals', n: pending },
    canStock && { key: 'low', icon: TriangleAlert, tone: 'warning', title: 'Low stock', text: low ? `${plural(low, 'item')} at or below reorder level` : 'Everything above reorder level', to: '/inventory/reorder', n: low },
    canStock && { key: 'exp', icon: CalendarClock, tone: 'destructive', title: 'Expiring soon', text: expiring ? `${plural(expiring, 'item')} with batches expiring in 30 days` : 'No batches expiring in 30 days', to: '/inventory/reports/batches?days=30', n: expiring },
    canStock && { key: 'trf', icon: Truck, tone: 'success', title: 'On the way', text: onTheWay ? `${plural(onTheWay, 'transfer')} waiting to be received` : 'No transfers in transit', to: '/inventory/documents?docType=transfer&status=in_transit', n: onTheWay },
  ].filter(Boolean) as { key: string; icon: LucideIcon; tone: 'primary' | 'warning' | 'destructive' | 'success'; title: string; text: string; to: string; n: number }[];
  const tint = { primary: 'bg-primary/[0.07] text-primary', warning: 'bg-warning/[0.12] text-warning', destructive: 'bg-destructive/[0.07] text-destructive', success: 'bg-success/[0.08] text-success' };
  if (!items.length) return null;
  return (
    <Panel title="Needs a look" action={<Link to="/alerts" className="text-sm font-semibold text-primary hover:underline">All alerts</Link>}>
      <ul className="space-y-2">
        {items.map((a) => (
          <li key={a.key} data-enter="row">
            <Link to={a.to} className={cn('group flex items-center gap-3 rounded-2xl p-2.5 pr-3 transition-[filter] hover:brightness-[0.97] dark:hover:brightness-110', a.n ? tint[a.tone].split(' ')[0] : 'bg-muted/70')}>
              <span className={cn('grid size-10 shrink-0 place-items-center rounded-xl bg-card shadow-card', a.n ? tint[a.tone].split(' ')[1] : 'text-muted-foreground')}><a.icon className="size-[18px]" /></span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm font-semibold">{a.title}</span>
                <span className="block truncate text-xs text-muted-foreground">{a.text}</span>
              </span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5" />
            </Link>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/* ---------- where the stock sits ---------- */

function ByStore({ data }: { data: InvDashboard | undefined }) {
  const rows = [...(data?.byStore ?? [])].map((s) => ({ ...s, v: n(s.value) })).filter((s) => s.v > 0).sort((a, b) => b.v - a.v);
  const total = rows.reduce((s, r) => s + r.v, 0);
  return (
    <Panel title="Stock by store" description="Value on the shelves, at cost" action={<Link to="/inventory/reports/locations" className="text-sm font-semibold text-primary hover:underline">Details</Link>}>
      {!data ? <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-[68px] w-full rounded-2xl" />)}</div>
        : rows.length === 0 ? <p className="py-8 text-center text-sm text-muted-foreground">No stock yet.</p> : (
          <ul className="space-y-2">
            {rows.slice(0, 4).map((s, i) => (
              <li key={s.warehouseId} data-enter="row" className="rounded-2xl bg-muted/70 p-3">
                <div className="flex items-baseline justify-between gap-3">
                  <span className="min-w-0 truncate text-sm font-semibold">{s.name}</span>
                  <span className="shrink-0 text-sm font-semibold tabular">{fmt(s.v)}</span>
                </div>
                <div className="mt-2 flex items-center gap-3">
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-foreground/[0.07]">
                    <div className="anim-width h-full rounded-full bg-[var(--seq-4)]" style={{ width: `${Math.max(2, (s.v / total) * 100)}%`, ['--i' as string]: i }} />
                  </div>
                  <span className="w-10 shrink-0 text-right text-xs font-semibold text-muted-foreground tabular">{((s.v / total) * 100).toFixed(0)}%</span>
                </div>
              </li>
            ))}
          </ul>
        )}
    </Panel>
  );
}
