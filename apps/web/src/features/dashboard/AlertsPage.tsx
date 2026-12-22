import { BookX, CalendarClock, CheckSquare, ChevronRight, Factory, PackageX, ShoppingCart, Truck, TriangleAlert, type LucideIcon } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useCan } from '@/auth/session';
import { Button, Card, PageHeader, Select, Skeleton } from '@/components/ui';
import { fmtDate } from '@/features/accounting/shared';
import { useUnposted } from '@/features/accounting/api';
import { useApprovals } from '@/features/iam/api';
import { type ReorderRow, useDocuments, useLots, useRecipes, useReorder, useWarehouses } from '@/features/inventory/api';
import { qty, storeOptions, storeScope, useActiveStoreValue, useDefaultStoreId, useStoresFor } from '@/features/inventory/shared';
import { useOrders } from '@/features/purchase/api';
import { DraftOrdersDialog, type Want } from '@/features/purchase/DraftOrdersDialog';
import { type AfterOrders, onOrderText, useAfterOrders } from '@/features/purchase/on-order';
import { cn } from '@/lib/utils';

type Group = 'stock' | 'expiry' | 'orders' | 'approvals';
const GROUPS: { key: Group | 'all'; label: string }[] = [
  { key: 'all', label: 'All' }, { key: 'stock', label: 'Stock' }, { key: 'expiry', label: 'Expiry' }, { key: 'orders', label: 'Orders & transfers' }, { key: 'approvals', label: 'Approvals & books' },
];

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const want = (r: ReorderRow, a: AfterOrders): Want => ({ itemId: r.itemId, code: r.code, name: r.name, baseUnitCode: r.baseUnitCode, baseQty: a.need, onOrder: a.onOrder });

/**
 * Everything waiting for a decision today, across modules, each row with the action that settles it.
 * Sections appear only for what the user may see; empty ones fold away.
 */
export function AlertsPage() {
  const [group, setGroup] = useState<Group | 'all'>('all');
  const can = {
    stock: useCan('inventory.report:read'), lots: useCan('inventory.document:read'), orders: useCan('purchase.order:read'),
    approvals: useCan('iam.approval:read'), books: useCan('accounting.journal:read'),
  };
  const stores = useWarehouses();
  const scope = storeScope(useActiveStoreValue(stores.data));

  // counts for the filter chips come from the same queries the sections use (react-query shares them)
  const lots = useLots({ ...scope, expiringWithinDays: 60 }, can.lots);
  const transit = useDocuments({ docType: 'transfer', status: 'in_transit', ...scope, limit: 50 }, can.stock);
  const toReceive = useOrders({ status: 'to_receive', limit: 100 });
  const approvals = useApprovals({ mine: true });
  const unposted = useUnposted({ status: 'open', limit: 20 }, can.books);
  const today = iso(new Date());
  const late = can.orders ? (toReceive.data?.rows ?? []).filter((o) => o.expectedDate && o.expectedDate < today) : [];
  const counts: Record<Group, number | undefined> = {
    stock: undefined, // known inside its section (store-specific)
    expiry: can.lots ? lots.data?.length : 0,
    orders: (can.stock ? transit.data?.total ?? 0 : 0) + late.length,
    approvals: (can.approvals ? approvals.data?.length ?? 0 : 0) + (can.books ? unposted.data?.total ?? 0 : 0),
  };
  const show = (g: Group) => group === 'all' || group === g;

  return (
    <>
      <PageHeader title="Alerts" description="What wants a decision today, with the action next to each." />
      <div data-enter="item" role="tablist" aria-label="Show" className="mb-4 flex flex-wrap gap-1.5">
        {GROUPS.map((g) => {
          const c = g.key === 'all' ? undefined : counts[g.key];
          return (
            <button key={g.key} role="tab" aria-selected={group === g.key} onClick={() => setGroup(g.key)}
              className={cn('flex items-center gap-1.5 rounded-full border px-3.5 py-1.5 text-sm font-bold transition-colors',
                group === g.key ? 'border-transparent bg-primary text-primary-foreground' : 'bg-card text-muted-foreground hover:text-foreground')}>
              {g.label}{c ? <span className={cn('rounded-full px-1.5 text-xs tabular', group === g.key ? 'bg-primary-foreground/20' : 'bg-muted')}>{c}</span> : null}
            </button>
          );
        })}
      </div>

      <div className="grid items-start gap-4 xl:grid-cols-2">
        {show('stock') && can.stock && <LowStock />}
        {show('expiry') && can.lots && (
          <Section icon={CalendarClock} tone="destructive" title="Expiring soon" count={lots.data?.length} loading={lots.isPending}
            description="Batches that expire within 60 days: sell or use them first, or write off what has expired."
            action={<Link to="/inventory/reports/batches?days=60" className="text-sm font-semibold text-primary hover:underline">All batches</Link>}
            empty="No batches expire in the next 60 days.">
            {[...(lots.data ?? [])].sort((a, b) => (a.daysLeft ?? 0) - (b.daysLeft ?? 0)).slice(0, 8).map((l) => {
              const expired = (l.daysLeft ?? 0) < 0;
              return (
                <Row key={l.id} title={<Link to={`/inventory/items/${l.itemId}`} className="hover:underline">{l.itemName}</Link>}
                  sub={<>{l.batchNo ?? l.serialNo ?? 'No batch'} · {qty(l.qtyLeft)} {l.baseUnitCode} left at {l.warehouseName} · {expired ? 'expired' : 'expires'} {fmtDate(l.expiryDate)}{!expired && ` (in ${l.daysLeft} d)`}</>}
                  tone={expired || (l.daysLeft ?? 99) <= 14 ? 'destructive' : 'warning'}
                  actions={<ActionLink to={`/inventory/new/issue`}>{expired ? 'Write off' : 'Move out'}</ActionLink>} />
              );
            })}
          </Section>
        )}
        {show('orders') && can.stock && (
          <Section icon={Truck} tone="primary" title="Transfers to receive" count={transit.data?.total} loading={transit.isPending}
            description="Stock on its way between stores. Receive it when it arrives." empty="Nothing in transit.">
            {(transit.data?.rows ?? []).slice(0, 6).map((d) => (
              <Row key={d.id} title={`${d.number} · ${d.warehouseName} → ${d.toWarehouseName}`} sub={<>Sent {fmtDate(d.date)} · {d.items}</>}
                actions={<ActionLink to={`/inventory/documents/${d.id}`} primary>Receive</ActionLink>} />
            ))}
          </Section>
        )}
        {show('orders') && can.orders && (
          <Section icon={ShoppingCart} tone="warning" title="Purchase orders running late" count={late.length} loading={toReceive.isPending}
            description="Open orders past their expected date." empty="No order is late."
            action={<Link to="/purchase/orders" className="text-sm font-semibold text-primary hover:underline">All orders</Link>}>
            {late.slice(0, 6).map((o) => (
              <Row key={o.id} title={`${o.number} · ${o.supplierName}`} tone="warning"
                sub={<>Expected {fmtDate(o.expectedDate)} · {o.receivedPct ?? 0}% received · for {o.warehouseName}</>}
                actions={<ActionLink to={`/purchase/orders/${o.id}`} primary>Receive</ActionLink>} />
            ))}
          </Section>
        )}
        {show('approvals') && can.approvals && (
          <Section icon={CheckSquare} tone="primary" title="Waiting for your approval" count={approvals.data?.length} loading={approvals.isPending} empty="Nothing waiting for you.">
            {(approvals.data ?? []).slice(0, 6).map((a) => (
              <Row key={a.id} title={a.documentType.replace(/[._]/g, ' ')} sub={<>From {a.requestedByName ?? 'a teammate'} · {fmtDate(a.createdAt.slice(0, 10))}</>}
                actions={<ActionLink to={`/approvals/${a.id}`} primary>Review</ActionLink>} />
            ))}
          </Section>
        )}
        {show('approvals') && can.books && (
          <Section icon={BookX} tone="destructive" title="Not yet in the books" count={unposted.data?.total} loading={unposted.isPending}
            description="Stock documents the accounts could not post. Fix the cause, then retry." empty="Every stock document is in the books."
            action={<Link to="/accounting/unposted" className="text-sm font-semibold text-primary hover:underline">Open the list</Link>}>
            {(unposted.data?.items ?? []).slice(0, 5).map((u) => (
              <Row key={u.id} title={`${u.documentNumber ?? u.what}`} tone="destructive" sub={u.error} actions={<ActionLink to="/accounting/unposted">Retry</ActionLink>} />
            ))}
          </Section>
        )}
      </div>
    </>
  );
}

/* ---------- low stock, per store, with ordering and making ---------- */

function LowStock() {
  const navigate = useNavigate();
  const stores = useWarehouses();
  const readable = useStoresFor(stores.data, 'inventory.report:read').filter((s) => s.isActive);
  const def = useDefaultStoreId(readable, 'inventory.report:read');
  const [picked, setPicked] = useState<string | undefined>();
  const warehouseId = picked ?? (def || undefined);
  const q = useReorder(warehouseId, false);
  const recipes = useRecipes();
  const canOrder = useCan('purchase.order:create');
  const canMake = useCan('inventory.document:create');
  const [drafting, setDrafting] = useState<Want[] | null>(null);
  const made = new Set((recipes.data ?? []).filter((r) => r.isActive).map((r) => r.outputItemId));
  const rows = (q.data?.rows ?? []).filter((r) => r.low).sort((a, b) => Number(a.onHand) - Number(b.onHand));
  const po = useAfterOrders(warehouseId, rows);
  const buyable = po.loading ? [] : rows.filter((r) => !made.has(r.itemId) && po.of(r).need > 0);
  const storeName = readable.find((s) => s.id === warehouseId)?.name;

  return (
    <Section icon={TriangleAlert} tone="warning" title="Running low" count={q.data ? rows.length : undefined} loading={q.isPending || stores.isPending}
      description={<>At or below the reorder level{storeName ? ` in ${storeName}` : ''}, counting what is on its way. Orders not yet received, drafts too, are taken off what to buy.</>}
      action={readable.length > 1 && <Select value={warehouseId ?? ''} onValueChange={setPicked} options={storeOptions(readable)} className="h-9 w-44" aria-label="Store" />}
      footer={canOrder && buyable.length > 0 && warehouseId && (
        <Button className="mt-3 w-full sm:w-auto" onClick={() => setDrafting(buyable.map((r) => want(r, po.of(r))))}><ShoppingCart /> Draft every reorder ({buyable.length})</Button>
      )}
      empty="Every item with a reorder level has enough stock here.">
      {rows.slice(0, 8).map((r) => {
        const out = Number(r.onHand) <= 0;
        const a = po.of(r);
        const ordered = onOrderText(a, r.baseUnitCode, (n) => qty(n));
        return (
          <Row key={r.itemId} tone={out ? 'destructive' : 'warning'} icon={out ? PackageX : undefined}
            title={<Link to={`/inventory/items/${r.itemId}`} className="hover:underline">{r.name}</Link>}
            sub={<>{out ? 'Out' : `${qty(r.onHand)} ${r.baseUnitCode} on hand`} · reorder at {qty(r.reorderLevel)}{Number(r.incoming) > 0 ? ` · ${qty(r.incoming)} on the way` : ''}{ordered && ` · ${ordered}`}</>}
            actions={made.has(r.itemId)
              ? canMake && <Button size="sm" variant="outline" onClick={() => navigate('/inventory/new/production')}><Factory /> Make</Button>
              : a.covered && a.orders[0] ? <ActionLink to={`/purchase/orders/${a.orders[0].id}`}>{a.drafts >= a.onOrder ? 'See draft' : 'See order'}</ActionLink>
              : canOrder && warehouseId && !po.loading && a.need > 0 && <Button size="sm" variant="outline" onClick={() => setDrafting([want(r, a)])}>Order {qty(a.need)}</Button>} />
        );
      })}
      {drafting && warehouseId && <DraftOrdersDialog warehouseId={warehouseId} warehouseName={storeName} wants={drafting} onClose={() => setDrafting(null)} />}
    </Section>
  );
}

/* ---------- building blocks ---------- */

type Tone = 'primary' | 'warning' | 'destructive' | 'success';
const TINT: Record<Tone, string> = { primary: 'bg-primary/[0.08] text-primary', warning: 'bg-warning/[0.14] text-warning', destructive: 'bg-destructive/[0.08] text-destructive', success: 'bg-success/[0.1] text-success' };

function Section({ icon: Icon, tone, title, description, count, loading, action, footer, empty, children }: {
  icon: LucideIcon; tone: Tone; title: string; description?: ReactNode; count?: number; loading?: boolean; action?: ReactNode; footer?: ReactNode; empty: string; children: ReactNode;
}) {
  const none = !loading && !count;
  return (
    <Card className="p-4 sm:p-5">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="flex min-w-0 gap-3">
          <span className={cn('grid size-10 shrink-0 place-items-center rounded-xl', none ? 'bg-muted text-muted-foreground' : TINT[tone])}><Icon className="size-5" /></span>
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-[15px] font-semibold">{title}{!!count && <span className="rounded-full bg-muted px-2 text-xs font-bold tabular">{count}</span>}</h2>
            {description && <p className="text-sm text-muted-foreground">{description}</p>}
          </div>
        </div>
        {action && <div className="shrink-0">{action}</div>}
      </div>
      {loading ? <div className="space-y-2">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-14 w-full rounded-2xl" />)}</div>
        : none ? <p className="rounded-2xl bg-muted/60 px-4 py-5 text-center text-sm text-muted-foreground">{empty}</p>
          : <ul className="space-y-2">{children}</ul>}
      {!loading && !none && footer}
    </Card>
  );
}

function Row({ title, sub, actions, tone, icon: Icon }: { title: ReactNode; sub: ReactNode; actions?: ReactNode; tone?: Tone; icon?: LucideIcon }) {
  return (
    <li data-enter="row" className="flex flex-col gap-2 rounded-2xl bg-muted/60 p-3 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 items-start gap-2.5">
        {tone && <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', tone === 'destructive' ? 'bg-destructive' : tone === 'warning' ? 'bg-warning' : tone === 'success' ? 'bg-success' : 'bg-primary')} aria-hidden />}
        <div className="min-w-0">
          <div className="flex items-center gap-1.5 truncate text-sm font-semibold">{Icon && <Icon className="size-4 shrink-0 text-destructive" />}{title}</div>
          <div className="truncate text-xs text-muted-foreground">{sub}</div>
        </div>
      </div>
      {actions && <div className="flex shrink-0 gap-2 pl-4 sm:pl-0">{actions}</div>}
    </li>
  );
}

function ActionLink({ to, children, primary }: { to: string; children: ReactNode; primary?: boolean }) {
  return (
    <Button size="sm" variant={primary ? 'default' : 'outline'} asChild>
      <Link to={to}>{children}{primary && <ChevronRight />}</Link>
    </Button>
  );
}
