import { ArrowDownLeft, BookOpen, ChevronRight, Factory, Layers, Pencil, Store } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useCan } from '@/auth/session';
import { ChartCard, DailyBars, FiguresTable } from '@/components/charts';
import { CountUp } from '@/components/CountUp';
import { Badge, Button, Card, EmptyState, ErrorState, ListSkeleton, PageHeader, Skeleton } from '@/components/ui';
import { fmtDate, money } from '@/features/accounting/shared';
import { cn } from '@/lib/utils';
import {
  type Item, type LedgerResult, type Plan, useAccountGroups, useCategories, useItem, useItemLedger, useItems, useLots, usePlan, useRecipes, useStockCheck, useUnits,
} from '../api';
import { docLabel, qty, WithInventory } from '../shared';
import { ItemDialog } from './ItemsPage';
import { VariantsDialog } from './VariantsDialog';

export function ItemDetailPage() {
  return <WithInventory><Detail /></WithInventory>;
}

/* ---------- helpers ---------- */

const n = (v: string | null | undefined) => Number(v ?? 0);
const fmt = (v: number) => money(v.toFixed(2));
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const daysAgo = (k: number) => { const d = new Date(); d.setDate(d.getDate() - k); return d; };
/** A sale is a stock-out with the sale purpose (or none, which means sale). */
const isSale = (r: LedgerResult['rows'][number]) => r.docType === 'issue' && (r.purpose === 'sale' || r.purpose === null);

/** Units sold on each of the last `span` days, oldest first. */
function dailySold(rows: LedgerResult['rows'], span: number) {
  const days = Array.from({ length: span }, (_, i) => iso(daysAgo(span - 1 - i)));
  const at = new Map(days.map((d) => [d, 0]));
  for (const r of rows) if (isSale(r) && at.has(r.date)) at.set(r.date, (at.get(r.date) ?? 0) + n(r.qtyOut));
  return { days, values: days.map((d) => at.get(d) ?? 0) };
}

/* ---------- page ---------- */

function Detail() {
  const { id } = useParams();
  const navigate = useNavigate();
  const q = useItem(id);
  const canManage = useCan('inventory.item:manage');
  const canCreate = useCan('inventory.document:create');
  const canReport = useCan('inventory.report:read');
  const [editing, setEditing] = useState(false);
  const [variants, setVariants] = useState(false);

  if (q.isPending) return <Card><ListSkeleton /></Card>;
  if (q.isError) return <Card><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Card>;
  const item = q.data;

  return (
    <>
      <PageHeader
        title={item.name}
        description={[item.code, item.category, item.barcode && `Barcode ${item.barcode}`, item.parentName && `Size/colour of ${item.parentName}`].filter(Boolean).join(' · ')}
        actions={<>
          {canReport && !item.hasVariants && item.stockMode === 'stocked' && <Button variant="outline" onClick={() => navigate(`/inventory/reports/ledger?item=${item.id}`)}><BookOpen /> Stock card</Button>}
          {canCreate && !item.hasVariants && item.stockMode === 'stocked' && <Button variant="outline" onClick={() => navigate('/inventory/new/receipt')}><ArrowDownLeft /> Stock in</Button>}
          {canManage && <Button onClick={() => setEditing(true)}><Pencil /> Edit</Button>}
        </>}
      />
      <Chips item={item} />
      {item.hasVariants ? <Variants item={item} onManage={canManage ? () => setVariants(true) : undefined} /> : <Body item={item} />}
      {editing && <EditItem item={item} onClose={() => setEditing(false)} onVariants={() => { setEditing(false); setVariants(true); }} />}
      {variants && <VariantsDialog product={item} onClose={() => setVariants(false)} />}
    </>
  );
}

function EditItem({ item, onClose, onVariants }: { item: Item; onClose: () => void; onVariants: () => void }) {
  const units = useUnits();
  const cats = useCategories();
  const groups = useAccountGroups();
  if (!units.data) return null;
  return <ItemDialog item={item} units={units.data} cats={cats.data ?? []} groups={groups.data ?? []} onClose={onClose} onVariants={onVariants} />;
}

/** What kind of item this is, in a line of small labels. */
function Chips({ item }: { item: Item }) {
  const low = item.reorderLevel !== null && n(item.onHand) <= n(item.reorderLevel);
  const chips: { label: string; tone: 'neutral' | 'success' | 'warning' | 'danger' }[] = [];
  if (!item.isActive) chips.push({ label: 'Inactive', tone: 'neutral' });
  if (item.stockMode === 'made_on_sale') chips.push({ label: 'Made when sold', tone: 'neutral' });
  else if (item.stockMode === 'service') chips.push({ label: 'Service · no stock', tone: 'neutral' });
  else if (!item.hasVariants) {
    if (n(item.onHand) <= 0) chips.push({ label: 'Out of stock', tone: 'danger' });
    else if (low) chips.push({ label: 'At or below reorder level', tone: 'warning' });
    else chips.push({ label: 'In stock', tone: 'success' });
  }
  if (item.tracking !== 'none') chips.push({ label: item.tracking === 'serial' ? 'Serial numbers' : 'Batches', tone: 'neutral' });
  if (item.hasExpiry) chips.push({ label: item.shelfLifeDays ? `Expires · ${item.shelfLifeDays}-day shelf life` : 'Has expiry', tone: 'neutral' });
  if (item.makeIfShort) chips.push({ label: 'Made on sale', tone: 'neutral' });
  return <div data-enter="item" className="-mt-2 mb-4 flex flex-wrap gap-1.5">{chips.map((c) => <Badge key={c.label} tone={c.tone}>{c.label}</Badge>)}</div>;
}

/* ---------- a stocked item ---------- */

function Body({ item }: { item: Item }) {
  const canReport = useCan('inventory.report:read');
  const canStock = useCan('inventory.stock:read');
  const canLots = useCan('inventory.document:read');
  const canRecipes = useCan('inventory.recipe:read');
  const ledger = useItemLedger({ itemId: canReport ? item.id : undefined, from: iso(daysAgo(89)), to: iso(new Date()) });
  const recipes = useRecipes();
  const recipe = canRecipes ? recipes.data?.find((r) => r.outputItemId === item.id && r.isActive) : undefined;
  const plan = usePlan(recipe?.id, { qty: '1', unitId: item.baseUnitId }, !!recipe);
  const stocked = item.stockMode === 'stocked';
  const canMake = makeable(plan.data);
  const rows = ledger.data?.rows ?? [];
  const sold30 = dailySold(rows, 30).values.reduce((s, v) => s + v, 0);
  const perDay = sold30 / 30;
  const onHand = n(item.onHand);
  const cover = perDay > 0 ? onHand / perDay : null;
  const unit = item.baseUnitCode;

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 lg:gap-4">
        {!stocked ? <>
          <Kpi label="Can make now" value={!recipe ? '—' : plan.data ? <><CountUp text={qty(canMake.qty)} /> <span className="text-base text-muted-foreground">{unit}</span></> : <Skeleton className="h-7 w-20" />}
            hint={!recipe ? (item.stockMode === 'service' ? 'A service has no stock' : 'No recipe yet') : 'From the ingredients on hand'} />
          <Kpi label="Material cost" value={plan.data ? <CountUp text={money(plan.data.estimatedCost)} /> : '—'} hint={plan.data ? `A ${unit}, at average cost` : undefined} />
        </> : <>
        <Kpi label="On hand" value={<><CountUp text={qty(item.onHand)} /> <span className="text-base text-muted-foreground">{unit}</span></>} hint={item.reorderLevel ? `Reorder at ${qty(item.reorderLevel)} ${unit}` : 'No reorder level set'} />
        <Kpi label="Value at cost" value={item.avgCost ? <CountUp text={fmt(onHand * n(item.avgCost))} /> : '—'} hint={item.avgCost ? `${money(item.avgCost)} a ${unit}, average` : 'No cost yet'} />
        </>}
        {!stocked && <Kpi label="Sale price" value={item.salePrice ? <CountUp text={money(item.salePrice)} /> : '—'} hint={item.salePrice ? `A ${item.units.find((u) => u.unitId === item.salesUnitId)?.code ?? unit}` : 'No price set'} />}
        {stocked && <Kpi label="Sold, 30 days" value={canReport ? (ledger.data ? <><CountUp text={qty(sold30)} /> <span className="text-base text-muted-foreground">{unit}</span></> : <Skeleton className="h-7 w-20" />) : '—'}
          hint={canReport && ledger.data ? `${qty(perDay, 2)} ${unit} a day` : undefined} />}
        {stocked && <Kpi label="Days of cover" tone={cover !== null && cover < 14 ? 'danger' : undefined}
          value={!canReport ? '—' : !ledger.data ? <Skeleton className="h-7 w-16" /> : cover === null ? '—' : <><CountUp text={String(Math.floor(cover))} /> <span className="text-base text-muted-foreground">days</span></>}
          hint={canReport && ledger.data ? (cover === null ? 'No sales in 30 days' : 'At the last 30 days’ pace') : undefined} />}
        {!stocked && <Kpi label="Margin" value={marginOf(item, plan.data) === null ? '—' : `${marginOf(item, plan.data)!.toFixed(1)}%`} hint="Sale price against material cost" />}
      </div>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
        {!stocked ? (recipe ? <MadeFrom item={item} code={recipe.code} plan={plan.data} pending={plan.isPending} /> : <div className="hidden xl:block" />)
          : canReport ? <SoldChart rows={rows} ready={!!ledger.data} unit={unit} /> : <div className="hidden xl:block" />}
        <PriceCard item={item} plan={plan.data} />
      </div>

      <div className="grid items-start gap-4 lg:grid-cols-2">
        {canStock && stocked && <ByStore item={item} />}
        {canLots && stocked && item.tracking !== 'none' && <Batches item={item} />}
        {recipe && stocked && <MadeFrom item={item} code={recipe.code} plan={plan.data} pending={plan.isPending} />}
        {canRecipes && <UsedIn item={item} />}
        {canReport && (stocked || rows.length > 0) && <Movements rows={rows} ready={!!ledger.data} unit={unit} itemId={item.id} />}
      </div>
    </div>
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

function Panel({ title, description, action, children, className }: { title: string; description?: ReactNode; action?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <Card className={cn('p-4 sm:p-5', className)}>
      <div className="mb-3 flex items-start justify-between gap-2">
        <div className="min-w-0"><h2 className="text-[15px] font-semibold">{title}</h2>{description && <p className="text-sm text-muted-foreground">{description}</p>}</div>
        {action}
      </div>
      {children}
    </Card>
  );
}

const PanelLink = ({ to, children }: { to: string; children: ReactNode }) => <Link to={to} className="shrink-0 text-sm font-semibold text-primary hover:underline">{children}</Link>;

/* ---------- units sold a day ---------- */

function SoldChart({ rows, ready, unit }: { rows: LedgerResult['rows']; ready: boolean; unit: string }) {
  const [span, setSpan] = useState<30 | 90>(30);
  const d = dailySold(rows, span);
  const total = d.values.reduce((s, v) => s + v, 0);
  const fmtQ = (v: number) => `${qty(v, 2)} ${unit}`;
  const best = d.values.reduce((b, v, i) => (v > (d.values[b] ?? 0) ? i : b), 0);
  return (
    <ChartCard
      title="Units sold a day"
      description={ready ? `${qty(total)} ${unit} in ${span} days · ${qty(total / span, 2)} a day` : `Last ${span} days`}
      actions={
        <div role="tablist" aria-label="Period" className="flex rounded-full bg-muted p-1 text-xs font-bold">
          {([30, 90] as const).map((k) => (
            <button key={k} role="tab" aria-selected={span === k} onClick={() => setSpan(k)}
              className={cn('rounded-full px-3 py-1.5 transition-colors', span === k ? 'bg-card text-foreground shadow-card' : 'text-muted-foreground hover:text-foreground')}>{k} days</button>
          ))}
        </div>
      }
      table={ready && <FiguresTable head={['Date', 'Sold']} rows={d.days.map((day, i) => [fmtDate(day), fmtQ(d.values[i] ?? 0)]).reverse()} />}
    >
      {!ready ? <Skeleton className="h-[210px] w-full" /> : total === 0 ? (
        <p className="py-16 text-center text-sm text-muted-foreground">No sales in the last {span} days.</p>
      ) : (
        <>
          <DailyBars key={span} days={d.days} values={d.values} format={fmtQ} name="Sold" />
          <p className="mt-2 text-sm font-medium text-muted-foreground">Best day: <b className="font-bold text-foreground">{fmtDate(d.days[best])}</b> ({fmtQ(d.values[best] ?? 0)}).</p>
        </>
      )}
    </ChartCard>
  );
}

/* ---------- price and margin ---------- */

/** The sales unit's size in base units (1 when it sells in the base unit). */
const salesFactor = (item: Item) => n(item.units.find((u) => u.unitId === item.salesUnitId)?.factor ?? '1') || 1;
/** Cost of one base unit: average stock cost, or the recipe's material cost for a dish made when sold. */
const unitCost = (item: Item, plan?: Plan) => (item.avgCost ? n(item.avgCost) : plan ? n(plan.estimatedCost) : null);
function marginOf(item: Item, plan?: Plan) {
  const cost = unitCost(item, plan);
  if (!item.salePrice || cost === null) return null;
  const price = n(item.salePrice) / salesFactor(item);
  return price > 0 ? ((price - cost) / price) * 100 : null;
}

function PriceCard({ item, plan }: { item: Item; plan?: Plan }) {
  const price = item.salePrice ? n(item.salePrice) : null, cost = unitCost(item, plan);
  const margin = marginOf(item, plan);
  const salesUnit = item.units.find((u) => u.unitId === item.salesUnitId && !u.isBase);
  const unitsOf = item.units.filter((u) => !u.isBase);
  const row = (k: string, v: ReactNode) => <div className="flex items-baseline justify-between gap-3 border-b py-2.5 text-sm last:border-0"><dt className="text-muted-foreground">{k}</dt><dd className="min-w-0 truncate text-right font-semibold tabular">{v}</dd></div>;
  return (
    <Panel title="Price & details">
      <div className="mb-2 grid grid-cols-2 gap-3">
        <div className="rounded-2xl bg-muted/70 p-3"><div className="text-xs font-semibold text-muted-foreground">Sale price</div><div className="text-lg font-semibold tabular">{price !== null ? money(item.salePrice) : '—'}{price !== null && <span className="text-sm font-medium text-muted-foreground"> / {salesUnit?.code ?? item.baseUnitCode}</span>}</div>
          {price !== null && salesUnit && <div className="text-xs font-medium text-muted-foreground tabular">{fmt(price / salesFactor(item))} a {item.baseUnitCode}</div>}</div>
        <div className="rounded-2xl bg-muted/70 p-3"><div className="text-xs font-semibold text-muted-foreground">Margin on cost</div>
          <div className={cn('text-lg font-semibold tabular', margin !== null && margin < 0 && 'text-destructive')}>{margin !== null ? `${margin.toFixed(1)}%` : '—'}</div></div>
      </div>
      <dl>
        {row(item.avgCost ? 'Average cost' : 'Material cost', cost !== null ? `${fmt(cost)} / ${item.baseUnitCode}` : '—')}
        {row('Base unit', item.baseUnitCode)}
        {unitsOf.length > 0 && row('Other units', unitsOf.map((u) => `${u.code} = ${qty(u.factor, 4)} ${item.baseUnitCode}`).join(', '))}
        {row('VAT', item.effectiveVatCode ?? '—')}
        {row('Account group', item.accountGroupName ?? '—')}
        {item.genericName && row('Generic name', item.genericName)}
      </dl>
      {margin !== null && <p className="mt-2 text-xs text-muted-foreground">Margin compares the price of one {item.baseUnitCode} with its cost; VAT inside the price is not taken out.</p>}
    </Panel>
  );
}

/* ---------- where it is ---------- */

function ByStore({ item }: { item: Item }) {
  const q = useStockCheck({ itemId: item.id });
  const stores = (q.data?.stores ?? []).map((s) => ({ ...s, v: s.qty[item.id] })).filter((s) => s.v !== undefined && s.v !== false && s.v !== '0');
  const nums = stores.map((s) => (typeof s.v === 'string' ? n(s.v) : 0));
  const total = nums.reduce((a, b) => a + b, 0);
  return (
    <Panel title="Stock by store" description="On hand in each store you can see" action={<PanelLink to="/inventory/reports/locations">All stores</PanelLink>}>
      {q.isPending ? <Skeleton className="h-32 w-full rounded-2xl" /> : stores.length === 0 ? <Empty>Not in any store right now.</Empty> : (
        <ul className="space-y-2">
          {stores.map((s, i) => {
            const v = nums[i] ?? 0;
            return (
              <li key={s.warehouseId} data-enter="row" className="rounded-2xl bg-muted/70 p-3">
                <div className="flex items-center justify-between gap-3">
                  <span className="flex min-w-0 items-center gap-2"><Store className="size-4 shrink-0 text-muted-foreground" /><span className="truncate text-sm font-semibold">{s.name}</span>{s.branchName && <span className="hidden truncate text-xs text-muted-foreground sm:inline">· {s.branchName}</span>}</span>
                  <span className="shrink-0 text-sm font-semibold tabular">{typeof s.v === 'string' ? `${qty(s.v)} ${item.baseUnitCode}` : 'In stock'}</span>
                </div>
                {typeof s.v === 'string' && total > 0 && (
                  <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-foreground/[0.07]"><div className="anim-width h-full rounded-full bg-[var(--seq-4)]" style={{ width: `${Math.max(2, (v / total) * 100)}%`, ['--i' as string]: i }} /></div>
                )}
                {s.incoming && n(s.incoming) > 0 && <div className="mt-1.5 text-xs font-medium text-muted-foreground">{qty(s.incoming)} {item.baseUnitCode} on the way</div>}
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

/* ---------- batches ---------- */

function Batches({ item }: { item: Item }) {
  const q = useLots({ itemId: item.id });
  const lots = [...(q.data ?? [])].sort((a, b) => (a.expiryDate ?? '9').localeCompare(b.expiryDate ?? '9'));
  const left = lots.reduce((s, l) => s + n(l.qtyLeft), 0);
  return (
    <Panel title={item.tracking === 'serial' ? 'Serial numbers in stock' : 'Batches in stock'} description={q.data ? `${lots.length} ${lots.length === 1 ? 'lot' : 'lots'} · ${qty(left)} ${item.baseUnitCode} left` : undefined}
      action={<PanelLink to={`/inventory/reports/batches?search=${encodeURIComponent(item.code)}`}>All lots</PanelLink>}>
      {q.isPending ? <Skeleton className="h-32 w-full rounded-2xl" /> : lots.length === 0 ? <Empty>No lots in stock.</Empty> : (
        <ul className="space-y-2">
          {lots.slice(0, 6).map((l) => {
            const share = n(l.qtyIn) > 0 ? n(l.qtyLeft) / n(l.qtyIn) : 0;
            const tone = l.daysLeft === null ? null : l.daysLeft < 0 ? 'danger' : l.daysLeft <= 30 ? 'danger' : l.daysLeft <= 90 ? 'warning' : 'success';
            return (
              <li key={l.id} data-enter="row" className="rounded-2xl bg-muted/70 p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold">{l.serialNo ?? l.batchNo ?? 'No batch number'}</div>
                    <div className="truncate text-xs text-muted-foreground">{l.warehouseName} · in {fmtDate(l.receivedDate)}{l.expiryDate ? ` · expires ${fmtDate(l.expiryDate)}` : ''}</div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="text-sm font-semibold tabular">{qty(l.qtyLeft)} <span className="font-medium text-muted-foreground">of {qty(l.qtyIn)}</span></div>
                    {tone && <Badge tone={tone} className="mt-1">{(l.daysLeft ?? 0) < 0 ? 'Expired' : `${l.daysLeft} d left`}</Badge>}
                  </div>
                </div>
                <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-foreground/[0.07]"><div className="anim-width h-full rounded-full bg-[var(--seq-3)]" style={{ width: `${Math.max(2, share * 100)}%` }} /></div>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

/* ---------- recipe: what it is made of, and how many more the stock allows ---------- */

/** How many base units the ingredients on hand make, and which ingredient runs out first. */
function makeable(plan: Plan | undefined) {
  const comps = plan?.components ?? [];
  const limits = comps.map((c) => (n(c.baseQty) > 0 ? Math.floor(n(c.available) / n(c.baseQty)) : Infinity));
  const q = comps.length ? Math.min(...limits) : 0;
  return { qty: Number.isFinite(q) ? q : 0, limits, limiting: comps.length ? limits.indexOf(q) : -1 };
}

function MadeFrom({ item, code, plan, pending }: { item: Item; code: string; plan: Plan | undefined; pending: boolean }) {
  const comps = plan?.components ?? [];
  const { qty: canMake, limits, limiting } = makeable(plan);
  return (
    <Panel title="Made from" description={plan ? <>Recipe {code} · the stock on hand makes <b className="font-bold text-foreground">{qty(canMake)} {item.baseUnitCode}</b> more</> : `Recipe ${code}`}
      action={<PanelLink to="/inventory/recipes">Recipes</PanelLink>}>
      {pending ? <Skeleton className="h-32 w-full rounded-2xl" /> : (
        <>
          <ul className="space-y-2">
            {comps.map((c, i) => (
              <li key={c.itemId} data-enter="row">
                <Link to={`/inventory/items/${c.itemId}`} className={cn('flex items-center gap-3 rounded-2xl p-3 transition-colors', i === limiting ? 'bg-warning/[0.12] hover:bg-warning/20' : 'bg-muted/70 hover:bg-muted')}>
                  <Factory className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{c.itemName}</span><span className="block truncate text-xs text-muted-foreground">{c.itemCode} · {qty(c.baseQty, 4)} {c.baseUnitCode} a {item.baseUnitCode}</span></span>
                  <span className="shrink-0 text-right text-xs"><span className="block font-semibold tabular text-foreground">{qty(c.available)} {c.baseUnitCode}</span><span className="text-muted-foreground">{i === limiting ? 'runs out first' : `enough for ${Number.isFinite(limits[i] ?? 0) ? qty(limits[i] ?? 0) : '—'}`}</span></span>
                </Link>
              </li>
            ))}
          </ul>
          {plan && <p className="mt-3 text-sm font-medium text-muted-foreground">Estimated material cost: <b className="font-bold text-foreground">{money(plan.estimatedCost)}</b> a {item.baseUnitCode}.</p>}
        </>
      )}
    </Panel>
  );
}

function UsedIn({ item }: { item: Item }) {
  const recipes = useRecipes();
  const items = useItems({ products: 'include' });
  const used = (recipes.data ?? []).filter((r) => r.isActive && r.components.some((c) => c.itemId === item.id));
  if (!used.length) return null;
  const name = new Map((items.data ?? []).map((i) => [i.id, i.name]));
  return (
    <Panel title="Used to make" description={`${used.length} ${used.length === 1 ? 'recipe' : 'recipes'} take this item`}>
      <ul className="space-y-2">
        {used.map((r) => (
          <li key={r.id} data-enter="row">
            <Link to={`/inventory/items/${r.outputItemId}`} className="flex items-center gap-3 rounded-2xl bg-muted/70 p-3 transition-colors hover:bg-muted">
              <Layers className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{name.get(r.outputItemId) ?? r.name}</span><span className="block truncate text-xs text-muted-foreground">Recipe {r.code}</span></span>
              <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

/* ---------- recent movements ---------- */

function Movements({ rows, ready, unit, itemId }: { rows: LedgerResult['rows']; ready: boolean; unit: string; itemId: string }) {
  const latest = [...rows].reverse().slice(0, 7);
  return (
    <Panel title="Recent movements" description="Every unit in or out, newest first" action={<PanelLink to={`/inventory/reports/ledger?item=${itemId}`}>Stock card</PanelLink>}>
      {!ready ? <Skeleton className="h-40 w-full rounded-2xl" /> : latest.length === 0 ? <Empty>No movements in the last 90 days.</Empty> : (
        <ul className="divide-y">
          {latest.map((r, i) => {
            const d = n(r.qtyIn) - n(r.qtyOut);
            return (
              <li key={`${r.documentId}-${i}`} data-enter="row">
                <Link to={`/inventory/documents/${r.documentId}`} className="-mx-2 flex items-center gap-3 rounded-xl px-2 py-2.5 hover:bg-foreground/[0.035]">
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{docLabel(r.docType, r.purpose)}</span>
                    <span className="block truncate text-xs text-muted-foreground">{[r.number, r.partyName ?? r.warehouseName].filter(Boolean).join(' · ')}</span>
                  </span>
                  <span className="shrink-0 text-right">
                    <span className={cn('block text-sm font-bold tabular', d >= 0 ? 'text-success' : 'text-foreground')}>{d >= 0 ? '+' : '−'}{qty(Math.abs(d))} {unit}</span>
                    <span className="text-xs text-muted-foreground">{fmtDate(r.date)}</span>
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

/* ---------- a product with sizes/colours ---------- */

function Variants({ item, onManage }: { item: Item; onManage?: () => void }) {
  const q = useStockCheck({ itemId: item.id });
  const vs = q.data?.variants ?? [];
  return (
    <Panel title="Sizes & colours" description={`${item.variantCount} ${item.variantCount === 1 ? 'variant' : 'variants'} · stock is held on each one`}
      action={onManage && <Button variant="outline" size="sm" onClick={onManage}><Layers /> Manage</Button>}>
      {q.isPending ? <Skeleton className="h-40 w-full rounded-2xl" /> : vs.length === 0 ? <EmptyState title="No sizes or colours yet" /> : (
        <ul className="grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {vs.map((v) => (
            <li key={v.itemId} data-enter="row">
              <Link to={`/inventory/items/${v.itemId}`} className={cn('flex items-center gap-3 rounded-2xl bg-muted/70 p-3 transition-colors hover:bg-muted', !v.isActive && 'opacity-60')}>
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{v.label ?? v.name}</span><span className="block truncate text-xs text-muted-foreground">{v.code}{v.salePrice ? ` · ${money(v.salePrice)}` : ''}</span></span>
                <span className="shrink-0 text-sm font-semibold tabular">{qty(v.total)} {q.data?.item.baseUnitCode}</span>
                <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}

const Empty = ({ children }: { children: ReactNode }) => <p className="py-8 text-center text-sm text-muted-foreground">{children}</p>;
