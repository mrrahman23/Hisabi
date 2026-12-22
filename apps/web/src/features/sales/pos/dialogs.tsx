import Decimal from 'decimal.js';
import { Banknote, CreditCard, Minus, Plus, Printer, Search, Trash2, Undo2, Wallet } from 'lucide-react';
import { type FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { PAYMENT_KIND_LABELS } from '@erp/sales-contracts';
import { Badge, Button, Dialog, DialogContent, DialogFooter, Field, Input, Select, Textarea } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { formatMoney } from '@/lib/money';
import { cn } from '@/lib/utils';
import type { CatalogItem, SaleDetail, ShiftDetail } from '../api';
import { type LocalReceipt, receipts } from './db';
import { printHtml, printReceipt, type ReceiptData } from './receipt';
import { businessDay, type Till } from './useTill';

const D = (v: Decimal.Value | null | undefined) => new Decimal(v || 0);
const money = (v: Decimal.Value) => formatMoney(v);
const isMoney = (v: string) => /^\d{0,13}(\.\d{0,2})?$/.test(v);

/* ---------------------------------------------------------------- open shift */

export function OpenShiftDialog({ till }: { till: Till }) {
  const [float, setFloat] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try { await till.openShift(float || '0'); } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); }
  };
  return (
    <div className="mx-auto mt-16 w-full max-w-sm rounded-xl border bg-card p-6 shadow-sm">
      <h2 className="text-lg font-semibold">Open the shift</h2>
      <p className="mt-1 text-sm text-muted-foreground">Count the cash in the drawer before the first sale. It is checked when you close.</p>
      <form onSubmit={submit} className="mt-4 space-y-4">
        <Field label="Cash in the drawer (float)">
          <Input autoFocus inputMode="decimal" value={float} onChange={(e) => isMoney(e.target.value) && setFloat(e.target.value)} placeholder="0" className="text-lg" />
        </Field>
        <Button type="submit" size="lg" className="w-full" disabled={busy}>Open shift</Button>
      </form>
    </div>
  );
}

/* ---------------------------------------------------------------- variants */

/** A product's sizes and colours: a grid for two options, a list otherwise, with the stock here. */
export function VariantDialog({ product, variants, onPick, onClose }: { product: CatalogItem | null; variants: CatalogItem[]; onPick: (v: CatalogItem) => void; onClose: () => void }) {
  const opts = product?.variantOptions ?? [];
  // sizes in the order the product lists them (S, M, L), not alphabetically
  const order = (v: CatalogItem) => opts.reduce((n, o) => n * 100 + Math.max(0, o.values.indexOf(v.variantValues?.[o.name] ?? '')), 0);
  const find = (vals: Record<string, string>) => variants.find((v) => opts.every((o) => !vals[o.name] || v.variantValues?.[o.name] === vals[o.name]));
  const cell = (v: CatalogItem | undefined, label: string) => {
    if (!v) return <span className="block rounded-md border border-dashed p-2 text-center text-xs text-muted-foreground">—</span>;
    const q = v.onHand === null ? null : D(v.onHand);
    return (
      <button type="button" onClick={() => onPick(v)}
        className={cn('w-full rounded-md border p-2 text-left text-sm hover:border-primary hover:bg-accent', q !== null && q.lte(0) && 'opacity-60')}>
        <span className="block font-medium">{label}</span>
        <span className="block text-xs text-muted-foreground">{q === null ? 'Made to order' : q.lte(0) ? 'None here' : `${q.toString()} here`}</span>
      </button>
    );
  };
  return (
    <Dialog open={!!product} onOpenChange={(o) => !o && onClose()}>
      {product && (
        <DialogContent title={product.name} description="Choose the size or colour" wide>
          {opts.length === 2 ? (
            <div className="overflow-x-auto">
              <table className="w-full border-separate border-spacing-1">
                <thead><tr><th />{opts[1]!.values.map((c) => <th key={c} className="text-xs font-medium text-muted-foreground">{c}</th>)}</tr></thead>
                <tbody>
                  {opts[0]!.values.map((r) => (
                    <tr key={r}>
                      <th className="pr-2 text-left text-sm font-medium">{r}</th>
                      {opts[1]!.values.map((c) => <td key={c}>{cell(find({ [opts[0]!.name]: r, [opts[1]!.name]: c }), `${r} / ${c}`)}</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {[...variants].sort((a, b) => order(a) - order(b)).map((v) => <div key={v.id}>{cell(v, v.variantLabel ?? v.name)}</div>)}
            </div>
          )}
        </DialogContent>
      )}
    </Dialog>
  );
}

/* ---------------------------------------------------------------- payment */

interface Pay { method: string; amount: string; reference: string }

export function PayDialog({ till, open, onClose, onDone }: { till: Till; open: boolean; onClose: () => void; onDone: (r: ReceiptData) => void }) {
  const register = till.register!;
  const due = D(till.priced?.due);
  const [pays, setPays] = useState<Pay[]>([]);
  const [amount, setAmount] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setPays([]); setAmount(due.toFixed(2)); } }, [open]);

  const paid = pays.reduce((t, p) => t.plus(p.amount || 0), D(0));
  const left = Decimal.max(due.minus(paid), 0);
  const cash = pays.filter((p) => register.paymentMethods.find((m) => m.code === p.method)?.kind === 'cash').reduce((t, p) => t.plus(p.amount || 0), D(0));
  const change = Decimal.max(paid.minus(due), 0);
  const problem = paid.lt(due) ? null : change.gt(cash) ? 'Change can only be given from cash' : null;
  const methods = register.paymentMethods.filter((m) => m.kind !== 'account' || !!till.cart.partyId);
  const cashCode = register.paymentMethods.find((m) => m.kind === 'cash')?.code ?? null;
  const ready = !busy && paid.gte(due) && !problem;
  const completeRef = useRef<HTMLButtonElement>(null);
  // paid in full: Enter (or a tap) completes the sale
  useEffect(() => { if (open && ready) completeRef.current?.focus(); }, [open, ready]);

  const add = (method: string, value?: string) => {
    const a = D(value ?? (amount || 0));
    if (a.lte(0)) return;
    setPays((p) => {
      const same = p.find((x) => x.method === method);
      return same ? p.map((x) => (x === same ? { ...x, amount: D(x.amount).plus(a).toFixed(2) } : x)) : [...p, { method, amount: a.toFixed(2), reference: '' }];
    });
    setAmount(Decimal.max(left.minus(a), 0).toFixed(2));
  };
  // quick cash: exact, and the next notes up
  const quick = useMemo(() => {
    const l = left.gt(0) ? left : due;
    const out = new Set<string>([l.toFixed(2)]);
    for (const n of [100, 500, 1000]) out.add(l.div(n).ceil().times(n).toFixed(2));
    return [...out].slice(0, 4);
  }, [left, due]);

  const finish = async () => {
    setBusy(true);
    try {
      const r = await till.checkout(pays.map((p) => ({ method: p.method, amount: p.amount, reference: p.reference || null })));
      onDone(r);
    } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); }
  };
  const icon = (kind: string) => (kind === 'cash' ? <Banknote /> : kind === 'card' ? <CreditCard /> : <Wallet />);

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Take ${money(due)}`} description={till.cart.partyName ? `Customer: ${till.cart.partyName}` : undefined}>
        <div className="space-y-4">
          <div className="grid grid-cols-3 gap-2 text-center">
            <div className="rounded-md bg-muted p-2"><div className="text-xs text-muted-foreground">Due</div><div className="font-semibold tabular-nums">{money(due)}</div></div>
            <div className="rounded-md bg-muted p-2"><div className="text-xs text-muted-foreground">Paid</div><div className="font-semibold tabular-nums">{money(paid)}</div></div>
            <div className={cn('rounded-md p-2', change.gt(0) ? 'bg-success/15' : 'bg-muted')}>
              <div className="text-xs text-muted-foreground">{change.gt(0) ? 'Change' : 'Left'}</div>
              <div className="text-lg font-bold tabular-nums">{money(change.gt(0) ? change : left)}</div>
            </div>
          </div>
          {left.gt(0) && (
            <>
              <Input autoFocus inputMode="decimal" className="h-12 text-right text-xl tabular-nums" value={amount} onChange={(e) => isMoney(e.target.value) && setAmount(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); add(register.paymentMethods.find((m) => m.kind === 'cash')!.code); } }} aria-label="Amount" />
              {cashCode && (
                <div>
                  <div className="mb-1.5 text-xs text-muted-foreground">Cash received (one tap)</div>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                    {quick.map((q, i) => (
                      <Button key={q} type="button" variant="outline" className="h-12 flex-col gap-0 text-base font-semibold tabular-nums" onClick={() => add(cashCode, q)}>
                        {money(q)}{i === 0 && <span className="text-[10px] font-normal text-muted-foreground">exact</span>}
                      </Button>
                    ))}
                  </div>
                </div>
              )}
              <div className="text-xs text-muted-foreground">Or type the amount above and choose how it was paid</div>
              <div className="grid grid-cols-2 gap-2">
                {methods.map((m) => (
                  <Button key={m.code} type="button" variant={m.kind === 'cash' ? 'default' : 'secondary'} size="lg" onClick={() => add(m.code)}>
                    {icon(m.kind)} {m.label}
                  </Button>
                ))}
              </div>
              {register.paymentMethods.some((m) => m.kind === 'account') && !till.cart.partyId && (
                <p className="text-xs text-muted-foreground">Choose the customer on the bill to sell on account.</p>
              )}
            </>
          )}
          {pays.length > 0 && (
            <ul className="divide-y rounded-md border">
              {pays.map((p, i) => {
                const m = register.paymentMethods.find((x) => x.code === p.method)!;
                return (
                  <li key={p.method} className="flex items-center gap-2 p-2 text-sm">
                    <span className="w-28 font-medium">{m.label}</span>
                    {m.kind !== 'cash' && m.kind !== 'account' ? (
                      <Input className="h-8 flex-1" placeholder="Reference (last 4, txn id)" value={p.reference} onChange={(e) => setPays((ps) => ps.map((x, j) => (j === i ? { ...x, reference: e.target.value } : x)))} />
                    ) : <span className="flex-1 text-xs text-muted-foreground">{m.kind === 'account' ? PAYMENT_KIND_LABELS.account : ''}</span>}
                    <span className="tabular-nums">{money(p.amount)}</span>
                    <Button type="button" variant="ghost" size="icon-sm" aria-label="Remove" onClick={() => { setPays((ps) => ps.filter((_, j) => j !== i)); setAmount(left.plus(p.amount).toFixed(2)); }}><Trash2 /></Button>
                  </li>
                );
              })}
            </ul>
          )}
          {problem && <p className="text-sm text-destructive">{problem}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Back to bill</Button>
          <Button ref={completeRef} size="lg" className="h-12 text-base" disabled={!ready} onClick={() => void finish()}>
            <Printer /> Complete sale{change.gt(0) ? ` · change ${money(change)}` : ''}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ---------------------------------------------------------------- cash in / out */

export function CashDialog({ till, open, onClose }: { till: Till; open: boolean; onClose: () => void }) {
  const reasons = till.register?.cashReasons ?? [];
  const [direction, setDirection] = useState<'in' | 'out'>('out');
  const [reason, setReason] = useState('');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  useEffect(() => { if (open) { setReason(reasons[0]?.label ?? ''); setAmount(''); setNote(''); } }, [open]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    try {
      await till.cashMove({ direction, amount, reason, note });
      toast.success(`Cash ${direction === 'in' ? 'put in' : 'taken out'}: ${money(amount)}`);
      onClose();
    } catch (err) { toast.error(errorMessage(err)); }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Cash in or out" description="Money put into or taken out of the drawer, other than sales">
        {!reasons.length ? (
          <p className="text-sm text-muted-foreground">This register has no reasons for cash in or out. A manager adds them in Sales › Registers.</p>
        ) : (
          <form onSubmit={submit} className="space-y-4">
            <div className="grid grid-cols-2 gap-2">
              <Button type="button" variant={direction === 'out' ? 'default' : 'outline'} onClick={() => setDirection('out')}><Minus /> Take out</Button>
              <Button type="button" variant={direction === 'in' ? 'default' : 'outline'} onClick={() => setDirection('in')}><Plus /> Put in</Button>
            </div>
            <Field label="Reason"><Select value={reason} onValueChange={setReason} options={reasons.map((r) => ({ value: r.label, label: r.label }))} /></Field>
            <Field label="Amount"><Input inputMode="decimal" value={amount} onChange={(e) => isMoney(e.target.value) && setAmount(e.target.value)} required /></Field>
            <Field label="Note"><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={200} /></Field>
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
              <Button type="submit" disabled={!D(amount).gt(0) || !reason}>Save</Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/* ---------------------------------------------------------------- close shift */

export function shiftReportHtml(s: ShiftDetail): string {
  const r = s.report;
  const row = (l: string, v: string) => `<tr><td>${l}</td><td class="r">${formatMoney(v)}</td></tr>`;
  return `<!doctype html><html><head><meta charset="utf-8"><title>${s.number}</title><style>
    @page { size: 80mm auto; margin: 0 } body { width: 72mm; margin: 4mm; font: 12px/1.35 ui-monospace, Menlo, monospace }
    h1 { font-size: 14px; text-align: center; margin: 0 } h2 { font-size: 12px; margin: 6px 0 2px } table { width: 100%; border-collapse: collapse }
    .r { text-align: right } hr { border: 0; border-top: 1px dashed #000 }
  </style></head><body>
    <h1>${s.status === 'closed' ? 'Z' : 'X'}-REPORT</h1><div style="text-align:center">${r.registerName} · ${s.number}</div>
    <div style="text-align:center">${new Date(r.openedAt).toLocaleString('en-GB')}${r.closedAt ? ` – ${new Date(r.closedAt).toLocaleString('en-GB')}` : ''}</div><hr>
    <table>${row(`Sales (${r.sales.count})`, r.sales.total)}${row(`Returns (${r.returns.count})`, `-${r.returns.total}`)}${row('Discounts', r.discount)}
      ${Number(r.serviceCharge) ? row('Service charge', r.serviceCharge) : ''}${row('VAT', r.vat)}${Number(r.rounding) ? row('Rounding', r.rounding) : ''}${row('<b>Net takings</b>', r.due)}</table>
    <h2>Payments</h2><table>${r.byMethod.map((m) => row(`${m.label} (${m.count})`, m.amount)).join('')}</table>
    ${r.byVat.length ? `<h2>VAT</h2><table>${r.byVat.map((v) => row(`${v.vatCode ?? 'None'} ${v.rate}% on ${formatMoney(v.net)}`, v.vat)).join('')}</table>` : ''}
    <h2>Cash drawer</h2><table>${row('Float', r.cash.float)}${row('Cash takings', r.cash.takings)}${row('Put in', r.cash.in)}${row('Taken out', `-${r.cash.out}`)}${row('<b>Expected</b>', r.cash.expected)}
      ${r.cash.counted !== null ? row('Counted', r.cash.counted) + row(Number(r.cash.variance) < 0 ? 'Short' : 'Over', r.cash.variance ?? '0') : ''}</table><hr>
  </body></html>`;
}

export function CloseShiftDialog({ till, open, onClose, onClosed }: { till: Till; open: boolean; onClose: () => void; onClosed: (shiftId: string) => void }) {
  const [counted, setCounted] = useState('');
  const [notes, setNotes] = useState('');
  const [x, setX] = useState<ShiftDetail | null>(null);
  const [xError, setXError] = useState<string | null>(null);
  useEffect(() => {
    if (!open || !till.shift) return;
    setCounted(''); setNotes(''); setX(null); setXError(null);
    api<ShiftDetail>(`/v1/sales/shifts/${till.shift.id}`, { keepSession: true }).then(setX, (e: unknown) => setXError(errorMessage(e)));
  }, [open, till.shift]);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const s = await till.closeShift(counted || '0', notes);
    if (s) onClosed(s.id);
  };
  const expected = x?.report.cash.expected;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Close the shift" description="Count the cash in the drawer. Sales still waiting to be sent are counted when they arrive.">
        <form onSubmit={submit} className="space-y-4">
          {x ? (
            <div className="grid grid-cols-2 gap-2 text-sm">
              <div className="rounded-md bg-muted p-2">Sales <b className="float-right tabular-nums">{money(x.report.sales.total)}</b></div>
              <div className="rounded-md bg-muted p-2">Returns <b className="float-right tabular-nums">{money(x.report.returns.total)}</b></div>
              {x.report.byMethod.map((m) => <div key={m.method} className="rounded-md bg-muted p-2">{m.label} <b className="float-right tabular-nums">{money(m.amount)}</b></div>)}
              <div className="col-span-2 rounded-md border p-2">Cash expected in the drawer <b className="float-right tabular-nums">{money(expected!)}</b></div>
            </div>
          ) : xError ? <p className="text-sm text-muted-foreground">The shift report needs a connection ({xError}). You can still close; it is worked out when the till syncs.</p> : null}
          <Field label="Cash counted in the drawer" required>
            <Input autoFocus inputMode="decimal" value={counted} onChange={(e) => isMoney(e.target.value) && setCounted(e.target.value)} className="text-lg" />
          </Field>
          {expected && counted !== '' && !D(counted).eq(expected) && (
            <p className={cn('text-sm', D(counted).lt(expected) ? 'text-destructive' : 'text-success')}>
              {D(counted).lt(expected) ? 'Short' : 'Over'} by {money(D(counted).minus(expected).abs())}
            </p>
          )}
          <Field label="Notes"><Textarea value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={500} rows={2} /></Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            {x && <Button type="button" variant="outline" onClick={() => printHtml(shiftReportHtml(x))}><Printer /> X-report</Button>}
            <Button type="submit" variant="destructive" disabled={counted === ''}>Close shift</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/* ---------------------------------------------------------------- returns */

/** Goods back against a receipt (needs a connection: the receipt is read from the server). */
export function ReturnDialog({ till, open, onClose, onDone }: { till: Till; open: boolean; onClose: () => void; onDone: (r: ReceiptData) => void }) {
  const register = till.register!;
  const [number, setNumber] = useState('');
  const [sale, setSale] = useState<SaleDetail | null>(null);
  const [qty, setQty] = useState<Record<string, string>>({});
  const [method, setMethod] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setNumber(''); setSale(null); setQty({}); setMethod(register.paymentMethods.find((m) => m.kind === 'cash')!.code); } }, [open, register]);

  const find = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      const s = await api<SaleDetail>('/v1/sales/sales/by-number', { query: { number: number.trim() }, keepSession: true });
      setSale(s);
      setQty({});
    } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); }
  };
  // what the customer paid for each piece (its share of discounts and VAT), as the server works it out
  const lines = (sale?.lines ?? []).map((l) => {
    const can = D(l.qty).minus(l.returnedQty);
    const q = D(qty[l.id] || 0);
    return { l, can, q, refund: q.gt(0) ? D(l.total).times(q).div(l.qty).toDecimalPlaces(2, Decimal.ROUND_HALF_UP) : D(0) };
  });
  const total = lines.reduce((t, x) => t.plus(x.refund), D(0));
  const step = D(register.roundTo);
  const due = step.gt(0) ? total.div(step).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).times(step) : total;
  const bad = lines.some((x) => x.q.gt(x.can));
  const refundMethods = register.paymentMethods.filter((m) => m.kind !== 'account' || !!sale?.partyId);

  const submit = async () => {
    if (!sale || !till.shift) return;
    setBusy(true);
    try {
      const chosen = lines.filter((x) => x.q.gt(0));
      const soldAt = new Date().toISOString();
      const data = {
        id: crypto.randomUUID(), registerId: register.id, shiftId: till.shift.id, number: `${await till.nextNumber()}R`, kind: 'return' as const, returnOfId: sale.id,
        soldAt, businessDate: businessDay(), partyId: sale.partyId, customerName: sale.customerName, customerPhone: sale.customerPhone, discount: '0', notes: null,
        lines: chosen.map((x) => ({ itemId: x.l.itemId, unitId: x.l.unitId, qty: x.q.toString(), price: x.l.price, discount: '0', serials: [], note: null })),
        payments: due.gt(0) ? [{ method, amount: due.toFixed(2), reference: null }] : [],
      };
      const receipt: ReceiptData = {
        kind: 'return', number: data.number, soldAt, registerName: register.name, header: register.receiptHeader, footer: register.receiptFooter, customerName: sale.customerName,
        returnOfNumber: sale.number, lines: chosen.map((x) => ({ name: x.l.itemName, qty: x.q.toString(), unit: x.l.unitCode, price: x.l.price, total: x.refund.toFixed(2) })),
        gross: total.toFixed(2), discount: '0', serviceCharge: '0', vat: '0', pricesIncludeVat: register.pricesIncludeVat, rounding: due.minus(total).toFixed(2), due: due.toFixed(2),
        payments: data.payments.map((p) => ({ label: register.paymentMethods.find((m) => m.code === p.method)!.label, amount: p.amount })), change: '0', offline: !navigator.onLine,
      };
      await till.record(data, receipt);
      onDone(receipt);
    } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Return goods" description="Find the receipt, choose what comes back, refund." wide>
        <form onSubmit={find} className="flex gap-2">
          <Input autoFocus placeholder="Receipt number (scan or type)" value={number} onChange={(e) => setNumber(e.target.value)} />
          <Button type="submit" variant="secondary" disabled={!number.trim() || busy}><Search /> Find</Button>
        </form>
        {sale && (
          <div className="mt-4 space-y-3">
            <div className="text-sm text-muted-foreground">{sale.number} · {new Date(sale.soldAt).toLocaleString('en-GB')} · {money(sale.due)}{sale.customerName ? ` · ${sale.customerName}` : ''}</div>
            <ul className="divide-y rounded-md border">
              {lines.map(({ l, can, q, refund }) => (
                <li key={l.id} className="flex items-center gap-3 p-2 text-sm">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{l.itemName}</div>
                    <div className="text-xs text-muted-foreground">{D(l.qty).toString()} {l.unitCode} for {money(l.total)}{D(l.returnedQty).gt(0) ? ` · ${l.returnedQty} back already` : ''}</div>
                  </div>
                  <Input className={cn('h-9 w-20 text-right', q.gt(can) && 'border-destructive')} inputMode="decimal" placeholder="0" disabled={can.lte(0)}
                    value={qty[l.id] ?? ''} onChange={(e) => /^\d*\.?\d*$/.test(e.target.value) && setQty((x) => ({ ...x, [l.id]: e.target.value }))} aria-label={`Quantity of ${l.itemName} back`} />
                  <span className="w-24 text-right tabular-nums">{refund.gt(0) ? money(refund) : ''}</span>
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap items-center gap-3">
              <span className="text-sm">Refund by</span>
              <Select className="w-48" value={method} onValueChange={setMethod} options={refundMethods.map((m) => ({ value: m.code, label: m.label }))} />
              <span className="ml-auto text-lg font-semibold tabular-nums">{money(due)}</span>
            </div>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!sale || busy || bad || total.lte(0)} onClick={() => void submit()}><Undo2 /> Refund {money(due)}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ---------------------------------------------------------------- held bills, receipts */

export function HeldDialog({ till, open, onClose }: { till: Till; open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Held bills" description="Bills put aside; pick one to carry on">
        {!till.held.length ? <p className="text-sm text-muted-foreground">No bills on hold.</p> : (
          <ul className="divide-y rounded-md border">
            {till.held.map((h) => (
              <li key={h.id}>
                <button type="button" className="flex w-full items-center gap-3 p-3 text-left hover:bg-muted" onClick={() => { void till.recall(h.id); onClose(); }}>
                  <span className="flex-1 font-medium">{h.label}</span>
                  <Badge>{h.cart.lines.length} items</Badge>
                  <span className="text-xs text-muted-foreground">{new Date(h.at).toLocaleTimeString('en-GB', { timeStyle: 'short' })}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function ReceiptsDialog({ registerId, open, onClose }: { registerId: string; open: boolean; onClose: () => void }) {
  const [rows, setRows] = useState<LocalReceipt[]>([]);
  useEffect(() => { if (open) void receipts.recent(registerId, 30).then(setRows); }, [open, registerId]);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Receipts on this till" description="The latest sales made here; print a copy">
        {!rows.length ? <p className="text-sm text-muted-foreground">No receipts yet.</p> : (
          <ul className="max-h-[60vh] divide-y overflow-y-auto rounded-md border">
            {rows.map((r) => {
              const rc = r.receipt as ReceiptData;
              return (
                <li key={r.id} className="flex items-center gap-3 p-2 text-sm">
                  <div className="min-w-0 flex-1">
                    <div className="font-medium">{r.number} {rc.kind === 'return' && <Badge tone="warning">Refund</Badge>}</div>
                    <div className="text-xs text-muted-foreground">{new Date(r.soldAt).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short' })}{rc.customerName ? ` · ${rc.customerName}` : ''}</div>
                  </div>
                  <span className="tabular-nums">{money(rc.due)}</span>
                  <Button variant="ghost" size="icon-sm" aria-label={`Print ${r.number}`} onClick={() => printReceipt({ ...rc, offline: false })}><Printer /></Button>
                </li>
              );
            })}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
