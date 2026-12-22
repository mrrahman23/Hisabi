import Decimal from 'decimal.js';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { priceSale, type SyncOp } from '@erp/sales-contracts';
import { useSession } from '@/auth/session';
import { api, ApiError } from '@/lib/api';
import type { Bootstrap, CatalogItem } from '../api';
import { kv, outbox, receipts, type OutboxItem } from './db';
import type { ReceiptData } from './receipt';
import { enqueue, onSynced, startSync } from './sync';

export interface LocalShift { id: string; registerId: string; number: string | null; openedAt: string; openingFloat: string; businessDate: string }
export interface CartLine { key: string; itemId: string; unitId: string; qty: string; price: string; discount: string }
export interface Cart { lines: CartLine[]; discount: string; partyId: string | null; partyName: string | null; customerName: string; customerPhone: string; notes: string }
export interface HeldBill { id: string; at: string; label: string; cart: Cart }
export type SaleData = Extract<SyncOp, { type: 'sale' }>['data'];

export const emptyCart = (): Cart => ({ lines: [], discount: '0', partyId: null, partyName: null, customerName: '', customerPhone: '', notes: '' });
const D = (v: Decimal.Value | null | undefined) => new Decimal(v ?? 0);
/** The till's calendar day (not UTC). */
export const businessDay = (d = new Date()) => d.toLocaleDateString('en-CA');

/** Price for one of `unitId`, from the item's price per sales unit. */
export function unitPrice(it: CatalogItem, unitId: string): string | null {
  if (it.salePrice === null) return null;
  const per = it.units.find((u) => u.unitId === (it.salesUnitId ?? it.baseUnitId))?.factor ?? '1';
  const f = it.units.find((u) => u.unitId === unitId)?.factor ?? per;
  return D(it.salePrice).times(f).div(per).toDecimalPlaces(2).toFixed(2);
}
const baseQty = (it: CatalogItem | undefined, unitId: string, qty: Decimal.Value) => D(qty).times(it?.units.find((u) => u.unitId === unitId)?.factor ?? 1);

/**
 * The till: what it sells (kept on the device), the open shift, the bill being rung up, and the
 * work sent to the server. Everything here works without a connection.
 */
export function useTill(registerId: string) {
  const { me } = useSession();
  const [boot, setBoot] = useState<Bootstrap | null>(null);
  const [shift, setShiftState] = useState<LocalShift | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const [fresh, setFresh] = useState(false);
  const [cart, setCart] = useState<Cart>(emptyCart);
  const [held, setHeld] = useState<HeldBill[]>([]);

  useEffect(() => { startSync({ tenantId: me.tenantId, userId: me.user.id }); }, [me.tenantId, me.user.id]);

  const saveShift = useCallback(async (s: LocalShift | null) => {
    setShiftState(s);
    if (s) await kv.set(`shift|${registerId}`, s);
    else await kv.del(`shift|${registerId}`);
  }, [registerId]);

  /** Read the register from the server (prices, stock), else use what the device kept. */
  const load = useCallback(async () => {
    setLoading(true);
    const [kept, keptShift, keptHeld] = await Promise.all([
      kv.get<Bootstrap>(`boot|${registerId}`), kv.get<LocalShift>(`shift|${registerId}`), kv.get<HeldBill[]>(`held|${registerId}`),
    ]);
    if (kept) setBoot(kept);
    setShiftState(keptShift ?? null);
    setHeld(keptHeld ?? []);
    try {
      const b = await api<Bootstrap>(`/v1/sales/registers/${registerId}/bootstrap`, { keepSession: true });
      // sales not yet sent are not in the server's stock: take them off again
      const waiting = ((await outbox.all()) as OutboxItem<SyncOp>[]).filter((i) => i.status === 'pending' && i.op.type === 'sale' && i.op.data.registerId === registerId);
      const byId = new Map(b.catalog.items.map((i) => [i.id, i]));
      for (const w of waiting) {
        const s = (w.op as Extract<SyncOp, { type: 'sale' }>).data;
        for (const l of s.lines) {
          const it = byId.get(l.itemId);
          if (it?.onHand != null) it.onHand = D(it.onHand).plus(baseQty(it, l.unitId, l.qty).times(s.kind === 'return' ? 1 : -1)).toString();
        }
      }
      await kv.set(`boot|${registerId}`, b);
      setBoot(b);
      setFresh(true);
      setLoadError(null);
      if (b.openShift) {
        await saveShift({ id: b.openShift.id, registerId, number: b.openShift.number, openedAt: b.openShift.openedAt, openingFloat: b.openShift.openingFloat, businessDate: b.openShift.businessDate });
      } else if (keptShift) {
        // closed elsewhere, unless this till's opening is still on its way
        const opening = waiting.length || ((await outbox.all()) as OutboxItem<SyncOp>[]).some((i) => i.status === 'pending' && i.op.type === 'open_shift' && i.op.data.id === keptShift.id);
        if (!opening) await saveShift(null);
      }
    } catch (err) {
      setFresh(false);
      if (!kept) setLoadError(err);
      else if (err instanceof ApiError && err.status !== 0 && err.status !== 401) setLoadError(err);
    } finally {
      setLoading(false);
    }
  }, [registerId, saveShift]);

  useEffect(() => { void load(); }, [load]);
  // the server gives the shift its number when it gets it
  useEffect(() => onSynced((results) => {
    const r = results.find((x) => x.type === 'open_shift' && x.status === 'done' && x.id === shift?.id);
    if (r?.number && shift && shift.number !== r.number) void saveShift({ ...shift, number: r.number });
  }), [shift, saveShift]);

  const register = boot?.register ?? null;
  const items = useMemo(() => new Map((boot?.catalog.items ?? []).map((i) => [i.id, i])), [boot]);
  const rates = useMemo(() => new Map((boot?.taxCodes ?? []).map((t) => [t.code.toLowerCase(), t.rate])), [boot]);
  const rateOf = useCallback((it: CatalogItem | undefined) => (it?.vatCode ? rates.get(it.vatCode.toLowerCase()) ?? '0' : '0'), [rates]);

  const priced = useMemo(() => {
    if (!register) return null;
    const ls = cart.lines.map((l) => {
      const it = items.get(l.itemId);
      return { qty: D(l.qty || 0).gt(0) ? l.qty : '0', price: l.price || '0', discount: l.discount || '0', vatCode: it?.vatCode ?? null, vatRate: rateOf(it) };
    });
    return priceSale(ls, {
      pricesIncludeVat: register.pricesIncludeVat, discount: cart.discount || '0', serviceChargePct: register.serviceChargePct,
      serviceVatRate: ls.reduce((mx, l) => Decimal.max(mx, l.vatRate), D(0)).toString(), roundTo: register.roundTo,
    });
  }, [cart, items, register, rateOf]);

  /* ---------- the bill ---------- */

  const addItem = useCallback((it: CatalogItem, opts: { unitId?: string | null; qty?: string | null } = {}) => {
    const unitId = opts.unitId ?? it.salesUnitId ?? it.baseUnitId;
    const qty = opts.qty ?? '1';
    setCart((c) => {
      const same = c.lines.find((l) => l.itemId === it.id && l.unitId === unitId && D(l.discount || 0).isZero());
      if (same) return { ...c, lines: c.lines.map((l) => (l === same ? { ...l, qty: D(l.qty || 0).plus(qty).toString() } : l)) };
      return { ...c, lines: [...c.lines, { key: crypto.randomUUID(), itemId: it.id, unitId, qty, price: unitPrice(it, unitId) ?? '', discount: '0' }] };
    });
  }, []);
  const updateLine = useCallback((key: string, patch: Partial<CartLine>) => setCart((c) => ({ ...c, lines: c.lines.map((l) => (l.key === key ? { ...l, ...patch } : l)) })), []);
  const removeLine = useCallback((key: string) => setCart((c) => ({ ...c, lines: c.lines.filter((l) => l.key !== key) })), []);
  const clear = useCallback(() => setCart(emptyCart()), []);

  const hold = useCallback(async (label?: string) => {
    if (!cart.lines.length) return;
    const first = items.get(cart.lines[0]!.itemId)?.name ?? 'Bill';
    const next = [...held, { id: crypto.randomUUID(), at: new Date().toISOString(), label: label || cart.partyName || cart.customerName || `${first}${cart.lines.length > 1 ? ` +${cart.lines.length - 1}` : ''}`, cart }];
    setHeld(next);
    await kv.set(`held|${registerId}`, next);
    setCart(emptyCart());
  }, [cart, held, items, registerId]);
  const recall = useCallback(async (id: string) => {
    const h = held.find((x) => x.id === id);
    if (!h) return;
    const next = held.filter((x) => x.id !== id);
    // the bill on screen is held in its place
    if (cart.lines.length) next.push({ id: crypto.randomUUID(), at: new Date().toISOString(), label: cart.partyName || cart.customerName || 'Bill', cart });
    setHeld(next);
    await kv.set(`held|${registerId}`, next);
    setCart(h.cart);
  }, [cart, held, registerId]);

  /* ---------- shift ---------- */

  const openShift = useCallback(async (openingFloat: string) => {
    const s: LocalShift = { id: crypto.randomUUID(), registerId, number: null, openedAt: new Date().toISOString(), openingFloat, businessDate: businessDay() };
    await saveShift(s);
    await enqueue({ type: 'open_shift', data: { id: s.id, registerId, openingFloat, openedAt: s.openedAt, businessDate: s.businessDate } });
  }, [registerId, saveShift]);

  const cashMove = useCallback(async (m: { direction: 'in' | 'out'; amount: string; reason: string; note: string }) => {
    if (!shift) throw new Error('Open the shift first');
    await enqueue({ type: 'cash_move', data: { id: crypto.randomUUID(), shiftId: shift.id, direction: m.direction, amount: m.amount, reason: m.reason, note: m.note || null, at: new Date().toISOString() } });
  }, [shift]);

  const closeShift = useCallback(async (countedCash: string, notes: string) => {
    if (!shift) return null;
    const closed = shift;
    await enqueue({ type: 'close_shift', data: { shiftId: shift.id, countedCash, closedAt: new Date().toISOString(), businessDate: businessDay(), notes: notes || null } });
    await saveShift(null);
    return closed;
  }, [shift, saveShift]);

  /* ---------- selling ---------- */

  /** The next receipt number on this device: CODE-YYMMDD-0001. */
  const nextNumber = useCallback(async () => {
    const day = businessDay().replace(/-/g, '').slice(2);
    const key = `seq|${registerId}|${day}`;
    const n = ((await kv.get<number>(key)) ?? 0) + 1;
    await kv.set(key, n);
    return `${register!.code}-${day}-${String(n).padStart(4, '0')}`;
  }, [register, registerId]);

  /** Keep the sale: queued for the server, saved for reprint, stock taken off on the device. */
  const record = useCallback(async (data: SaleData, receipt: ReceiptData) => {
    await enqueue({ type: 'sale', data });
    await receipts.put({ id: data.id, registerId, soldAt: data.soldAt, number: data.number, receipt, data });
    if (boot) {
      const next = { ...boot, catalog: { ...boot.catalog, items: boot.catalog.items.map((it) => {
        const ls = data.lines.filter((l) => l.itemId === it.id);
        if (!ls.length || it.onHand === null) return it;
        const q = ls.reduce((t, l) => t.plus(baseQty(it, l.unitId, l.qty)), D(0));
        return { ...it, onHand: D(it.onHand).plus(data.kind === 'return' ? q : q.neg()).toString() };
      }) } };
      setBoot(next);
      await kv.set(`boot|${registerId}`, next);
    }
  }, [boot, registerId]);

  const checkout = useCallback(async (payments: { method: string; amount: string; reference: string | null }[]) => {
    if (!register || !shift || !priced) throw new Error('The till is not ready');
    const data: SaleData = {
      id: crypto.randomUUID(), registerId, shiftId: shift.id, number: await nextNumber(), kind: 'sale', returnOfId: null,
      soldAt: new Date().toISOString(), businessDate: businessDay(), partyId: cart.partyId, customerName: cart.customerName || cart.partyName || null,
      customerPhone: cart.customerPhone || null, discount: cart.discount || '0', notes: cart.notes || null, payments,
      lines: cart.lines.map((l) => ({ itemId: l.itemId, unitId: l.unitId, qty: l.qty, price: l.price || '0', discount: l.discount || '0', serials: [], note: null })),
    };
    const paid = payments.reduce((t, p) => t.plus(p.amount), D(0));
    const receipt: ReceiptData = {
      kind: 'sale', number: data.number, soldAt: data.soldAt, registerName: register.name, header: register.receiptHeader, footer: register.receiptFooter,
      cashier: me.user.displayName, customerName: data.customerName,
      lines: cart.lines.map((l, i) => {
        const it = items.get(l.itemId);
        return { name: it?.name ?? '', qty: l.qty, unit: it?.units.find((u) => u.unitId === l.unitId)?.code ?? '', price: l.price, discount: l.discount, total: priced.lines[i]!.total };
      }),
      gross: priced.gross, discount: priced.discount, serviceCharge: priced.serviceCharge, vat: priced.vat, pricesIncludeVat: register.pricesIncludeVat, rounding: priced.rounding, due: priced.due,
      payments: payments.map((p) => ({ label: register.paymentMethods.find((m) => m.code === p.method)?.label ?? p.method, amount: p.amount })),
      change: paid.minus(priced.due).toFixed(2), offline: !navigator.onLine,
    };
    await record(data, receipt);
    setCart(emptyCart());
    return receipt;
  }, [register, shift, priced, registerId, nextNumber, cart, me.user.displayName, items, record]);

  return {
    boot, register, items, rateOf, shift, loading, loadError, fresh, reload: load,
    cart, setCart, priced, addItem, updateLine, removeLine, clear, held, hold, recall,
    openShift, cashMove, closeShift, nextNumber, record, checkout,
  };
}
export type Till = ReturnType<typeof useTill>;
