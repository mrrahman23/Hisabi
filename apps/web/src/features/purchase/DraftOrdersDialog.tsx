import { useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, FileText, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import { Button, Dialog, DialogContent, DialogFooter, Skeleton } from '@/components/ui';
import { money } from '@/features/accounting/shared';
import { qty } from '@/features/inventory/shared';
import { errorMessage } from '@/lib/api';
import { createOrder, type LastPrice, type Order, puKeys, useLastPrices } from './api';

/** Something to buy: an item and how much of it, in its base unit; onOrder is what was already ordered and taken off. */
export interface Want { itemId: string; code: string; name: string; baseUnitCode: string; baseQty: number; onOrder?: number }

const today = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };

/** Base quantity in the unit last ordered in: packs round up to whole packs. */
function inUnit(baseQty: number, lp: LastPrice) {
  const f = Number(lp.factor) || 1;
  const q = baseQty / f;
  return f > 1 ? Math.ceil(q) : Math.ceil(q * 1000) / 1000;
}

/**
 * Turns a list of items to buy into draft purchase orders: one per supplier, each item going to the supplier it was
 * last ordered from, in the same unit and at the same rate. Items never ordered are listed to add by hand.
 */
export function DraftOrdersDialog({ warehouseId, warehouseName, wants, onClose }: { warehouseId: string; warehouseName?: string; wants: Want[]; onClose: () => void }) {
  const qc = useQueryClient();
  const lp = useLastPrices(wants.map((w) => w.itemId));
  const [busy, setBusy] = useState(false);
  const [made, setMade] = useState<Order[] | null>(null);

  const last = new Map((lp.data ?? []).map((p) => [p.itemId, p]));
  const groups = new Map<string, { supplierId: string; supplierName: string; lines: { w: Want; p: LastPrice; q: number }[] }>();
  const unknown: Want[] = [];
  for (const w of wants) {
    const p = last.get(w.itemId);
    if (!p) { unknown.push(w); continue; }
    const g = groups.get(p.supplierId) ?? { supplierId: p.supplierId, supplierName: p.supplierName, lines: [] };
    g.lines.push({ w, p, q: inUnit(w.baseQty, p) });
    groups.set(p.supplierId, g);
  }
  const list = [...groups.values()].sort((a, b) => a.supplierName.localeCompare(b.supplierName));

  const create = async () => {
    setBusy(true);
    const out: Order[] = [];
    for (const g of list) {
      try {
        out.push(await createOrder({
          supplierId: g.supplierId, date: today(), expectedDate: null, warehouseId, reference: null, terms: null, notes: 'Drafted from the reorder list',
          lines: g.lines.map((l) => ({ itemId: l.w.itemId, unitId: l.p.unitId, qty: String(l.q), rate: l.p.rate, discountPct: '0', vatCode: null, notes: null })),
        }));
      } catch (e) {
        toast.error(`${g.supplierName}: ${errorMessage(e)}`);
      }
    }
    await qc.invalidateQueries({ queryKey: puKeys.all });
    setBusy(false);
    setMade(out);
    if (out.length) toast.success(`${out.length} draft ${out.length === 1 ? 'order' : 'orders'} saved`);
  };

  return (
    <Dialog open onOpenChange={(o) => !o && !busy && onClose()}>
      <DialogContent wide title={made ? 'Draft orders saved' : 'Draft purchase orders'}
        description={made ? 'Check each one, then send it for approval from the order.' : `${wants.length} ${wants.length === 1 ? 'item' : 'items'} to buy${warehouseName ? ` for ${warehouseName}` : ''}, grouped by the supplier each was last ordered from.`}>
        {made ? (
          <ul className="space-y-2">
            {made.map((o) => (
              <li key={o.id}>
                <Link to={`/purchase/orders/${o.id}`} onClick={onClose} className="flex items-center gap-3 rounded-2xl bg-muted/70 p-3 hover:bg-muted">
                  <CheckCircle2 className="size-5 shrink-0 text-success" />
                  <span className="min-w-0 flex-1"><span className="block truncate text-sm font-semibold">{o.number} · {o.supplierName}</span><span className="block text-xs text-muted-foreground">{o.lines.length} {o.lines.length === 1 ? 'line' : 'lines'} · draft</span></span>
                  <span className="shrink-0 text-sm font-semibold tabular">{money(o.total)}</span>
                </Link>
              </li>
            ))}
            {made.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No orders were saved.</p>}
          </ul>
        ) : lp.isPending ? <Skeleton className="h-48 w-full rounded-2xl" /> : (
          <div className="max-h-[60vh] space-y-3 overflow-y-auto pr-1">
            {list.map((g) => {
              const total = g.lines.reduce((s, l) => s + l.q * Number(l.p.rate), 0);
              return (
                <section key={g.supplierId} className="rounded-2xl border p-3 sm:p-4">
                  <div className="mb-2 flex items-baseline justify-between gap-3">
                    <h3 className="flex min-w-0 items-center gap-2 text-sm font-bold"><FileText className="size-4 shrink-0 text-muted-foreground" /><span className="truncate">{g.supplierName}</span></h3>
                    <span className="shrink-0 text-sm font-semibold tabular">{money(total.toFixed(2))} <span className="font-medium text-muted-foreground">before VAT</span></span>
                  </div>
                  <ul className="divide-y text-sm">
                    {g.lines.map((l) => (
                      <li key={l.w.itemId} className="flex items-center justify-between gap-3 py-2">
                        <span className="min-w-0"><span className="block truncate font-semibold">{l.w.name}</span><span className="block truncate text-xs text-muted-foreground">{l.w.code} · needs {qty(l.w.baseQty)} {l.w.baseUnitCode}{l.w.onOrder ? ` after ${qty(l.w.onOrder)} on order` : ''} · last {l.p.orderNumber}</span></span>
                        <span className="shrink-0 text-right tabular"><span className="block font-semibold">{qty(l.q)} {l.p.unitCode}</span><span className="text-xs text-muted-foreground">at {money(l.p.rate)}</span></span>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
            {unknown.length > 0 && (
              <section className="rounded-2xl bg-warning/[0.1] p-3 sm:p-4">
                <h3 className="mb-1 flex items-center gap-2 text-sm font-bold"><TriangleAlert className="size-4 text-warning" /> Never ordered before · {unknown.length}</h3>
                <p className="mb-2 text-xs text-muted-foreground">There is no past order to take a supplier and price from. Add these to an order by hand.</p>
                <ul className="text-sm">{unknown.map((w) => <li key={w.itemId} className="flex justify-between gap-3 py-1"><span className="truncate">{w.name}</span><span className="shrink-0 tabular text-muted-foreground">{qty(w.baseQty)} {w.baseUnitCode}</span></li>)}</ul>
              </section>
            )}
          </div>
        )}
        <DialogFooter>
          {made ? <Button onClick={onClose}>Done</Button> : <>
            <Button variant="outline" onClick={onClose} disabled={busy}>Cancel</Button>
            {unknown.length > 0 && <Button variant="outline" disabled={busy} asChild><Link to="/purchase/orders/new" onClick={onClose}>New order by hand</Link></Button>}
            <Button onClick={() => void create()} loading={busy} disabled={!list.length || lp.isPending}>
              Save {list.length || ''} draft {list.length === 1 ? 'order' : 'orders'}
            </Button>
          </>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
