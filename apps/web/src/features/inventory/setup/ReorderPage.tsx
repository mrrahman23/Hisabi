import { CircleCheck, ClipboardList, Save, ShoppingCart, TrendingDown } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useCan } from '@/auth/session';
import { Badge, Button, Card, Checkbox, EmptyState, ErrorState, Input, ListSkeleton, PageHeader, Select } from '@/components/ui';
import { SALE_MODE_LABELS, type SaleMode } from '@erp/inventory-contracts';
import { DraftOrdersDialog, type Want } from '@/features/purchase/DraftOrdersDialog';
import { useAfterOrders } from '@/features/purchase/on-order';
import { type ReorderRow, useReorder, useSaveStoreItems, useWarehouses } from '../api';
import { qty, storeOptions, useDefaultStoreId, useStoresFor, WithInventory } from '../shared';

export function ReorderPage() {
  return <WithInventory><Reorder /></WithInventory>;
}

type Edit = { reorderLevel: string; reorderQty: string; maxQty: string; binLocation: string; saleMode: string };
const editOf = (r: ReorderRow): Edit => ({
  reorderLevel: r.storeReorderLevel ? qty(r.storeReorderLevel, 6) : '', reorderQty: r.reorderQty ? qty(r.reorderQty, 6) : '', maxQty: r.maxQty ? qty(r.maxQty, 6) : '', binLocation: r.binLocation ?? '', saleMode: r.saleMode ?? '',
});

function Reorder() {
  const navigate = useNavigate();
  const stores = useWarehouses();
  const canManage = useCan('inventory.store:manage');
  const canRequest = useCan('inventory.request:create');
  const canOrder = useCan('purchase.order:create');
  const [drafting, setDrafting] = useState<Want[] | null>(null);
  const readable = useStoresFor(stores.data, 'inventory.report:read');
  const active = readable.filter((s) => s.isActive);
  const [picked, setPicked] = useState<string | undefined>();
  const def = useDefaultStoreId(active, 'inventory.report:read');
  const warehouseId = picked ?? (def || undefined);
  const [all, setAll] = useState(false);
  const q = useReorder(warehouseId, all);
  const save = useSaveStoreItems();
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const rows = q.data?.rows ?? [];
  const changed = Object.keys(edits);
  const po = useAfterOrders(warehouseId, rows);

  const setEdit = (r: ReorderRow, k: keyof Edit, v: string) => setEdits({ ...edits, [r.itemId]: { ...(edits[r.itemId] ?? editOf(r)), [k]: v } });
  const val = (r: ReorderRow, k: keyof Edit) => (edits[r.itemId] ?? editOf(r))[k];
  const switchStore = (v: string) => { setPicked(v); setEdits({}); setSelected(new Set()); };
  const toggle = (id: string, on: boolean) => { const s = new Set(selected); if (on) s.add(id); else s.delete(id); setSelected(s); };

  const submit = () => {
    if (!warehouseId) return;
    save.mutate({
      warehouseId,
      items: changed.map((itemId) => {
        const e = edits[itemId]!;
        return { itemId, reorderLevel: e.reorderLevel.trim() || null, reorderQty: e.reorderQty.trim() || null, maxQty: e.maxQty.trim() || null, binLocation: e.binLocation.trim() || null, saleMode: (e.saleMode || null) as SaleMode | null };
      }),
    }, { onSuccess: () => setEdits({}) });
  };
  const request = () => {
    const lines = rows.filter((r) => selected.has(r.itemId) && r.suggestedQty && Number(r.suggestedQty) > 0)
      .map((r) => ({ itemId: r.itemId, unitId: r.baseUnitId, qty: r.suggestedQty! }));
    navigate('/inventory/requests/new', { state: { prefill: { warehouseId, lines } } });
  };

  /** The ticked rows, or every row with something to buy when none is ticked. */
  const draft = () => {
    const pick = rows.filter((r) => (selected.size ? selected.has(r.itemId) : r.low) && po.of(r).need > 0);
    setDrafting(pick.map((r) => ({ itemId: r.itemId, code: r.code, name: r.name, baseUnitCode: r.baseUnitCode, baseQty: po.of(r).need, onOrder: po.of(r).onOrder })));
  };
  const buyable = !po.loading && rows.some((r) => (selected.size ? selected.has(r.itemId) : r.low) && po.of(r).need > 0);

  if (stores.isPending) return <Card><ListSkeleton /></Card>;
  const num = (r: ReorderRow, k: keyof Edit, label: string) => canManage
    ? <Input inputMode="decimal" value={val(r, k)} onChange={(e) => setEdit(r, k, e.target.value)} placeholder={k === 'reorderLevel' && r.itemReorderLevel ? qty(r.itemReorderLevel) : '—'} className="h-8 w-24 text-right tabular" aria-label={`${label} of ${r.name}`} />
    : <span className="tabular">{val(r, k) || (k === 'reorderLevel' && r.reorderLevel ? qty(r.reorderLevel) : '—')}</span>;

  return (
    <>
      <PageHeader title="Reorder" description="Items at or below their reorder level in a store, counting transfers on their way. Purchase orders not yet received, drafts included, are taken off what to buy. Levels set here apply to this store only; empty uses the item's level."
        actions={
          <div className="flex flex-wrap gap-2">
            {canManage && changed.length > 0 && <Button variant="outline" loading={save.isPending} onClick={submit}><Save /> Save settings ({changed.length})</Button>}
            {canRequest && <Button variant={canOrder ? 'outline' : 'default'} disabled={!selected.size} onClick={request}><ClipboardList /> Request selected</Button>}
            {canOrder && <Button disabled={!buyable || !warehouseId} onClick={draft}><ShoppingCart /> {selected.size ? 'Draft orders for selected' : 'Draft purchase orders'}</Button>}
          </div>
        } />
      <Card>
        <div className="flex flex-col gap-3 border-b p-4 sm:flex-row sm:items-center sm:px-5">
          <Select value={warehouseId ?? ''} onValueChange={switchStore} className="w-full sm:w-64" options={storeOptions(active)} aria-label="Store" />
          <label className="flex items-center gap-2 text-sm text-muted-foreground"><Checkbox checked={all} onCheckedChange={(v) => setAll(v === true)} /> Show all items (edit levels)</label>
        </div>
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : rows.length === 0 ? (
          <EmptyState icon={<TrendingDown />} title={all ? 'No items' : 'Nothing to reorder'} description={all ? undefined : 'Every item with a reorder level has enough stock here. Tick "Show all items" to set levels.'} />
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  {canRequest && <th className="w-10 px-3 py-2.5" />}
                  <th className="min-w-52 px-3 py-2.5 font-medium">Item</th>
                  <th className="whitespace-nowrap px-3 py-2.5 text-right font-medium">On hand</th>
                  <th className="px-3 py-2.5 text-right font-medium">Coming</th>
                  {po.known && <th className="whitespace-nowrap px-3 py-2.5 text-right font-medium">On order</th>}
                  <th className="whitespace-nowrap px-3 py-2.5 text-right font-medium">To buy</th>
                  <th className="px-3 py-2.5 text-right font-medium">Reorder at</th>
                  <th className="px-3 py-2.5 text-right font-medium">Order qty</th>
                  <th className="px-3 py-2.5 text-right font-medium">Max</th>
                  <th className="px-3 py-2.5 font-medium">Shelf</th>
                  <th className="px-3 py-2.5 font-medium">When sold</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {rows.map((r) => (
                  <tr key={r.itemId} className={r.low ? 'bg-destructive/5' : undefined}>
                    {canRequest && <td className="px-3 py-2">{r.low && <Checkbox checked={selected.has(r.itemId)} onCheckedChange={(v) => toggle(r.itemId, v === true)} aria-label={`Request ${r.name}`} />}</td>}
                    <td className="px-3 py-2">
                      <div className="font-medium">{r.name} {r.low && <Badge tone="danger">Low</Badge>}</div>
                      <div className="text-xs text-muted-foreground">{r.code} · {r.baseUnitCode}{r.category ? ` · ${r.category}` : ''}</div>
                    </td>
                    <td className="px-3 py-2 text-right tabular">{qty(r.onHand)}</td>
                    <td className="px-3 py-2 text-right tabular">{Number(r.incoming) ? qty(r.incoming) : '—'}</td>
                    {po.known && <td className="px-3 py-2 text-right tabular">{po.of(r).onOrder > 0 ? (
                      <span className="inline-flex flex-col items-end">
                        <span>{qty(po.of(r).onOrder)}</span>
                        <span className="flex gap-1 whitespace-nowrap text-xs text-muted-foreground">{po.of(r).orders.slice(0, 2).map((o) => (
                          <Link key={o.id} to={`/purchase/orders/${o.id}`} className="hover:text-foreground hover:underline" title={`${qty(o.qty)} ${r.baseUnitCode}${o.status === 'draft' ? ', draft' : ''}`}>{o.number.replace(/^PO-\d{4}-0*/, 'PO-')}{o.status === 'draft' ? ' (draft)' : ''}</Link>
                        ))}{po.of(r).orders.length > 2 && <span>+{po.of(r).orders.length - 2}</span>}</span>
                      </span>
                    ) : '—'}</td>}
                    <td className="px-3 py-2 text-right font-medium tabular">{po.of(r).covered
                      ? <span className="inline-flex items-center gap-1 whitespace-nowrap text-xs font-semibold text-success"><CircleCheck className="size-3.5" /> On order</span>
                      : po.of(r).need > 0 ? `${qty(po.of(r).need)} ${r.baseUnitCode}` : '—'}</td>
                    <td className="px-3 py-2 text-right">{num(r, 'reorderLevel', 'Reorder level')}</td>
                    <td className="px-3 py-2 text-right">{num(r, 'reorderQty', 'Reorder quantity')}</td>
                    <td className="px-3 py-2 text-right">{num(r, 'maxQty', 'Maximum')}</td>
                    <td className="px-3 py-2">{canManage
                      ? <Input value={val(r, 'binLocation')} onChange={(e) => setEdit(r, 'binLocation', e.target.value)} maxLength={40} className="h-8 w-28" aria-label={`Shelf of ${r.name}`} />
                      : r.binLocation ?? '—'}</td>
                    <td className="px-3 py-2">{canManage
                      ? <Select value={val(r, 'saleMode') || '_'} onValueChange={(v) => setEdit(r, 'saleMode', v === '_' ? '' : v)} className="h-8 w-56" aria-label={`How ${r.name} is sold here`}
                          options={[{ value: '_', label: r.makeIfShort ? 'As the item: make when short' : 'As the item: from stock' }, ...(Object.keys(SALE_MODE_LABELS) as SaleMode[]).map((m) => ({ value: m, label: SALE_MODE_LABELS[m] }))]} />
                      : r.saleMode ? SALE_MODE_LABELS[r.saleMode] : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {drafting && warehouseId && <DraftOrdersDialog warehouseId={warehouseId} warehouseName={active.find((w) => w.id === warehouseId)?.name} wants={drafting} onClose={() => setDrafting(null)} />}
    </>
  );
}
