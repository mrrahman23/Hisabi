import { Decimal } from 'decimal.js';
import { Ban, CheckCheck, FilePlus2, PackageCheck, Pencil, Plus, Printer, Send, ShoppingCart, Trash2, Undo2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { lineNet, lineTax, ORDER_STATUS_LABELS, ORDER_STATUSES } from '@erp/purchase-contracts';
import { useCan } from '@/auth/session';
import {
  Badge, Button, Card, CardHeader, ConfirmDialog, DataTable, DataToolbar, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Field, Input, ListSkeleton, PageHeader, Select, Textarea,
} from '@/components/ui';
import { useTaxCodes } from '@/features/accounting/api';
import { DateInput, fmtDate, money } from '@/features/accounting/shared';
import { type Item, useItems, useWarehouses, type Warehouse } from '@/features/inventory/api';
import { ItemPicker, qty, storeOptions, useDefaultStoreId, WithInventory } from '@/features/inventory/shared';
import { useParty } from '@/features/parties/api';
import { PartyPicker } from '@/features/parties/PartyPicker';
import {
  type Order, type Receipt, useCancelOrder, useCancelReceipt, useCloseOrder, useCreateOrder, useDeleteOrder, useOrder, useOrders, useReceipts, useReceive, useReturnUnbilled, useSubmitOrder, useUpdateOrder,
} from './api';
import { OrderStatusBadge, printOrder } from './shared';

const PAGE = 50;
const today = () => new Date().toISOString().slice(0, 10);
const num = (v: string) => { try { return v.trim() ? new Decimal(v) : null; } catch { return null; } };
const plain = (v: string) => qty(v, 6).replace(/,/g, '');

/* ------------------------------------------------------------------ list */

export function OrdersPage() {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const canCreate = useCan('purchase.order:create');
  const [search, setSearch] = useState(params.get('q') ?? '');
  const status = params.get('status') ?? undefined;
  const [page, setPage] = useState(0);
  const q = useOrders({ status, search: search || undefined, limit: PAGE, offset: page * PAGE });
  return (
    <>
      <PageHeader title="Purchase orders" description="What you ordered from suppliers, what has arrived and what is still to come."
        actions={canCreate && <Button onClick={() => navigate('/purchase/orders/new')}><Plus /> New order</Button>} />
      <Card>
        <DataToolbar search={search} onSearch={(v) => { setSearch(v); setPage(0); }} placeholder="Number, supplier, item, reference…">
          <Select value={status ?? '_'} onValueChange={(v) => { const p = new URLSearchParams(params); if (v === '_') p.delete('status'); else p.set('status', v); setParams(p, { replace: true }); setPage(0); }} className="w-full sm:w-48"
            options={[{ value: '_', label: 'Any status' }, { value: 'to_receive', label: 'Still to receive' }, ...ORDER_STATUSES.map((s) => ({ value: s, label: ORDER_STATUS_LABELS[s] }))]} />
        </DataToolbar>
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
          <>
            <DataTable
              rows={q.data.rows}
              rowKey={(r) => r.id}
              onRowClick={(r) => navigate(`/purchase/orders/${r.id}`)}
              empty={<EmptyState icon={<ShoppingCart />} title="No purchase orders" description={search || status ? 'Nothing matches these filters.' : 'Orders to suppliers appear here.'} />}
              columns={[
                { key: 'no', header: 'Order', cell: (r) => <div><div className="font-medium">{r.number}</div><div className="text-xs text-muted-foreground">{fmtDate(r.date)}</div></div> },
                { key: 'sup', header: 'Supplier', cell: (r) => <div className="min-w-0"><div className="truncate">{r.supplierName}</div><div className="truncate text-xs text-muted-foreground">{r.warehouseName}</div></div> },
                { key: 'rec', header: 'Received', hideOnMobile: true, cell: (r) => (r.status === 'draft' || r.status === 'pending_approval' || r.status === 'cancelled' ? '—' : <span className="tabular">{r.receivedPct}%</span>) },
                { key: 'total', header: 'Total', numeric: true, cell: (r) => <span className="tabular">{money(r.total)}</span> },
                { key: 'st', header: 'Status', cell: (r) => <OrderStatusBadge status={r.status} /> },
              ]}
            />
            <Pager total={q.data.total} page={page} setPage={setPage} />
          </>
        )}
      </Card>
    </>
  );
}

export function Pager({ total, page, setPage, size = PAGE }: { total: number; page: number; setPage: (f: (p: number) => number) => void; size?: number }) {
  if (total <= size) return null;
  return (
    <div className="flex items-center justify-between border-t px-4 py-3 text-sm text-muted-foreground sm:px-5">
      <span>{page * size + 1}–{Math.min((page + 1) * size, total)} of {total}</span>
      <div className="flex gap-2">
        <Button variant="outline" size="sm" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>Previous</Button>
        <Button variant="outline" size="sm" disabled={(page + 1) * size >= total} onClick={() => setPage((p) => p + 1)}>Next</Button>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ editor */

interface Line { key: number; itemId: string; unitId: string; qty: string; rate: string; discountPct: string; vatCode: string }
let seq = 1;
const blank = (): Line => ({ key: seq++, itemId: '', unitId: '', qty: '', rate: '', discountPct: '', vatCode: '' });

export function OrderEditorPage() {
  return <WithInventory><OrderEditorLoader /></WithInventory>;
}

function OrderEditorLoader() {
  const { id } = useParams();
  const order = useOrder(id);
  const items = useItems();
  const stores = useWarehouses();
  if ((id && order.isPending) || items.isPending || stores.isPending) return <Card><ListSkeleton /></Card>;
  if (order.isError || items.isError || stores.isError) return <Card><ErrorState error={order.error ?? items.error ?? stores.error} /></Card>;
  if (order.data && order.data.status !== 'draft') return <Card><EmptyState title="Only drafts can be edited" description="Cancel the order and write a new one, or close it." /></Card>;
  return <OrderEditor key={id ?? 'new'} draft={order.data} items={items.data} stores={stores.data.filter((s) => s.isActive)} />;
}

function OrderEditor({ draft, items, stores }: { draft: Order | undefined; items: Item[]; stores: Warehouse[] }) {
  const navigate = useNavigate();
  const create = useCreateOrder();
  const update = useUpdateOrder();
  const submitOrder = useSubmitOrder();
  const taxes = useTaxCodes();
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const rates = useMemo(() => new Map((taxes.data ?? []).map((t) => [t.code, t.rate])), [taxes.data]);
  const defStore = useDefaultStoreId(stores);
  const [supplierId, setSupplierId] = useState<string | null>(draft?.supplierId ?? null);
  const supplier = useParty(supplierId ?? undefined);
  const [date, setDate] = useState(draft?.date ?? today());
  const [expectedDate, setExpectedDate] = useState(draft?.expectedDate ?? '');
  const [warehouseId, setWarehouseId] = useState(draft?.warehouseId ?? defStore);
  const [reference, setReference] = useState(draft?.reference ?? '');
  const [terms, setTerms] = useState(draft?.terms ?? '');
  const [notes, setNotes] = useState(draft?.notes ?? '');
  const [lines, setLines] = useState<Line[]>(() => draft?.lines.map((l) => ({
    key: seq++, itemId: l.itemId, unitId: l.unitId, qty: plain(l.qty), rate: l.rate, discountPct: Number(l.discountPct) ? l.discountPct : '', vatCode: l.vatCode ?? '',
  })) ?? [blank()]);
  const setLine = (key: number, p: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...p } : l)));
  const filled = lines.filter((l) => l.itemId);
  const priced = filled.map((l) => {
    const net = num(l.qty) && num(l.rate) ? lineNet(l.qty, l.rate, l.discountPct || 0) : new Decimal(0);
    const vatCode = l.vatCode || byId.get(l.itemId)?.effectiveVatCode || supplier.data?.vatCode || '';
    return { net, vat: lineTax(net, rates.get(vatCode) ?? 0).vat };
  });
  const totalNet = priced.reduce((s, p) => s.plus(p.net), new Decimal(0));
  const totalVat = priced.reduce((s, p) => s.plus(p.vat), new Decimal(0));
  const valid = !!supplierId && !!warehouseId && filled.length > 0 && filled.every((l) => num(l.qty)?.gt(0) && num(l.rate) && l.unitId);
  const busy = create.isPending || update.isPending || submitOrder.isPending;
  const save = (submit: boolean) => {
    if (!valid) return;
    const body = {
      supplierId: supplierId!, date, expectedDate: expectedDate || null, warehouseId, reference: reference || null, terms: terms || null, notes: notes || null,
      lines: filled.map((l) => ({ itemId: l.itemId, unitId: l.unitId, qty: l.qty, rate: l.rate, discountPct: l.discountPct || '0', vatCode: l.vatCode || null, notes: null })),
    };
    const done = (o: Order) => {
      if (submit) submitOrder.mutate(o.id, { onSettled: () => navigate(`/purchase/orders/${o.id}`, { replace: true }) });
      else navigate(`/purchase/orders/${o.id}`, { replace: true });
    };
    if (draft) update.mutate({ id: draft.id, ...body }, { onSuccess: done });
    else create.mutate(body, { onSuccess: done });
  };
  const vatOptions = [{ value: '_', label: 'Item\'s VAT' }, ...(taxes.data ?? []).filter((t) => t.isActive).map((t) => ({ value: t.code, label: t.code, hint: `${t.rate}%` }))];
  return (
    <>
      <PageHeader title={draft ? `Edit ${draft.number}` : 'New purchase order'} description="Prices are before VAT. Sending it opens the order, or asks for approval when a workflow applies." />
      <Card className="p-4 sm:p-5">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Supplier" required><PartyPicker kind="supplier" value={supplierId} onChange={(id) => setSupplierId(id)} placeholder="Choose supplier…" /></Field>
          <Field label="Deliver to" required><Select value={warehouseId} onValueChange={setWarehouseId} options={storeOptions(stores)} /></Field>
          <Field label="Order date" required><DateInput value={date} onChange={setDate} className="sm:w-full" /></Field>
          <Field label="Expected by"><DateInput value={expectedDate} onChange={setExpectedDate} className="sm:w-full" /></Field>
          <Field label="Reference"><Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} placeholder="Quotation, requisition no." /></Field>
        </div>
      </Card>
      <Card className="mt-4">
        <div className="flex items-center justify-between border-b px-4 py-3 sm:px-5"><div className="font-medium">Items</div><div className="text-xs text-muted-foreground">{filled.length} line{filled.length === 1 ? '' : 's'}</div></div>
        <ul className="divide-y">
          {lines.map((l, i) => {
            const it = byId.get(l.itemId);
            return (
              <li key={l.key} className="px-4 py-3 sm:px-5">
                <div className="grid gap-2 md:grid-cols-[1.5rem_minmax(0,1fr)_7rem_6rem_8rem_5rem_7rem_2rem] md:items-start">
                  <span className="hidden pt-2.5 text-sm text-muted-foreground md:block">{i + 1}</span>
                  <div className="min-w-0">
                    <ItemPicker items={items} value={l.itemId} onChange={(x) => setLine(l.key, { itemId: x.id, unitId: x.purchaseUnitId ?? x.baseUnitId, rate: l.rate || (x.avgCost ? new Decimal(x.avgCost).toDecimalPlaces(2).toString() : '') })} />
                    {it && <div className="mt-1 text-xs text-muted-foreground">In stock: <span className="tabular">{qty(it.onHand)} {it.baseUnitCode}</span>{it.avgCost ? <> · avg. cost <span className="tabular">{money(it.avgCost)}</span></> : null}</div>}
                  </div>
                  <Input inputMode="decimal" value={l.qty} onChange={(e) => setLine(l.key, { qty: e.target.value })} placeholder="Qty" className="text-right tabular" aria-label="Quantity" />
                  <Select value={l.unitId} onValueChange={(v) => setLine(l.key, { unitId: v })} options={(it?.units ?? []).map((u) => ({ value: u.unitId, label: u.code }))} placeholder="unit" />
                  <Input inputMode="decimal" value={l.rate} onChange={(e) => setLine(l.key, { rate: e.target.value })} placeholder="Rate" className="text-right tabular" aria-label="Rate before VAT" />
                  <Input inputMode="decimal" value={l.discountPct} onChange={(e) => setLine(l.key, { discountPct: e.target.value })} placeholder="Disc %" className="text-right tabular" aria-label="Discount percent" />
                  <div>
                    <Select value={l.vatCode || '_'} onValueChange={(v) => setLine(l.key, { vatCode: v === '_' ? '' : v })} options={vatOptions} aria-label="VAT code" />
                    <div className="mt-1 text-right text-xs tabular text-muted-foreground">{priced[filled.indexOf(l)] ? money(priced[filled.indexOf(l)]!.net.toFixed(2)) : ''}</div>
                  </div>
                  <Button variant="ghost" size="icon-sm" aria-label={`Remove line ${i + 1}`} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))} className="md:mt-1.5"><Trash2 /></Button>
                </div>
              </li>
            );
          })}
        </ul>
        <div className="border-t px-4 py-3 sm:px-5"><Button variant="ghost" size="sm" onClick={() => setLines((ls) => [...ls, blank()])}><Plus /> Add item</Button></div>
      </Card>
      <Card className="mt-4 p-4 sm:p-5">
        <div className="grid gap-4 md:grid-cols-[1fr_auto] md:items-end">
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Terms" hint="Payment and delivery terms, printed on the order"><Textarea rows={3} value={terms} onChange={(e) => setTerms(e.target.value)} maxLength={2000} /></Field>
            <Field label="Notes"><Textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} /></Field>
          </div>
          <div className="flex flex-col items-stretch gap-3 md:items-end">
            <dl className="grid grid-cols-[auto_8rem] gap-x-4 text-sm">
              <dt className="text-muted-foreground">Before VAT</dt><dd className="text-right tabular">{money(totalNet.toFixed(2))}</dd>
              <dt className="text-muted-foreground">VAT</dt><dd className="text-right tabular">{money(totalVat.toFixed(2))}</dd>
              <dt className="font-medium">Total</dt><dd className="text-right text-lg font-semibold tabular">{money(totalNet.plus(totalVat).toFixed(2))}</dd>
            </dl>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => save(false)} loading={busy} disabled={!valid}>Save draft</Button>
              <Button onClick={() => save(true)} loading={busy} disabled={!valid}><Send /> Save &amp; send</Button>
            </div>
          </div>
        </div>
      </Card>
    </>
  );
}

/* ------------------------------------------------------------------ detail */

export function OrderDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const q = useOrder(id);
  const canCreate = useCan('purchase.order:create');
  const canReceive = useCan('purchase.receipt:create');
  const canBill = useCan('purchase.bill:create');
  const submit = useSubmitOrder();
  const close = useCloseOrder();
  const del = useDeleteOrder();
  const [receiving, setReceiving] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const stores = useWarehouses();
  if (q.isPending) return <Card><ListSkeleton /></Card>;
  if (q.isError) return <Card><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Card>;
  const o = q.data;
  const company = stores.data?.find((s) => s.id === o.warehouseId)?.companyName ?? '';
  const open = o.status === 'open' || o.status === 'partly_received';
  return (
    <>
      <PageHeader
        title={<span className="flex flex-wrap items-center gap-2">{o.number} <OrderStatusBadge status={o.status} /></span>}
        description={`${o.supplierName} · ${fmtDate(o.date)}${o.expectedDate ? ` · expected ${fmtDate(o.expectedDate)}` : ''} · to ${o.warehouseName}`}
        actions={<div className="flex flex-wrap gap-2">
          <Button variant="outline" onClick={() => printOrder(o, company)}><Printer /> Print</Button>
          {o.status === 'draft' && canCreate && <>
            <Button variant="outline" asChild><Link to={`/purchase/orders/${o.id}/edit`}><Pencil /> Edit</Link></Button>
            <ConfirmDialog trigger={<Button variant="outline"><Trash2 /> Delete</Button>} title={`Delete draft ${o.number}?`} destructive confirmLabel="Delete"
              onConfirm={() => del.mutateAsync(o.id).then(() => navigate('/purchase/orders', { replace: true }))} />
            <Button onClick={() => submit.mutate(o.id)} loading={submit.isPending}><Send /> Send</Button>
          </>}
          {open && canReceive && <Button onClick={() => setReceiving(true)}><PackageCheck /> Receive goods</Button>}
          {open && canCreate && <ConfirmDialog trigger={<Button variant="outline"><CheckCheck /> Close</Button>} title={`Close ${o.number}?`}
            description="Nothing more is expected on it; what is still open is dropped." confirmLabel="Close order" onConfirm={() => close.mutateAsync(o.id)} />}
          {['draft', 'pending_approval', 'open'].includes(o.status) && canCreate && <Button variant="outline" onClick={() => setCancelling(true)}><Ban /> Cancel</Button>}
          {o.receipts.some((r) => r.status === 'posted') && canBill && <Button variant="outline" asChild><Link to={`/purchase/bills/new?supplier=${o.supplierId}&order=${o.id}`}><FilePlus2 /> Enter bill</Link></Button>}
        </div>}
      />
      {o.status === 'pending_approval' && <Card className="mb-4 border-warning/50 p-4 text-sm">Waiting for approval. Approvers find it under <Link className="text-primary underline" to="/approvals">Approvals</Link>; it opens as soon as it is approved.</Card>}
      {o.status === 'cancelled' && <Card className="mb-4 border-destructive/40 p-4 text-sm">Cancelled{o.cancelReason ? `: ${o.cancelReason}` : ''}</Card>}
      <Card>
        <DataTable
          rows={o.lines}
          rowKey={(l) => l.id}
          columns={[
            { key: 'item', header: 'Item', cell: (l) => <div className="min-w-0"><div className="truncate">{l.itemName}</div><div className="text-xs text-muted-foreground">{l.itemCode}{l.vatCode ? ` · ${l.vatCode}` : ''}</div></div> },
            { key: 'qty', header: 'Ordered', numeric: true, cell: (l) => <span className="tabular">{qty(l.qty)} {l.unitCode}</span> },
            { key: 'rec', header: 'Received', numeric: true, cell: (l) => <span className={Number(l.remainingQty) > 0 && Number(l.receivedQty) > 0 ? 'tabular text-warning' : 'tabular'}>{qty(l.receivedQty)}</span> },
            { key: 'rate', header: 'Rate', numeric: true, hideOnMobile: true, cell: (l) => <span className="tabular">{money(l.rate)}{Number(l.discountPct) ? <span className="text-xs text-muted-foreground"> −{l.discountPct}%</span> : null}</span> },
            { key: 'net', header: 'Amount', numeric: true, cell: (l) => <span className="tabular">{money(l.net)}</span> },
          ]}
        />
        <div className="flex justify-end gap-6 border-t px-4 py-3 text-sm sm:px-5">
          <span className="text-muted-foreground">Before VAT <span className="tabular text-foreground">{money(o.net)}</span></span>
          <span className="text-muted-foreground">VAT <span className="tabular text-foreground">{money(o.vat)}</span></span>
          <span className="font-medium">Total <span className="tabular">{money(o.total)}</span></span>
        </div>
      </Card>
      {(o.terms || o.notes) && <Card className="mt-4 p-4 text-sm whitespace-pre-wrap sm:p-5">{o.terms && <div><div className="mb-1 font-medium">Terms</div>{o.terms}</div>}{o.notes && <div className="mt-2 text-muted-foreground">{o.notes}</div>}</Card>}
      <ReceiptsCard orderId={o.id} />
      {receiving && <ReceiveDialog order={o} stores={stores.data ?? []} onClose={() => setReceiving(false)} />}
      {cancelling && <ReasonDialog title={`Cancel ${o.number}?`} confirm="Cancel order" onClose={() => setCancelling(false)} mutation={useCancelOrder} id={o.id} />}
    </>
  );
}

function ReceiptsCard({ orderId }: { orderId: string }) {
  const q = useReceipts({ orderId, limit: 100 });
  const canReceive = useCan('purchase.receipt:create');
  const [returning, setReturning] = useState<Receipt | null>(null);
  const [cancelling, setCancelling] = useState<Receipt | null>(null);
  if (!q.data?.rows.length) return null;
  return (
    <Card className="mt-4">
      <CardHeader title="Goods received" description="Each receipt is a stock-in document at the order's price. Goods not billed yet can be sent back from here." />
      <div className="divide-y border-t">
        {q.data.rows.map((r) => {
          const unbilled = r.lines.some((l) => Number(l.billableQty) > 0);
          const untouched = r.lines.every((l) => Number(l.billedQty) === 0 && Number(l.returnedQty) === 0 && Number(l.debitedQty) === 0);
          return (
            <div key={r.id} className="px-4 py-3 sm:px-5">
              <div className="flex flex-wrap items-center gap-2">
                <Link to={`/inventory/documents/${r.documentId}`} className="font-medium text-primary hover:underline">{r.number}</Link>
                <span className="text-sm text-muted-foreground">{fmtDate(r.date)} · {r.warehouseName}{r.reference ? ` · challan ${r.reference}` : ''}</span>
                {r.status === 'cancelled' ? <Badge tone="danger">Cancelled</Badge> : unbilled ? <Badge tone="warning">Not fully billed</Badge> : <Badge tone="success">Billed</Badge>}
                <span className="ml-auto tabular text-sm">{money(r.value)}</span>
                {r.status === 'posted' && canReceive && unbilled && <Button size="sm" variant="ghost" onClick={() => setReturning(r)}><Undo2 /> Send back</Button>}
                {r.status === 'posted' && canReceive && untouched && <Button size="sm" variant="ghost" onClick={() => setCancelling(r)}><Ban /> Cancel</Button>}
              </div>
              <ul className="mt-1 text-sm text-muted-foreground">
                {r.lines.map((l) => (
                  <li key={l.id} className="flex flex-wrap gap-x-3">
                    <span className="min-w-0 flex-1 truncate">{l.itemName}{l.batchNo ? ` · batch ${l.batchNo}` : ''}</span>
                    <span className="tabular">{qty(l.qty)} {l.unitCode}</span>
                    <span className="tabular">billed {qty(l.billedQty)}{Number(l.returnedQty) ? ` · sent back ${qty(l.returnedQty)}` : ''}{Number(l.debitedQty) ? ` · debit note ${qty(l.debitedQty)}` : ''}</span>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </div>
      {returning && <ReturnDialog receipt={returning} onClose={() => setReturning(null)} />}
      {cancelling && <ReasonDialog title={`Cancel ${cancelling.number}?`} description="The stock goes back out and the order expects the goods again." confirm="Cancel receipt" onClose={() => setCancelling(null)} mutation={useCancelReceipt} id={cancelling.id} />}
    </Card>
  );
}

function ReasonDialog({ title, description, confirm, id, mutation, onClose }: {
  title: string; description?: string; confirm: string; id: string; onClose: () => void;
  mutation: () => { mutate: (v: { id: string; reason: string }, o: { onSuccess: () => void }) => void; isPending: boolean };
}) {
  const m = mutation();
  const [reason, setReason] = useState('');
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={title} {...(description ? { description } : {})}>
        <form onSubmit={(e) => { e.preventDefault(); if (reason.trim()) m.mutate({ id, reason: reason.trim() }, { onSuccess: onClose }); }}>
          <Field label="Reason" required><Input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus maxLength={300} /></Field>
          <DialogFooter><Button type="button" variant="outline" onClick={onClose}>Keep it</Button><Button type="submit" variant="destructive" loading={m.isPending} disabled={!reason.trim()}>{confirm}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ReceiveDialog({ order: o, stores, onClose }: { order: Order; stores: Warehouse[]; onClose: () => void }) {
  const receive = useReceive();
  const items = useItems();
  const byId = new Map((items.data ?? []).map((i) => [i.id, i]));
  const [date, setDate] = useState(today());
  const [warehouseId, setWarehouseId] = useState(o.warehouseId);
  const [reference, setReference] = useState('');
  const open = o.lines.filter((l) => Number(l.remainingQty) > 0);
  const [rows, setRows] = useState(() => Object.fromEntries(open.map((l) => [l.id, { qty: plain(l.remainingQty), batchNo: '', expiryDate: '', mfgDate: '', serials: '' }])));
  const set = (id: string, p: Partial<(typeof rows)[string]>) => setRows((r) => ({ ...r, [id]: { ...r[id]!, ...p } }));
  const lines = open.filter((l) => num(rows[l.id]!.qty)?.gt(0));
  const save = () => receive.mutate({
    id: o.id, date, warehouseId, reference: reference || null, notes: null,
    lines: lines.map((l) => {
      const r = rows[l.id]!;
      return { orderLineId: l.id, qty: r.qty, batchNo: r.batchNo || null, expiryDate: r.expiryDate || null, mfgDate: r.mfgDate || null, serials: r.serials.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean) };
    }),
  }, { onSuccess: onClose });
  const company = stores.find((s) => s.id === o.warehouseId)?.companyId;
  return (
    <Dialog open onOpenChange={(x) => !x && onClose()}>
      <DialogContent title={`Receive goods on ${o.number}`} description="What arrived, in the order's units. Stock comes in at the order price (before VAT); the bill can change it later." className="sm:max-w-3xl">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Date" required><DateInput value={date} onChange={setDate} className="sm:w-full" /></Field>
          <Field label="Into store"><Select value={warehouseId} onValueChange={setWarehouseId} options={storeOptions(stores.filter((s) => s.isActive && s.companyId === company))} /></Field>
          <Field label="Delivery challan no."><Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} /></Field>
        </div>
        <ul className="mt-3 max-h-[50vh] divide-y overflow-y-auto rounded-md border">
          {open.map((l) => {
            const it = byId.get(l.itemId);
            const r = rows[l.id]!;
            return (
              <li key={l.id} className="p-3">
                <div className="grid items-center gap-2 sm:grid-cols-[minmax(0,1fr)_8rem]">
                  <div className="min-w-0"><div className="truncate text-sm">{l.itemName}</div><div className="text-xs text-muted-foreground">still to come: <span className="tabular">{qty(l.remainingQty)} {l.unitCode}</span></div></div>
                  <Input inputMode="decimal" value={r.qty} onChange={(e) => set(l.id, { qty: e.target.value })} className="text-right tabular" aria-label={`Quantity of ${l.itemName}`} />
                </div>
                {it && (it.tracking !== 'none' || it.hasExpiry) && num(r.qty)?.gt(0) && (
                  <div className="mt-2 grid gap-2 rounded-md bg-muted/40 p-2 sm:grid-cols-3">
                    {it.tracking === 'batch' && <Field label="Batch no." required><Input value={r.batchNo} onChange={(e) => set(l.id, { batchNo: e.target.value })} /></Field>}
                    {it.hasExpiry && <Field label="Mfg. date"><DateInput value={r.mfgDate} onChange={(v) => set(l.id, { mfgDate: v })} className="sm:w-full" /></Field>}
                    {it.hasExpiry && <Field label="Expiry date" required={!it.shelfLifeDays}><DateInput value={r.expiryDate} onChange={(v) => set(l.id, { expiryDate: v })} className="sm:w-full" /></Field>}
                    {it.tracking === 'serial' && <div className="sm:col-span-3"><Field label="Serial numbers" hint="One per line"><Textarea rows={2} value={r.serials} onChange={(e) => set(l.id, { serials: e.target.value })} className="font-mono text-sm" /></Field></div>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={save} loading={receive.isPending} disabled={!lines.length}><PackageCheck /> Receive {lines.length} line{lines.length === 1 ? '' : 's'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReturnDialog({ receipt: r, onClose }: { receipt: Receipt; onClose: () => void }) {
  const back = useReturnUnbilled();
  const [date, setDate] = useState(today());
  const [reason, setReason] = useState('');
  const lines = r.lines.filter((l) => Number(l.billableQty) > 0);
  const [rows, setRows] = useState<Record<string, { qty: string; serials: string }>>(() => Object.fromEntries(lines.map((l) => [l.id, { qty: '', serials: '' }])));
  const chosen = lines.filter((l) => num(rows[l.id]!.qty)?.gt(0));
  return (
    <Dialog open onOpenChange={(x) => !x && onClose()}>
      <DialogContent title={`Send goods back from ${r.number}`} description="For goods not billed yet (rejected on arrival). Stock goes out to the supplier; nothing is claimed from them and the order expects the goods again.">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Date" required><DateInput value={date} onChange={setDate} className="sm:w-full" /></Field>
          <Field label="Reason" required><Input value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} placeholder="e.g. damaged, wrong item" /></Field>
        </div>
        <ul className="mt-3 divide-y rounded-md border">
          {lines.map((l) => (
            <li key={l.id} className="grid items-center gap-2 p-3 sm:grid-cols-[minmax(0,1fr)_8rem]">
              <div className="min-w-0"><div className="truncate text-sm">{l.itemName}</div><div className="text-xs text-muted-foreground">not billed: <span className="tabular">{qty(l.billableQty)} {l.unitCode}</span></div></div>
              <Input inputMode="decimal" value={rows[l.id]!.qty} onChange={(e) => setRows((x) => ({ ...x, [l.id]: { ...x[l.id]!, qty: e.target.value } }))} placeholder="0" className="text-right tabular" aria-label={`Quantity of ${l.itemName} to send back`} />
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button loading={back.isPending} disabled={!chosen.length || !reason.trim()}
            onClick={() => back.mutate({ id: r.id, date, reason: reason.trim(), lines: chosen.map((l) => ({ receiptLineId: l.id, qty: rows[l.id]!.qty, serials: rows[l.id]!.serials.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean) })) }, { onSuccess: onClose })}>
            <Undo2 /> Send back
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
