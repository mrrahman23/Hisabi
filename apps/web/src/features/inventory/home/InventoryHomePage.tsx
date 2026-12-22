import { AlertTriangle, ArrowDownToLine, CalendarClock, ClipboardList, Truck, ArrowLeftRight, ArrowUpFromLine, Boxes, Factory, SlidersHorizontal, TrendingDown } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useCan } from '@/auth/session';
import { BarList, ChartCard, FiguresTable, GroupedBars, TrendArea } from '@/components/charts';
import { Badge, Button, Card, CardHeader, Checkbox, DataTable, DataToolbar, EmptyState, ErrorState, ListSkeleton, PageHeader, Skeleton } from '@/components/ui';
import { cn } from '@/lib/utils';
import { DateInput, fmtDate, money, Stat } from '@/features/accounting/shared';
import { type InvDashboard, type StockRow, useDocuments, useInvDashboard, useItems, useRequests, useStock, useWarehouses } from '../api';
import { inUnit, qty, StoreFilter, storeScope, useScopedStore, WithInventory } from '../shared';

export function InventoryHomePage() {
  return <WithInventory><Home /></WithInventory>;
}

function Home() {
  const navigate = useNavigate();
  const canCreate = useCan('inventory.document:create');
  const stores = useWarehouses();
  const items = useItems();
  const [raw, setRaw] = useState<string | undefined>();
  const [store, setStore] = useScopedStore(raw, stores.data, setRaw);
  const [asOf, setAsOf] = useState('');
  const [search, setSearch] = useState('');
  const [zero, setZero] = useState(false);
  const q = useStock({ ...storeScope(store), asOf: asOf || undefined, search: search || undefined, includeZero: zero });
  const unitsOf = new Map((items.data ?? []).map((i) => [i.id, i]));
  const rows = q.data?.rows ?? [];
  const low = rows.filter((r) => r.low).length;
  const expiring = rows.filter((r) => Number(r.expiringQty) > 0).length;
  const actions = [
    { to: '/inventory/new/receipt', label: 'Stock in', icon: ArrowDownToLine },
    { to: '/inventory/new/issue', label: 'Stock out', icon: ArrowUpFromLine },
    { to: '/inventory/new/transfer', label: 'Transfer', icon: ArrowLeftRight },
    { to: '/inventory/new/production', label: 'Produce', icon: Factory },
    { to: '/inventory/new/adjustment', label: 'Adjust', icon: SlidersHorizontal },
  ];
  return (
    <>
      <PageHeader
        title="Inventory"
        description={asOf ? `Stock as at ${asOf}` : 'Stock on hand now, valued at the cost of each batch.'}
        actions={<div className="w-full sm:w-60"><StoreFilter stores={stores.data} value={store} onChange={setStore} /></div>}
      />
      {canCreate && (
        <div className="mb-4 grid grid-cols-3 gap-2 sm:flex sm:flex-wrap">
          {actions.map((a) => <Button key={a.to} variant="outline" onClick={() => navigate(a.to)} className="h-auto flex-col gap-1 py-2 sm:h-10 sm:flex-row sm:py-0"><a.icon /> {a.label}</Button>)}
        </div>
      )}
      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Stock value" value={money(q.data?.totalValue ?? '0')} />
        <Stat label="Items in stock" value={rows.filter((r) => Number(r.qty) > 0).length} />
        <Link to="/inventory/reports/batches?days=30" className="contents"><Stat label="Expiring in 30 days" value={expiring} tone={expiring ? 'danger' : undefined} hint="items · see batches →" /></Link>
        <Stat label="At or below reorder level" value={low} tone={low ? 'danger' : undefined} />
      </div>
      <Dashboard store={store} rows={q.data && !asOf && !search ? rows : undefined} />
      <OnTheWay store={store} />
      <Card>
        <CardHeader title="Stock on hand" description="Click an item for its stock card" />
        <DataToolbar search={search} onSearch={setSearch} placeholder="Search items…">
          <DateInput value={asOf} onChange={setAsOf} aria-label="As at date" />
          <label className="flex items-center gap-2 text-sm text-muted-foreground"><Checkbox checked={zero} onCheckedChange={(v) => setZero(v === true)} /> Show zero</label>
        </DataToolbar>
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
          <DataTable
            rows={rows}
            rowKey={(r) => r.itemId}
            onRowClick={(r) => navigate(`/inventory/items/${r.itemId}`)}
            empty={<EmptyState icon={<Boxes />} title={search ? 'No matching items' : 'No stock yet'} description={search ? undefined : 'Add items, then record opening stock or a stock in.'}
              action={!search && canCreate ? <Button onClick={() => navigate('/inventory/new/opening')}>Enter opening stock</Button> : undefined} />}
            columns={[
              { key: 'item', header: 'Item', cell: (r) => (
                <div className="min-w-0">
                  <div className="font-medium">{r.name}</div>
                  <div className="flex flex-wrap items-center gap-1 text-xs text-muted-foreground">{r.code}{r.category ? ` · ${r.category}` : ''}
                    {r.low && <Badge tone="danger">Low</Badge>}
                    {Number(r.expiringQty) > 0 && <Badge tone="warning"><AlertTriangle className="size-3" /> {qty(r.expiringQty)} {r.baseUnitCode} exp. by {fmtDate(r.firstExpiry)}</Badge>}
                  </div>
                </div>
              ) },
              { key: 'qty', header: 'Quantity', numeric: true, cell: (r) => {
                const it = unitsOf.get(r.itemId);
                const alt = inUnit(r.qty, it?.units.find((u) => u.unitId === (r.salesUnitId ?? '')));
                return <div className="tabular"><div>{qty(r.qty)} {r.baseUnitCode}</div>{alt && <div className="text-xs text-muted-foreground">≈ {alt}</div>}</div>;
              } },
              { key: 'cost', header: 'Avg. cost', numeric: true, hideOnMobile: true, cell: (r) => <span className="tabular">{r.avgCost ? `${money(r.avgCost)} / ${r.baseUnitCode}` : '—'}</span> },
              { key: 'value', header: 'Value', numeric: true, cell: (r) => <span className="tabular">{money(r.value, { zeroAsDash: true })}</span> },
            ]}
          />
        )}
      </Card>
    </>
  );
}

/* ---------- the graphical part ---------- */

const fmt = (v: number) => money(v.toFixed(2));
const IN_LABEL: Record<string, string> = {
  purchased: 'Bought', produced: 'Made in production', opening: 'Opening stock', transfer_in: 'Transferred in', customer_return: 'Returned by customers', adjusted: 'Count adjustments',
};
const OUT_LABEL: Record<string, string> = {
  sold: 'Sold', used: 'Used in production or kitchens', damaged: 'Damaged or expired', supplier_return: 'Returned to suppliers', transfer_out: 'Transferred out', adjusted: 'Count adjustments', other: 'Other issues',
};

function Dashboard({ store, rows }: { store: string | undefined; rows: StockRow[] | undefined }) {
  const d = useInvDashboard(storeScope(store));
  if (d.isError) return <Card className="mb-4"><ErrorState error={d.error} onRetry={() => void d.refetch()} /></Card>;
  if (!d.data) {
    return (
      <div className="mb-4 grid gap-4 lg:grid-cols-[1.6fr_1fr]">
        <Card className="p-5"><Skeleton className="h-64 w-full" /></Card>
        <Card className="p-5"><Skeleton className="h-64 w-full" /></Card>
      </div>
    );
  }
  return (
    <div className="mb-4 space-y-4">
      <FlowCharts data={d.data} />
      <div className="grid gap-4 lg:grid-cols-3">
        <ByStore data={d.data} store={store} />
        <ByCategory rows={rows} />
        <InOut data={d.data} />
      </div>
      {rows && <Attention rows={rows} />}
    </div>
  );
}

function FlowCharts({ data }: { data: InvDashboard }) {
  const m = data.months;
  const labels = m.map((x) => x.month);
  const inV = m.map((x) => Number(x.in)), outV = m.map((x) => Number(x.out)), close = m.map((x) => Number(x.closingValue));
  return (
    <div className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
      <ChartCard
        title="Stock in and out"
        description="Value moved each month, last six months"
        table={<FiguresTable head={['Month', 'In', 'Out', 'Net']} rows={m.map((x, i) => [x.month, fmt(inV[i]!), fmt(outV[i]!), fmt(inV[i]! - outV[i]!)])} />}
      >
        <GroupedBars
          labels={labels}
          format={fmt}
          series={[{ label: 'Stock in', color: 'var(--series-1)', values: inV }, { label: 'Stock out', color: 'var(--series-2)', values: outV }]}
          extra={(i) => {
            const n = inV[i]! - outV[i]!;
            return <div className="mt-1.5 flex justify-between border-t pt-1.5"><span>{n >= 0 ? 'Stock grew by' : 'Stock fell by'}</span><span className="tabular font-semibold">{fmt(Math.abs(n))}</span></div>;
          }}
        />
      </ChartCard>
      <ChartCard
        title="Stock value"
        description={`At each month end · now ${fmt(close[close.length - 1] ?? 0)}`}
        table={<FiguresTable head={['Month end', 'Stock value']} rows={m.map((x, i) => [x.month, fmt(close[i]!)])} />}
      >
        <TrendArea labels={labels} values={close} format={fmt} name="Stock value" />
      </ChartCard>
    </div>
  );
}

function ByStore({ data, store }: { data: InvDashboard; store: string | undefined }) {
  const rows = data.byStore.map((s) => ({ key: s.warehouseId, label: s.name, value: Number(s.value), to: `/inventory/reports/locations` }));
  return (
    <ChartCard title="Value by store" description={store ? 'Stores in the selected place' : 'Where your stock sits today'}>
      <BarList rows={rows} format={fmt} limit={7} otherLabel="Other stores" empty="No stock in any store" />
    </ChartCard>
  );
}

function ByCategory({ rows }: { rows: StockRow[] | undefined }) {
  const by = new Map<string, number>();
  for (const r of rows ?? []) {
    const top = r.category?.split(' › ')[0] ?? 'Uncategorised';
    by.set(top, (by.get(top) ?? 0) + Number(r.value));
  }
  return (
    <ChartCard title="Value by category" description="Top-level categories, today">
      {rows ? <BarList rows={[...by].map(([k, v]) => ({ key: k, label: k, value: v }))} format={fmt} limit={7} otherLabel="Other categories" empty="No stock yet" />
        : <p className="py-8 text-center text-sm text-muted-foreground">Clear the search and date to see this</p>}
    </ChartCard>
  );
}

/** Where stock came from, or where it went, over the six months. */
function InOut({ data }: { data: InvDashboard }) {
  const [side, setSide] = useState<'out' | 'in'>('out');
  const rec = side === 'out' ? data.outBy : data.inBy;
  const names = side === 'out' ? OUT_LABEL : IN_LABEL;
  const rows = Object.entries(rec).map(([k, v]) => ({ key: k, label: names[k] ?? k, value: Number(v) }));
  return (
    <ChartCard
      title={side === 'out' ? 'Where stock went' : 'Where stock came from'}
      description="By value, last six months"
      actions={
        <div role="group" aria-label="Direction" className="flex rounded-full bg-foreground/[0.055] p-0.5 text-xs font-bold">
          {(['out', 'in'] as const).map((s) => (
            <button key={s} aria-pressed={side === s} onClick={() => setSide(s)}
              className={cn('rounded-full px-3 py-1 transition-colors', side === s ? 'bg-raised text-foreground shadow-[0_2px_8px_#14241c1f]' : 'text-muted-foreground hover:text-foreground')}>
              {s === 'out' ? 'Out' : 'In'}
            </button>
          ))}
        </div>
      }
    >
      <BarList rows={rows} format={fmt} color={side === 'out' ? 'var(--series-2)' : 'var(--series-1)'} limit={7} empty="No movements in the last six months" />
    </ChartCard>
  );
}

/** Low stock and soon-to-expire, the two things to act on. */
function Attention({ rows }: { rows: StockRow[] }) {
  const low = rows.filter((r) => r.low).sort((a, b) => Number(a.qty) - Number(b.qty));
  const expiring = rows.filter((r) => Number(r.expiringQty) > 0).sort((a, b) => (a.firstExpiry ?? '').localeCompare(b.firstExpiry ?? ''));
  if (!low.length && !expiring.length) return null;
  const item = (r: StockRow, right: ReactNode) => (
    <li key={r.itemId}>
      <Link to={`/inventory/items/${r.itemId}`} className="-mx-2 flex items-center justify-between gap-3 rounded-xl px-2 py-2 text-sm hover:bg-foreground/[0.035]">
        <span className="min-w-0"><span className="block truncate font-semibold">{r.name}</span><span className="block truncate text-xs text-muted-foreground">{r.code}{r.category ? ` · ${r.category}` : ''}</span></span>
        {right}
      </Link>
    </li>
  );
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {low.length > 0 && (
        <Card className="p-4 sm:p-5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-[15px] font-semibold"><TrendingDown className="size-4 text-destructive" /> At or below reorder level · {low.length}</h2>
            <Link to="/inventory/reorder" className="text-sm font-semibold text-primary hover:underline">Reorder</Link>
          </div>
          <ul>{low.slice(0, 5).map((r) => item(r, <span className="shrink-0 text-right tabular"><span className="font-semibold">{qty(r.qty)} {r.baseUnitCode}</span><span className="block text-xs text-muted-foreground">reorder at {qty(r.reorderLevel)}</span></span>))}</ul>
        </Card>
      )}
      {expiring.length > 0 && (
        <Card className="p-4 sm:p-5">
          <div className="mb-2 flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-[15px] font-semibold"><CalendarClock className="size-4 text-warning" /> Expiring in 30 days · {expiring.length}</h2>
            <Link to="/inventory/reports/batches?days=30" className="text-sm font-semibold text-primary hover:underline">Batches</Link>
          </div>
          <ul>{expiring.slice(0, 5).map((r) => item(r, <span className="shrink-0 text-right tabular"><span className="font-semibold">{qty(r.expiringQty)} {r.baseUnitCode}</span><span className="block text-xs text-muted-foreground">from {fmtDate(r.firstExpiry)}</span></span>))}</ul>
        </Card>
      )}
    </div>
  );
}

/** Transfers waiting to be received and requests waiting to be filled: the hand-offs between stores. */
function OnTheWay({ store }: { store: string | undefined }) {
  const canRequests = useCan('inventory.request:read');
  const transit = useDocuments({ docType: 'transfer', status: 'in_transit', ...storeScope(store), limit: 5 });
  const asked = useRequests({ side: 'supplying', status: 'open', ...storeScope(store), limit: 5 }, canRequests);
  const t = transit.data?.rows ?? [];
  const a = canRequests ? (asked.data?.rows ?? []) : [];
  if (!t.length && !a.length) return null;
  return (
    <div className="mb-4 grid gap-4 lg:grid-cols-2">
      {t.length > 0 && (
        <Card className="p-4 sm:p-5">
          <Link to="/inventory/documents?type=transfer&status=in_transit" className="mb-2 flex items-center gap-2 text-sm font-medium hover:underline">
            <Truck className="size-4 text-warning" /> On the way · {transit.data?.total} to receive
          </Link>
          <ul className="space-y-1.5 text-sm">
            {t.map((d) => (
              <li key={d.id} className="flex flex-wrap gap-x-2">
                <Link className="text-primary hover:underline" to={`/inventory/documents/${d.id}`}>{d.number}</Link>
                <span className="text-muted-foreground">{d.warehouseName} → {d.toWarehouseName} · {fmtDate(d.date)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {a.length > 0 && (
        <Card className="p-4 sm:p-5">
          <Link to="/inventory/requests" className="mb-2 flex items-center gap-2 text-sm font-medium hover:underline">
            <ClipboardList className="size-4 text-warning" /> Asked of your stores · {asked.data?.total} open
          </Link>
          <ul className="space-y-1.5 text-sm">
            {a.map((r) => (
              <li key={r.id} className="flex flex-wrap gap-x-2">
                <Link className="text-primary hover:underline" to={`/inventory/requests/${r.id}`}>{r.number}</Link>
                <span className="text-muted-foreground">{r.warehouseName} asks {r.fromWarehouseName}{r.neededBy ? ` · by ${fmtDate(r.neededBy)}` : ''}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}
