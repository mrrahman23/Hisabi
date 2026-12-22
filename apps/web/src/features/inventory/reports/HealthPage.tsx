import { CircleAlert, CircleCheck, CircleDashed, CircleMinus, type LucideIcon } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link } from 'react-router';
import { BarList, ChartCard, FiguresTable } from '@/components/charts';
import { CountUp } from '@/components/CountUp';
import { Card, ErrorState, PageHeader, Skeleton } from '@/components/ui';
import { money } from '@/features/accounting/shared';
import { cn } from '@/lib/utils';
import { type StockHealth, useStockHealth, useWarehouses } from '../api';
import { qty, StoreFilter, storeScope, useScopedStore, WithInventory } from '../shared';

export function StockHealthPage() {
  return <WithInventory><Health /></WithInventory>;
}

const n = (v: string) => Number(v);
const fmt = (v: number) => money(v.toFixed(2));
type Status = StockHealth['items'][number]['status'];
const STATUS: Record<Status, { label: string; icon: LucideIcon; text: string; bar: string; hint: string }> = {
  critical: { label: 'Critical', icon: CircleAlert, text: 'text-destructive', bar: 'bg-destructive', hint: 'under a week left' },
  watch: { label: 'Watch', icon: CircleDashed, text: 'text-warning', bar: 'bg-warning', hint: 'under a month left' },
  healthy: { label: 'Healthy', icon: CircleCheck, text: 'text-success', bar: 'bg-success', hint: 'a month or more' },
  idle: { label: 'Not moving', icon: CircleMinus, text: 'text-muted-foreground', bar: 'bg-muted-foreground/40', hint: 'not sold or used in 30 days' },
};
const FILTERS: { key: 'risk' | Status | 'all'; label: string }[] = [
  { key: 'all', label: 'All' }, { key: 'risk', label: 'At risk' }, { key: 'idle', label: 'Not moving' }, { key: 'healthy', label: 'Healthy' },
];

function Health() {
  const stores = useWarehouses();
  const [raw, setRaw] = useState<string | undefined>();
  const [store, setStore] = useScopedStore(raw, stores.data, setRaw);
  const q = useStockHealth(storeScope(store));
  const d = q.data;

  return (
    <>
      <PageHeader title="Stock health" description="How long stock lasts at the pace it is sold or used, what is not moving, and what is about to expire."
        actions={<StoreFilter stores={stores.data} value={store} onChange={setStore} />} />
      {q.isError ? <Card><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Card> : (
        <div className="space-y-4">
          <Totals d={d} />
          <div className="grid grid-cols-1 items-start gap-4 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
            <Cover d={d} />
            <div className="space-y-4">
              <Expiry d={d} />
              <Accuracy d={d} />
            </div>
          </div>
          <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
            <SellThrough d={d} />
            <ValueByCategory d={d} />
          </div>
        </div>
      )}
    </>
  );
}

function Kpi({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'danger' }) {
  return (
    <div data-enter="item" className="h-full min-w-0 rounded-card border bg-card p-4 shadow-card sm:px-5">
      <div className="text-sm font-semibold text-muted-foreground">{label}</div>
      <div className={cn('mt-1.5 truncate text-xl font-semibold tracking-[-0.02em] tabular sm:text-[22px]', tone === 'danger' && 'text-destructive')}>{value}</div>
      {hint && <div className="mt-1 truncate text-xs font-medium text-muted-foreground">{hint}</div>}
    </div>
  );
}

function Totals({ d }: { d?: StockHealth }) {
  const sk = <Skeleton className="h-7 w-24" />;
  const t = d?.totals;
  const idle = d?.items.filter((i) => i.status === 'idle').length ?? 0;
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
      <Kpi label="Stock value" value={t ? <CountUp text={money(t.value)} /> : sk} hint={t && `${t.items} items in stock, at cost`} />
      <Kpi label="Median cover" value={t ? (t.medianCover === null ? '—' : <><CountUp text={String(t.medianCover)} /> <span className="text-base text-muted-foreground">days</span></>) : sk} hint="Half the moving items last longer than this" />
      <Kpi label="Stock turns" value={t ? (t.turns === null ? '—' : <><CountUp text={t.turns.toFixed(1)} />× <span className="text-base text-muted-foreground">a year</span></>) : sk}
        hint={t?.turns ? `About ${Math.round(365 / t.turns)} days on the shelf` : 'Cost of what went out in a year ÷ stock value'} />
      <Kpi label="Not moving" value={t ? <CountUp text={money(t.idleValue)} /> : sk} tone={t && n(t.idleValue) > 0 ? 'danger' : undefined} hint={t && `${idle} ${idle === 1 ? 'item' : 'items'} not sold or used in 30 days`} />
    </div>
  );
}

/* ---------- days of cover ---------- */

function Cover({ d }: { d?: StockHealth }) {
  const [f, setF] = useState<(typeof FILTERS)[number]['key']>('risk');
  const all = d?.items ?? [];
  const count = (k: (typeof FILTERS)[number]['key']) => all.filter((i) => k === 'all' || (k === 'risk' ? i.status === 'critical' || i.status === 'watch' : i.status === k)).length;
  const rows = all.filter((i) => f === 'all' || (f === 'risk' ? i.status === 'critical' || i.status === 'watch' : i.status === f));
  const CAP = 120;
  return (
    <ChartCard title="Days of cover" description="Stock on hand at the pace it was sold or used in the last 30 days"
      table={d && <FiguresTable head={['Item', 'On hand', 'Out, 30 days', 'Cover', 'Status']} rows={all.map((i) => [i.name, `${qty(i.qty)} ${i.unitCode}`, `${qty(i.sold30)} ${i.unitCode}`, i.cover === null ? '—' : `${i.cover} days`, STATUS[i.status].label])} />}>
      <div role="tablist" aria-label="Show" className="mb-3 flex flex-wrap gap-1.5">
        {FILTERS.map((x) => (
          <button key={x.key} role="tab" aria-selected={f === x.key} onClick={() => setF(x.key)}
            className={cn('flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-bold transition-colors', f === x.key ? 'border-transparent bg-primary text-primary-foreground' : 'bg-card text-muted-foreground hover:text-foreground')}>
            {x.label}{d && <span className={cn('rounded-full px-1.5 tabular', f === x.key ? 'bg-primary-foreground/20' : 'bg-muted')}>{count(x.key)}</span>}
          </button>
        ))}
      </div>
      {!d ? <Skeleton className="h-72 w-full rounded-2xl" /> : rows.length === 0 ? <p className="py-12 text-center text-sm text-muted-foreground">Nothing here.</p> : (
        <>
          <div className="mb-1 hidden grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_5.5rem] gap-3 px-2 text-[11px] font-semibold text-muted-foreground sm:grid">
            <span>Item</span><span className="flex justify-between"><span>0</span><span>30</span><span>60</span><span>90</span><span>{CAP}+ days</span></span><span className="text-right">Cover</span>
          </div>
          <ul className="max-h-[560px] space-y-1 overflow-y-auto pr-1">
            {rows.map((i, k) => {
              const s = STATUS[i.status];
              return (
                <li key={i.itemId} data-enter="row">
                  <Link to={`/inventory/items/${i.itemId}`} className="grid grid-cols-[minmax(0,1fr)_5.5rem] items-center gap-x-3 gap-y-1.5 rounded-xl px-2 py-2 hover:bg-foreground/[0.035] sm:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_5.5rem]">
                    <span className="min-w-0"><span className="block truncate text-sm font-semibold">{i.name}</span><span className="block truncate text-xs text-muted-foreground">{qty(i.qty)} {i.unitCode} on hand · {qty(i.sold30)} out in 30 days</span></span>
                    <span className="col-span-2 row-start-2 h-2 overflow-hidden rounded-full bg-foreground/[0.06] sm:col-span-1 sm:row-start-auto">
                      {i.cover !== null && <span className={cn('anim-width block h-full rounded-full', s.bar)} style={{ width: `${Math.max(2, (Math.min(CAP, i.cover) / CAP) * 100)}%`, ['--i' as string]: Math.min(k, 12) }} />}
                    </span>
                    <span className={cn('col-start-2 row-start-1 flex items-center justify-end gap-1 text-right text-xs font-bold sm:col-start-auto sm:row-start-auto', s.text)}>
                      <s.icon className="size-3.5 shrink-0" />{i.cover === null ? s.label : `${i.cover} d`}
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
          <p className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {(Object.keys(STATUS) as Status[]).map((k) => { const s = STATUS[k]; return <span key={k} className="flex items-center gap-1"><s.icon className={cn('size-3.5', s.text)} /><b className="font-semibold text-foreground">{s.label}</b> {s.hint}</span>; })}
          </p>
          {(f === 'risk' && rows.length > 0) && <p className="mt-2 text-sm"><Link to="/inventory/reorder" className="font-semibold text-primary hover:underline">Reorder what is running low →</Link></p>}
        </>
      )}
    </ChartCard>
  );
}

/* ---------- expiry exposure ---------- */

function Expiry({ d }: { d?: StockHealth }) {
  const LABEL = { expired: 'Already expired', d30: 'Within 30 days', d60: 'In 31–60 days', d90: 'In 61–90 days' } as const;
  const TONE = { expired: 'bg-destructive', d30: 'bg-destructive/70', d60: 'bg-warning', d90: 'bg-warning/50' } as const;
  const total = d ? d.expiry.reduce((s, e) => s + n(e.value), 0) : 0;
  return (
    <Card className="p-4 sm:p-5">
      <div className="mb-3 flex items-start justify-between gap-2">
        <div><h2 className="text-[15px] font-semibold">Expiry exposure</h2><p className="text-sm text-muted-foreground">Value at cost of batches near or past expiry</p></div>
        <Link to="/inventory/reports/batches?days=90" className="shrink-0 text-sm font-semibold text-primary hover:underline">Batches</Link>
      </div>
      {!d ? <Skeleton className="h-36 w-full rounded-2xl" /> : (
        <>
          <div className="mb-3 text-[26px] font-semibold tracking-[-0.025em] tabular"><CountUp text={fmt(total)} /></div>
          <ul className="space-y-2.5">
            {d.expiry.map((e, i) => (
              <li key={e.bucket} data-enter="row">
                <div className="flex items-baseline justify-between gap-3 text-sm"><span className="font-semibold">{LABEL[e.bucket]}</span><span className="tabular"><b className="font-semibold">{money(e.value)}</b> <span className="text-xs text-muted-foreground">· {e.lots} {e.lots === 1 ? 'lot' : 'lots'}</span></span></div>
                <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-foreground/[0.06]">{n(e.value) > 0 && <div className={cn('anim-width h-full rounded-full', TONE[e.bucket])} style={{ width: `${Math.max(2, (n(e.value) / (total || 1)) * 100)}%`, ['--i' as string]: i }} />}</div>
              </li>
            ))}
          </ul>
        </>
      )}
    </Card>
  );
}

/* ---------- count accuracy ---------- */

function Accuracy({ d }: { d?: StockHealth }) {
  const c = d?.counts;
  const pct = c && c.lines ? (c.exact / c.lines) * 100 : null;
  return (
    <Card className="p-4 sm:p-5">
      <div className="mb-2 flex items-start justify-between gap-2">
        <div><h2 className="text-[15px] font-semibold">Count accuracy</h2><p className="text-sm text-muted-foreground">Lines that matched the books, last 90 days</p></div>
        <Link to="/inventory/counts" className="shrink-0 text-sm font-semibold text-primary hover:underline">Counts</Link>
      </div>
      {!c ? <Skeleton className="h-20 w-full rounded-2xl" /> : c.lines === 0 ? <p className="py-4 text-sm text-muted-foreground">No counts posted in the last 90 days.</p> : (
        <div className="flex items-end justify-between gap-4">
          <div><div className="text-[26px] font-semibold tracking-[-0.025em] tabular"><CountUp text={pct!.toFixed(1)} />%</div><div className="text-xs text-muted-foreground">{c.exact} of {c.lines} lines exact · {c.counts} {c.counts === 1 ? 'count' : 'counts'}</div></div>
          <div className="text-right"><div className={cn('text-lg font-semibold tabular', n(c.variance) < 0 ? 'text-destructive' : 'text-foreground')}>{n(c.variance) < 0 ? '−' : '+'}{fmt(Math.abs(n(c.variance)))}</div><div className="text-xs text-muted-foreground">net difference at cost</div></div>
        </div>
      )}
    </Card>
  );
}

/* ---------- by category ---------- */

function SellThrough({ d }: { d?: StockHealth }) {
  const rows = (d?.categories ?? []).filter((c) => n(c.value) + n(c.sold30) > 0).sort((a, b) => b.sellThrough - a.sellThrough);
  return (
    <Card className="p-4 sm:p-5">
      <div className="mb-3"><h2 className="text-[15px] font-semibold">Sell-through</h2><p className="text-sm text-muted-foreground">Share of stock sold or used in 30 days, by category (at cost)</p></div>
      {!d ? <Skeleton className="h-48 w-full rounded-2xl" /> : (
        <BarList empty="No stock to measure" limit={8} format={(v) => `${v.toFixed(1)}%`} color="var(--series-1)"
          rows={rows.map((c) => ({ key: c.name, label: c.name, value: c.sellThrough, hint: `${money(c.sold30)} out · ${money(c.value)} left` }))} />
      )}
    </Card>
  );
}

function ValueByCategory({ d }: { d?: StockHealth }) {
  const rows = (d?.categories ?? []).filter((c) => n(c.value) > 0);
  const total = rows.reduce((s, c) => s + n(c.value), 0);
  const top = rows[0];
  return (
    <Card className="p-4 sm:p-5">
      <div className="mb-3"><h2 className="text-[15px] font-semibold">Value by category</h2><p className="text-sm text-muted-foreground">{top && total ? `${top.name} holds ${((n(top.value) / total) * 100).toFixed(0)}% of it` : 'Where the money sits, at cost'}</p></div>
      {!d ? <Skeleton className="h-48 w-full rounded-2xl" /> : (
        <BarList empty="No stock" limit={8} format={fmt} color="var(--series-2)" rows={rows.map((c) => ({ key: c.name, label: c.name, value: n(c.value) }))} />
      )}
    </Card>
  );
}
