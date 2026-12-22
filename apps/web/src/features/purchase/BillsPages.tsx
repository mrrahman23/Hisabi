import { Decimal } from 'decimal.js';
import { Ban, FileMinus2, FileText, Pencil, Plus, Printer, Search, Send, Trash2, Truck } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import {
  ALLOCATION_BASES, ALLOCATION_BASIS_LABELS, type AllocationBasis, BILL_LINE_KIND_LABELS, type BillInput, type BillKind, type BillLineKind, lineNet, lineTax, LINE_KINDS_OF,
} from '@erp/purchase-contracts';
import { useCan } from '@/auth/session';
import {
  Badge, Button, Card, CardBody, CardHeader, Checkbox, ConfirmDialog, DataTable, DataToolbar, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Field, Input, ListSkeleton, PageHeader, Select, Textarea,
} from '@/components/ui';
import { useAccounts, useTaxCodes, useWithholdingCodes, type WithholdingCode } from '@/features/accounting/api';
import { AccountPicker, DateInput, fmtDate, money } from '@/features/accounting/shared';
import { useItems } from '@/features/inventory/api';
import { qty } from '@/features/inventory/shared';
import { type Party, useParty } from '@/features/parties/api';
import { PartyPicker } from '@/features/parties/PartyPicker';
import {
  type Bill, type Receipt, type ReceiptLine, type ReturnableLine, fetchCertificate, useBill, useBills, useCancelBill, useCreateBill, useDeleteBill, usePostBill, useReceipts, useReturnable, useUpdateBill,
} from './api';
import { Pager } from './OrdersPages';
import { BillStatusBadge, billTitle, printCertificate } from './shared';

const PAGE = 50;
const today = () => new Date().toISOString().slice(0, 10);
const D = (v: string | null | undefined) => { try { return v && v.trim() ? new Decimal(v) : null; } catch { return null; } };
const plain = (v: string) => qty(v, 6).replace(/,/g, '');
const path = (k: BillKind) => (k === 'bill' ? '/purchase/bills' : '/purchase/debit-notes');

/* ------------------------------------------------------------------ list */

export const BillsPage = () => <BillList kind="bill" />;
export const DebitNotesPage = () => <BillList kind="debit_note" />;

function BillList({ kind }: { kind: BillKind }) {
  const [params, setParams] = useSearchParams();
  const navigate = useNavigate();
  const canCreate = useCan('purchase.bill:create');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(0);
  const status = params.get('status') ?? undefined;
  const q = useBills({ kind, status, search: search || undefined, limit: PAGE, offset: page * PAGE });
  const bill = kind === 'bill';
  return (
    <>
      <PageHeader title={bill ? 'Supplier bills' : 'Debit notes'}
        description={bill ? 'Bills for goods received, services and landed costs. Posting books the payable, input VAT and withholding, and corrects stock cost.' : 'Goods sent back after billing and price allowances: what the supplier owes you back.'}
        actions={canCreate && <Button onClick={() => navigate(`${path(kind)}/new`)}><Plus /> {bill ? 'New bill' : 'New debit note'}</Button>} />
      <Card>
        <DataToolbar search={search} onSearch={(v) => { setSearch(v); setPage(0); }} placeholder="Number, supplier, invoice no.…">
          <Select value={status ?? '_'} onValueChange={(v) => { const p = new URLSearchParams(params); if (v === '_') p.delete('status'); else p.set('status', v); setParams(p, { replace: true }); setPage(0); }} className="w-full sm:w-40"
            options={[{ value: '_', label: 'Any status' }, { value: 'draft', label: 'Draft' }, { value: 'posted', label: 'Posted' }, { value: 'cancelled', label: 'Cancelled' }]} />
        </DataToolbar>
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
          <>
            <DataTable
              rows={q.data.rows}
              rowKey={(r) => r.id}
              onRowClick={(r) => navigate(`${path(kind)}/${r.id}`)}
              empty={<EmptyState icon={<FileText />} title={bill ? 'No supplier bills' : 'No debit notes'} description={search || status ? 'Nothing matches these filters.' : bill ? 'Enter a bill when the supplier\'s invoice arrives.' : 'Raise one when goods go back after billing, or the supplier allows a discount.'} />}
              columns={[
                { key: 'no', header: bill ? 'Bill' : 'Note', cell: (r) => <div><div className="font-medium">{r.number ?? <span className="text-muted-foreground">Draft</span>}</div><div className="text-xs text-muted-foreground">{fmtDate(r.date)}</div></div> },
                { key: 'sup', header: 'Supplier', cell: (r) => <div className="min-w-0"><div className="truncate">{r.supplierName}</div>{r.supplierInvoiceNo && <div className="truncate text-xs text-muted-foreground">Invoice {r.supplierInvoiceNo}</div>}</div> },
                { key: 'due', header: 'Due', hideOnMobile: true, cell: (r) => (bill && r.dueDate ? fmtDate(r.dueDate) : '—') },
                { key: 'wh', header: 'Withheld', numeric: true, hideOnMobile: true, cell: (r) => <span className="tabular">{money(new Decimal(r.vds).plus(r.tds).toFixed(2), { zeroAsDash: true })}</span> },
                { key: 'pay', header: bill ? 'Payable' : 'Claim', numeric: true, cell: (r) => <span className="tabular">{money(r.payable)}</span> },
                { key: 'st', header: 'Status', cell: (r) => <BillStatusBadge status={r.status} /> },
              ]}
            />
            <Pager total={q.data.total} page={page} setPage={setPage} />
          </>
        )}
      </Card>
    </>
  );
}

/* ------------------------------------------------------------------ editor */

interface Line {
  key: number; kind: BillLineKind;
  receiptLineId: string | null; receiptIds: string[]; receiptLabels: string[]; basis: AllocationBasis;
  description: string; accountId: string; qty: string; rate: string; amount: string;
  vatCode: string; vdsCode: string; tdsCode: string; serials: string;
  /** what the line is about, for the screen */
  label: string; hint: string; unitCode: string; maxQty: string | null; itemId: string | null; receiptRate: string | null;
}
let seq = 1;
const blankLine = (kind: BillLineKind, p: Partial<Line> = {}): Line => ({
  key: seq++, kind, receiptLineId: null, receiptIds: [], receiptLabels: [], basis: 'value', description: '', accountId: '', qty: '', rate: '', amount: '',
  vatCode: '', vdsCode: '', tdsCode: '', serials: '', label: '', hint: '', unitCode: '', maxQty: null, itemId: null, receiptRate: null, ...p,
});
const goodsLine = (r: Receipt, l: ReceiptLine, w: Pick<Line, 'vdsCode' | 'tdsCode'>) => blankLine('goods', {
  receiptLineId: l.id, qty: plain(l.billableQty), rate: new Decimal(l.rate).toDecimalPlaces(4).toString(), vatCode: l.vatCode ?? '', ...w,
  label: l.itemName, hint: `${r.number} · ${fmtDate(r.date)} · received at ${money(l.rate)}`, unitCode: l.unitCode, maxQty: l.billableQty, itemId: l.itemId, receiptRate: l.rate,
});

export const BillEditorPage = () => <BillEditorLoader kind="bill" />;
export const DebitNoteEditorPage = () => <BillEditorLoader kind="debit_note" />;

function BillEditorLoader({ kind }: { kind: BillKind }) {
  const { id } = useParams();
  const [params] = useSearchParams();
  const draft = useBill(id);
  const orderId = params.get('order') ?? undefined;
  const fromOrder = useReceipts({ orderId, unbilled: 'true', limit: 100 }, !!orderId && !id);
  const preSupplier = useParty(!id ? (params.get('supplier') ?? undefined) : undefined);
  if ((id && draft.isPending) || (orderId && !id && fromOrder.isPending) || preSupplier.fetchStatus === 'fetching') return <Card><ListSkeleton /></Card>;
  if (draft.isError) return <Card><ErrorState error={draft.error} /></Card>;
  if (draft.data && draft.data.status !== 'draft') return <Card><EmptyState title="Only drafts can be edited" description="Cancel it and enter it again." /></Card>;
  const k = draft.data?.kind ?? kind;
  let initial: Line[] = [];
  if (draft.data) initial = draft.data.lines.map((l) => blankLine(l.kind, {
    receiptLineId: l.receiptLineId, receiptIds: l.receiptIds, receiptLabels: l.receiptNumbers, basis: l.basis, description: l.description ?? '', accountId: l.accountId ?? '',
    qty: l.qty ? plain(l.qty) : '', rate: l.rate ?? '', amount: l.kind === 'expense' || l.kind === 'landed' || l.kind === 'price' ? l.net : '',
    vatCode: l.vatCode ?? '', vdsCode: l.vdsCode ?? '', tdsCode: l.tdsCode ?? '', serials: l.serials.join('\n'),
    label: l.itemName ?? '', hint: l.receiptNumber ? `${l.receiptNumber} · ${fmtDate(l.receiptDate)}${l.receiptRate ? ` · received at ${money(l.receiptRate)}` : ''}` : '', unitCode: l.unitCode ?? '', itemId: l.itemId, receiptRate: l.receiptRate,
  }));
  else if (fromOrder.data && preSupplier.data) {
    const w = { vdsCode: preSupplier.data.vdsCode ?? '', tdsCode: preSupplier.data.tdsCode ?? '' };
    initial = fromOrder.data.rows.flatMap((r) => r.lines.filter((l) => Number(l.billableQty) > 0).map((l) => goodsLine(r, l, w)));
  }
  return <BillEditor key={id ?? 'new'} kind={k} draft={draft.data} initial={initial} supplierId={draft.data?.supplierId ?? preSupplier.data?.id ?? null} againstBillId={draft.data?.againstBillId ?? params.get('against')} />;
}

function BillEditor({ kind, draft, initial, supplierId: initialSupplier, againstBillId: initialAgainst }: { kind: BillKind; draft: Bill | undefined; initial: Line[]; supplierId: string | null; againstBillId: string | null }) {
  const navigate = useNavigate();
  const bill = kind === 'bill';
  const canPost = useCan('purchase.bill:post');
  const create = useCreateBill();
  const update = useUpdateBill();
  const taxes = useTaxCodes();
  const wh = useWithholdingCodes();
  const accounts = useAccounts();
  const items = useItems();
  const [supplierId, setSupplierId] = useState(initialSupplier);
  const supplier = useParty(supplierId ?? undefined);
  const [date, setDate] = useState(draft?.date ?? today());
  const [invoiceNo, setInvoiceNo] = useState(draft?.supplierInvoiceNo ?? '');
  const [invoiceDate, setInvoiceDate] = useState(draft?.supplierInvoiceDate ?? '');
  const [dueDate, setDueDate] = useState(draft?.dueDate ?? '');
  const [againstBillId, setAgainstBillId] = useState(initialAgainst ?? '');
  const [notes, setNotes] = useState(draft?.notes ?? '');
  const [lines, setLines] = useState<Line[]>(initial);
  const [picking, setPicking] = useState<null | 'goods' | 'returnable'>(null);
  const [landedFor, setLandedFor] = useState<number | null>(null);
  const setLine = (key: number, p: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...p } : l)));
  const vatRate = useMemo(() => new Map((taxes.data ?? []).map((t) => [t.code, t.rate])), [taxes.data]);
  const whBy = useMemo(() => new Map((wh.data ?? []).map((c) => [c.code, c])), [wh.data]);
  const tracking = useMemo(() => new Map((items.data ?? []).map((i) => [i.id, i.tracking])), [items.data]);
  const leaf = useMemo(() => (accounts.data ?? []).filter((a) => !a.isGroup && a.isActive), [accounts.data]);
  const withholding = (s: Party | undefined) => (bill ? { vdsCode: s?.vdsCode ?? '', tdsCode: s?.tdsCode ?? '' } : { vdsCode: '', tdsCode: '' });

  const computed = lines.map((l) => {
    const net = l.kind === 'goods' || l.kind === 'return' ? (D(l.qty) && D(l.rate) ? lineNet(l.qty, l.rate) : new Decimal(0)) : (D(l.amount) ?? new Decimal(0));
    const rb = (c: WithholdingCode | undefined) => (c ? { rate: c.rate, base: c.base } : null);
    return { net, ...lineTax(net, vatRate.get(l.vatCode) ?? 0, bill ? rb(whBy.get(l.vdsCode)) : null, bill ? rb(whBy.get(l.tdsCode)) : null) };
  });
  const sum = (f: (c: (typeof computed)[number]) => Decimal) => computed.reduce((s, c) => s.plus(f(c)), new Decimal(0));
  const t = { net: sum((c) => c.net), vat: sum((c) => c.vat), vds: sum((c) => c.vds), tds: sum((c) => c.tds) };
  const gross = t.net.plus(t.vat);
  const payable = gross.minus(t.vds).minus(t.tds);

  const lineOk = (l: Line) => {
    switch (l.kind) {
      case 'goods': case 'return': return !!l.receiptLineId && !!D(l.qty)?.gt(0) && !!D(l.rate)?.gte(0);
      case 'price': return !!l.receiptLineId && !!D(l.amount)?.gt(0);
      case 'landed': return l.receiptIds.length > 0 && !!D(l.amount)?.gt(0);
      case 'expense': return !!l.accountId && !!D(l.amount)?.gt(0);
    }
  };
  const valid = !!supplierId && lines.length > 0 && lines.every(lineOk);
  const busy = create.isPending || update.isPending;
  const save = (post: boolean) => {
    if (!valid) return;
    const body: BillInput = {
      kind, supplierId: supplierId!, date, supplierInvoiceNo: invoiceNo || null, supplierInvoiceDate: invoiceDate || null, dueDate: dueDate || null,
      againstBillId: againstBillId || null, notes: notes || null, post,
      lines: lines.map((l) => ({
        kind: l.kind, receiptLineId: l.receiptLineId, receiptIds: l.receiptIds, basis: l.basis, description: l.description || null, accountId: l.accountId || null,
        qty: l.kind === 'goods' || l.kind === 'return' ? l.qty : null, rate: l.kind === 'goods' || l.kind === 'return' ? l.rate : null,
        amount: l.kind === 'goods' || l.kind === 'return' ? null : l.amount, vatCode: l.vatCode || null, vdsCode: bill ? l.vdsCode || null : null, tdsCode: bill ? l.tdsCode || null : null,
        serials: l.serials.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean),
      })),
    };
    const done = (b: Bill) => navigate(`${path(kind)}/${b.id}`, { replace: true });
    if (draft) update.mutate({ id: draft.id, ...body }, { onSuccess: done });
    else create.mutate(body, { onSuccess: done });
  };

  const vatOptions = [{ value: '_', label: 'No VAT' }, ...(taxes.data ?? []).filter((x) => x.isActive).map((x) => ({ value: x.code, label: x.code, hint: `${x.rate}%` }))];
  const whOptions = (k: 'vds' | 'tds') => [{ value: '_', label: `No ${k.toUpperCase()}` }, ...(wh.data ?? []).filter((c) => c.kind === k && c.isActive).map((c) => ({ value: c.code, label: c.code, hint: `${c.rate}%` }))];
  const kinds = LINE_KINDS_OF[kind];
  return (
    <>
      <PageHeader title={draft ? `Edit draft ${billTitle(kind).toLowerCase()}` : bill ? 'New supplier bill' : 'New debit note'}
        description={bill ? 'Bill what was received at the supplier\'s price; add freight, duty or other charges to spread over receipts, and services straight to an account.' : 'Goods sent back after they were billed, or an allowance on their price. Stock cost and the payable come down.'} />
      <Card className="p-4 sm:p-5">
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Field label="Supplier" required>
            <PartyPicker kind="supplier" value={supplierId} onChange={(id) => { if (id !== supplierId) { setSupplierId(id); setLines((ls) => ls.filter((l) => l.kind === 'expense' || l.kind === 'landed')); setAgainstBillId(''); } }} placeholder="Choose supplier…" />
          </Field>
          <Field label={bill ? 'Bill date' : 'Date'} required hint="The date it is booked on"><DateInput value={date} onChange={setDate} className="sm:w-full" /></Field>
          <Field label={bill ? 'Supplier\'s invoice no.' : 'Supplier\'s credit note no.'}><Input value={invoiceNo} onChange={(e) => setInvoiceNo(e.target.value)} maxLength={60} /></Field>
          <Field label="Its date"><DateInput value={invoiceDate} onChange={setInvoiceDate} className="sm:w-full" /></Field>
          {bill
            ? <Field label="Due date" hint={supplier.data ? `Blank: ${supplier.data.creditDays} day${supplier.data.creditDays === 1 ? '' : 's'} after the bill date` : undefined}><DateInput value={dueDate} onChange={setDueDate} className="sm:w-full" /></Field>
            : <Field label="Against bill"><AgainstBill supplierId={supplierId} value={againstBillId} onChange={setAgainstBillId} /></Field>}
        </div>
      </Card>

      <Card className="mt-4">
        <div className="flex flex-wrap items-center gap-2 border-b px-4 py-3 sm:px-5">
          <div className="mr-auto font-medium">Lines</div>
          {bill && <Button size="sm" variant="outline" disabled={!supplierId} onClick={() => setPicking('goods')}><Truck /> Goods received</Button>}
          {!bill && <Button size="sm" variant="outline" disabled={!supplierId} onClick={() => setPicking('returnable')}><FileMinus2 /> Billed goods</Button>}
          {kinds.includes('landed') && <Button size="sm" variant="outline" onClick={() => { const l = blankLine('landed', { ...withholding(supplier.data), vatCode: supplier.data?.vatCode ?? '' }); setLines((ls) => [...ls, l]); setLandedFor(l.key); }}><Plus /> Landed cost</Button>}
          <Button size="sm" variant="outline" onClick={() => setLines((ls) => [...ls, blankLine('expense', { ...withholding(supplier.data), vatCode: supplier.data?.vatCode ?? '' })])}><Plus /> {bill ? 'Expense / service' : 'Expense refund'}</Button>
        </div>
        {!lines.length && <EmptyState icon={<FileText />} title="No lines yet" description={!supplierId ? 'Choose the supplier first.' : bill ? 'Add the goods received on this bill, charges to spread over receipts, or services.' : 'Add the billed goods going back, or an allowance on them.'} />}
        <ul className="divide-y">
          {lines.map((l, i) => {
            const c = computed[i]!;
            return (
              <li key={l.key} className="px-4 py-3 sm:px-5">
                <div className="flex flex-wrap items-start gap-2">
                  <Badge tone="outline">{BILL_LINE_KIND_LABELS[l.kind]}</Badge>
                  <div className="min-w-0 flex-1">
                    {l.label && <div className="truncate font-medium">{l.label}</div>}
                    {l.hint && <div className="text-xs text-muted-foreground">{l.hint}</div>}
                  </div>
                  <span className="tabular text-sm font-medium">{money(c.net.toFixed(2))}</span>
                  <Button variant="ghost" size="icon-sm" aria-label={`Remove line ${i + 1}`} onClick={() => setLines((ls) => ls.filter((x) => x.key !== l.key))}><Trash2 /></Button>
                </div>
                <div className="mt-2 grid gap-2 sm:grid-cols-2 lg:grid-cols-6">
                  {(l.kind === 'goods' || l.kind === 'return') && <>
                    <Field label={`Qty${l.unitCode ? ` (${l.unitCode})` : ''}`} hint={l.maxQty ? `${l.kind === 'goods' ? 'not billed' : 'can go back'}: ${qty(l.maxQty)}` : undefined}>
                      <Input inputMode="decimal" value={l.qty} onChange={(e) => setLine(l.key, { qty: e.target.value })} className="text-right tabular" />
                    </Field>
                    <Field label="Rate before VAT"><Input inputMode="decimal" value={l.rate} onChange={(e) => setLine(l.key, { rate: e.target.value })} className="text-right tabular" /></Field>
                  </>}
                  {l.kind === 'expense' && <div className="sm:col-span-2"><Field label="Account" required><AccountPicker accounts={leaf} value={l.accountId || undefined} onChange={(id) => setLine(l.key, { accountId: id })} /></Field></div>}
                  {l.kind === 'landed' && <>
                    <div className="sm:col-span-2">
                      <Field label="Spread over">
                        <Button variant="outline" className="w-full justify-start truncate" onClick={() => setLandedFor(l.key)}>{l.receiptLabels.length ? l.receiptLabels.join(', ') : 'Choose receipts…'}</Button>
                      </Field>
                    </div>
                    <Field label="Basis"><Select value={l.basis} onValueChange={(v) => setLine(l.key, { basis: v as AllocationBasis })} options={ALLOCATION_BASES.map((b) => ({ value: b, label: ALLOCATION_BASIS_LABELS[b] }))} /></Field>
                  </>}
                  {(l.kind === 'expense' || l.kind === 'landed' || l.kind === 'price') && (
                    <Field label="Amount before VAT"><Input inputMode="decimal" value={l.amount} onChange={(e) => setLine(l.key, { amount: e.target.value })} className="text-right tabular" /></Field>
                  )}
                  <Field label="VAT"><Select value={l.vatCode || '_'} onValueChange={(v) => setLine(l.key, { vatCode: v === '_' ? '' : v })} options={vatOptions} /></Field>
                  {bill && <Field label="VDS" hint={c.vds.gt(0) ? money(c.vds.toFixed(2)) : undefined}><Select value={l.vdsCode || '_'} onValueChange={(v) => setLine(l.key, { vdsCode: v === '_' ? '' : v })} options={whOptions('vds')} /></Field>}
                  {bill && <Field label="TDS" hint={c.tds.gt(0) ? money(c.tds.toFixed(2)) : undefined}><Select value={l.tdsCode || '_'} onValueChange={(v) => setLine(l.key, { tdsCode: v === '_' ? '' : v })} options={whOptions('tds')} /></Field>}
                  {(l.kind === 'expense' || l.kind === 'landed') && <div className="sm:col-span-2"><Field label="Description"><Input value={l.description} onChange={(e) => setLine(l.key, { description: e.target.value })} maxLength={300} placeholder={l.kind === 'landed' ? 'e.g. C&F charges, customs duty, freight' : 'What it is for'} /></Field></div>}
                  {l.kind === 'return' && l.itemId && tracking.get(l.itemId) === 'serial' && <div className="sm:col-span-2"><Field label="Serial numbers going back" hint="One per line"><Textarea rows={2} value={l.serials} onChange={(e) => setLine(l.key, { serials: e.target.value })} className="font-mono text-sm" /></Field></div>}
                </div>
                {l.kind === 'goods' && <RateChange line={l} />}
              </li>
            );
          })}
        </ul>
      </Card>

      <Card className="mt-4 p-4 sm:p-5">
        <div className="grid gap-4 md:grid-cols-[1fr_auto] md:items-end">
          <Field label="Notes"><Textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} maxLength={1000} /></Field>
          <div className="flex flex-col items-stretch gap-3 md:items-end">
            <dl className="grid grid-cols-[auto_8rem] gap-x-4 gap-y-0.5 text-sm">
              <dt className="text-muted-foreground">Before VAT</dt><dd className="text-right tabular">{money(t.net.toFixed(2))}</dd>
              <dt className="text-muted-foreground">VAT</dt><dd className="text-right tabular">{money(t.vat.toFixed(2))}</dd>
              {bill && t.vds.gt(0) && <><dt className="text-muted-foreground">VDS withheld</dt><dd className="text-right tabular">−{money(t.vds.toFixed(2))}</dd></>}
              {bill && t.tds.gt(0) && <><dt className="text-muted-foreground">TDS withheld</dt><dd className="text-right tabular">−{money(t.tds.toFixed(2))}</dd></>}
              <dt className="font-medium">{bill ? 'Payable to supplier' : 'Supplier owes back'}</dt><dd className="text-right text-lg font-semibold tabular">{money(payable.toFixed(2))}</dd>
            </dl>
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => save(false)} loading={busy} disabled={!valid}>Save draft</Button>
              {canPost && <Button onClick={() => save(true)} loading={busy} disabled={!valid}><Send /> Save &amp; post</Button>}
            </div>
          </div>
        </div>
      </Card>

      {picking === 'goods' && supplierId && <GoodsPicker supplierId={supplierId} taken={new Set(lines.map((l) => l.receiptLineId).filter((x): x is string => !!x))} onClose={() => setPicking(null)}
        onAdd={(rows) => { setLines((ls) => [...ls, ...rows.map(([r, l]) => goodsLine(r, l, withholding(supplier.data)))]); setPicking(null); }} />}
      {picking === 'returnable' && supplierId && <ReturnablePicker supplierId={supplierId} againstBillId={againstBillId || null} onClose={() => setPicking(null)}
        onAdd={(l, as) => {
          const hint = `${l.receiptNumber} · ${fmtDate(l.receiptDate)} · billed ${qty(l.billedQty)} ${l.unitCode} at ${money(l.billedRate)}`;
          setLines((ls) => [...ls, as === 'return'
            ? blankLine('return', { receiptLineId: l.id, qty: plain(l.returnableQty), rate: new Decimal(l.billedRate).toDecimalPlaces(4).toString(), vatCode: l.vatCode ?? '', label: l.itemName, hint, unitCode: l.unitCode, maxQty: l.returnableQty, itemId: l.itemId })
            : blankLine('price', { receiptLineId: l.id, vatCode: l.vatCode ?? '', label: l.itemName, hint, itemId: l.itemId })]);
          setPicking(null);
        }} />}
      {landedFor !== null && <ReceiptsPicker chosen={lines.find((l) => l.key === landedFor)?.receiptIds ?? []} onClose={() => setLandedFor(null)}
        onDone={(ids, labels) => { setLine(landedFor, { receiptIds: ids, receiptLabels: labels }); setLandedFor(null); }} />}
    </>
  );
}

/** A billed price that differs from the receipt's restates the goods' cost: on hand through stock, already sold through cost of sales. */
function RateChange({ line: l }: { line: Line }) {
  const rate = D(l.rate); const q = D(l.qty);
  if (!rate || !q || !l.receiptRate) return null;
  const diff = lineNet(q, rate).minus(new Decimal(l.receiptRate).times(q)).toDecimalPlaces(2);
  if (diff.isZero()) return null;
  return <p className="mt-1 text-xs text-warning">Billed {diff.gt(0) ? 'above' : 'below'} the received price: stock cost goes {diff.gt(0) ? 'up' : 'down'} <span className="tabular">{money(diff.abs().toFixed(2))}</span> (what is already sold goes to cost of sales).</p>;
}

function AgainstBill({ supplierId, value, onChange }: { supplierId: string | null; value: string; onChange: (v: string) => void }) {
  const q = useBills({ kind: 'bill', status: 'posted', supplierId: supplierId ?? undefined, limit: 200 });
  return <Select value={value || '_'} onValueChange={(v) => onChange(v === '_' ? '' : v)} disabled={!supplierId}
    options={[{ value: '_', label: 'Not tied to one bill' }, ...(supplierId ? q.data?.rows ?? [] : []).map((b) => ({ value: b.id, label: b.number ?? '', hint: `${fmtDate(b.date)}${b.supplierInvoiceNo ? ` · ${b.supplierInvoiceNo}` : ''}` }))]} />;
}

function GoodsPicker({ supplierId, taken, onAdd, onClose }: { supplierId: string; taken: Set<string>; onAdd: (rows: [Receipt, ReceiptLine][]) => void; onClose: () => void }) {
  const q = useReceipts({ supplierId, unbilled: 'true', limit: 200 });
  const [sel, setSel] = useState<Set<string>>(new Set());
  const all = (q.data?.rows ?? []).flatMap((r) => r.lines.filter((l) => Number(l.billableQty) > 0 && !taken.has(l.id)).map((l) => [r, l] as [Receipt, ReceiptLine]));
  const toggle = (ids: string[], on: boolean) => setSel((s) => { const n = new Set(s); ids.forEach((id) => (on ? n.add(id) : n.delete(id))); return n; });
  return (
    <Dialog open onOpenChange={(x) => !x && onClose()}>
      <DialogContent title="Goods received, not billed" description="Tick what this bill is for. Quantities and prices can be changed on the bill." className="sm:max-w-2xl">
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} /> : !all.length ? <EmptyState icon={<Truck />} title="Nothing to bill" description="Every receipt from this supplier is billed." /> : (
          <div className="max-h-[55vh] divide-y overflow-y-auto rounded-md border">
            {(q.data?.rows ?? []).map((r) => {
              const ls = all.filter(([x]) => x.id === r.id).map(([, l]) => l);
              if (!ls.length) return null;
              const ids = ls.map((l) => l.id);
              const on = ids.every((id) => sel.has(id));
              return (
                <div key={r.id} className="p-3">
                  <label className="flex items-center gap-2 text-sm font-medium">
                    <Checkbox checked={on ? true : ids.some((id) => sel.has(id)) ? 'indeterminate' : false} onCheckedChange={(v) => toggle(ids, v === true)} />
                    {r.number} <span className="font-normal text-muted-foreground">{fmtDate(r.date)} · {r.orderNumber}{r.reference ? ` · challan ${r.reference}` : ''}</span>
                  </label>
                  <ul className="mt-1 space-y-1 pl-7">
                    {ls.map((l) => (
                      <li key={l.id}><label className="flex items-center gap-2 text-sm">
                        <Checkbox checked={sel.has(l.id)} onCheckedChange={(v) => toggle([l.id], v === true)} />
                        <span className="min-w-0 flex-1 truncate">{l.itemName}</span>
                        <span className="tabular text-muted-foreground">{qty(l.billableQty)} {l.unitCode} × {money(l.rate)}</span>
                      </label></li>
                    ))}
                  </ul>
                </div>
              );
            })}
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!sel.size} onClick={() => onAdd(all.filter(([, l]) => sel.has(l.id)))}>Add {sel.size || ''} line{sel.size === 1 ? '' : 's'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ReturnablePicker({ supplierId, againstBillId, onAdd, onClose }: { supplierId: string; againstBillId: string | null; onAdd: (l: ReturnableLine, as: 'return' | 'price') => void; onClose: () => void }) {
  const q = useReturnable(supplierId);
  const against = useBill(againstBillId ?? undefined);
  const [search, setSearch] = useState('');
  const [onlyBill, setOnlyBill] = useState(true);
  const onBill = against.data ? new Set(against.data.lines.map((l) => l.receiptLineId).filter(Boolean)) : null;
  const rows = (q.data ?? []).filter((l) => (!onBill || !onlyBill || onBill.has(l.id)) && (!search || `${l.itemName} ${l.receiptNumber}`.toLowerCase().includes(search.toLowerCase())));
  return (
    <Dialog open onOpenChange={(x) => !x && onClose()}>
      <DialogContent title="Billed goods from this supplier" description="Send goods back (stock goes out), or take an allowance on their price (their cost comes down). Goods not billed yet are sent back from the receipt instead." className="sm:max-w-2xl">
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Item or receipt…" aria-label="Search" />
        {against.data && <label className="mt-2 flex items-center gap-2 text-sm"><Checkbox checked={onlyBill} onCheckedChange={(v) => setOnlyBill(v === true)} /> Only goods on {against.data.number}</label>}
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} /> : !rows.length ? <EmptyState icon={<Search />} title="No billed goods" /> : (
          <ul className="mt-2 max-h-[55vh] divide-y overflow-y-auto rounded-md border">
            {rows.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center gap-2 p-3 text-sm">
                <div className="min-w-0 flex-1"><div className="truncate">{l.itemName}</div><div className="text-xs text-muted-foreground">{l.receiptNumber} · {fmtDate(l.receiptDate)} · can go back {qty(l.returnableQty)} {l.unitCode}</div></div>
                <Button size="sm" variant="outline" disabled={Number(l.returnableQty) <= 0} onClick={() => onAdd(l, 'return')}>Return</Button>
                <Button size="sm" variant="outline" onClick={() => onAdd(l, 'price')}>Allowance</Button>
              </li>
            ))}
          </ul>
        )}
        <DialogFooter><Button variant="outline" onClick={onClose}>Close</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Landed charges can be on another supplier's bill (a C&F agent, the shipping line), so any receipt can be chosen. */
function ReceiptsPicker({ chosen, onDone, onClose }: { chosen: string[]; onDone: (ids: string[], labels: string[]) => void; onClose: () => void }) {
  const [search, setSearch] = useState('');
  const q = useReceipts({ search: search || undefined, limit: 50 });
  const [sel, setSel] = useState<Map<string, string>>(() => new Map(chosen.map((id) => [id, ''])));
  const label = (r: Receipt) => `${r.number}`;
  const rows = (q.data?.rows ?? []).filter((r) => r.status === 'posted');
  return (
    <Dialog open onOpenChange={(x) => !x && onClose()}>
      <DialogContent title="Spread the charge over" description="The receipts whose goods carry this cost, from any supplier." className="sm:max-w-2xl">
        <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Receipt, order, supplier, item…" aria-label="Search receipts" />
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} /> : (
          <ul className="mt-2 max-h-[55vh] divide-y overflow-y-auto rounded-md border">
            {rows.map((r) => (
              <li key={r.id}><label className="flex items-center gap-3 p-3 text-sm">
                <Checkbox checked={sel.has(r.id)} onCheckedChange={(v) => setSel((s) => { const n = new Map(s); if (v === true) n.set(r.id, label(r)); else n.delete(r.id); return n; })} />
                <div className="min-w-0 flex-1"><div className="font-medium">{r.number} <span className="font-normal text-muted-foreground">· {r.supplierName}</span></div>
                  <div className="truncate text-xs text-muted-foreground">{fmtDate(r.date)} · {r.orderNumber} · {r.lines.map((l) => l.itemName).join(', ')}</div></div>
                <span className="tabular">{money(r.value)}</span>
              </label></li>
            ))}
          </ul>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!sel.size} onClick={() => {
            const named = new Map(rows.map((r) => [r.id, label(r)]));
            const ids = [...sel.keys()];
            onDone(ids, ids.map((id) => sel.get(id) || named.get(id) || 'receipt'));
          }}>Use {sel.size} receipt{sel.size === 1 ? '' : 's'}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ------------------------------------------------------------------ detail */

export function BillDetailPage() {
  const { id } = useParams();
  const navigate = useNavigate();
  const q = useBill(id);
  const canCreate = useCan('purchase.bill:create');
  const canPost = useCan('purchase.bill:post');
  const canCancel = useCan('purchase.bill:cancel');
  const post = usePostBill();
  const del = useDeleteBill();
  const [cancelling, setCancelling] = useState(false);
  if (q.isPending) return <Card><ListSkeleton /></Card>;
  if (q.isError) return <Card><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Card>;
  const b = q.data;
  const bill = b.kind === 'bill';
  const live = b.withholdings.filter((w) => w.status === 'active');
  const print = (kind: 'vds' | 'tds') => void fetchCertificate(b.id, kind).then(printCertificate);
  return (
    <>
      <PageHeader
        title={<span className="flex flex-wrap items-center gap-2">{b.number ?? `Draft ${billTitle(b.kind).toLowerCase()}`} <BillStatusBadge status={b.status} /></span>}
        description={`${b.supplierName} · ${fmtDate(b.date)}${b.supplierInvoiceNo ? ` · invoice ${b.supplierInvoiceNo}${b.supplierInvoiceDate ? ` of ${fmtDate(b.supplierInvoiceDate)}` : ''}` : ''}${bill && b.dueDate ? ` · due ${fmtDate(b.dueDate)}` : ''}`}
        actions={<div className="flex flex-wrap gap-2">
          {b.status === 'draft' && canCreate && <>
            <Button variant="outline" asChild><Link to={`${path(b.kind)}/${b.id}/edit`}><Pencil /> Edit</Link></Button>
            <ConfirmDialog trigger={<Button variant="outline"><Trash2 /> Delete</Button>} title="Delete this draft?" destructive confirmLabel="Delete"
              onConfirm={() => del.mutateAsync(b.id).then(() => navigate(path(b.kind), { replace: true }))} />
          </>}
          {b.status === 'draft' && canPost && <Button onClick={() => post.mutate(b.id)} loading={post.isPending}><Send /> Post</Button>}
          {live.some((w) => w.kind === 'vds') && <Button variant="outline" onClick={() => print('vds')}><Printer /> VDS certificate</Button>}
          {live.some((w) => w.kind === 'tds') && <Button variant="outline" onClick={() => print('tds')}><Printer /> TDS certificate</Button>}
          {bill && b.status === 'posted' && canCreate && <Button variant="outline" asChild><Link to={`/purchase/debit-notes/new?supplier=${b.supplierId}&against=${b.id}`}><FileMinus2 /> Debit note</Link></Button>}
          {b.status === 'posted' && canCancel && <Button variant="outline" onClick={() => setCancelling(true)}><Ban /> Cancel</Button>}
        </div>}
      />
      {b.status === 'cancelled' && <Card className="mb-4 border-destructive/40 p-4 text-sm">Cancelled{b.cancelReason ? `: ${b.cancelReason}` : ''}. The journal, stock cost and certificates were reversed.</Card>}
      {b.againstBillNumber && <p className="-mt-2 mb-3 text-sm text-muted-foreground">Against bill <Link className="text-primary hover:underline" to={`/purchase/bills/${b.againstBillId}`}>{b.againstBillNumber}</Link></p>}
      <Card>
        <ul className="divide-y">
          {b.lines.map((l) => (
            <li key={l.id} className="px-4 py-3 sm:px-5">
              <div className="flex flex-wrap items-start gap-2">
                <Badge tone="outline">{BILL_LINE_KIND_LABELS[l.kind]}</Badge>
                <div className="min-w-0 flex-1">
                  <div className="truncate font-medium">{l.itemName ?? l.description ?? BILL_LINE_KIND_LABELS[l.kind]}</div>
                  <div className="text-xs text-muted-foreground">
                    {l.receiptNumber && <>{l.receiptNumber} · </>}
                    {l.qty && <span className="tabular">{qty(l.qty)} {l.unitCode} × {money(l.rate)}</span>}
                    {l.kind === 'landed' && <>{ALLOCATION_BASIS_LABELS[l.basis].toLowerCase()} over {l.receiptNumbers.join(', ')}</>}
                    {l.itemName && l.description && <> · {l.description}</>}
                    {l.vatCode && <> · VAT {l.vatCode} {money(l.vat)}</>}
                    {l.vdsCode && Number(l.vds) > 0 && <> · VDS {l.vdsCode} {money(l.vds)}</>}
                    {l.tdsCode && Number(l.tds) > 0 && <> · TDS {l.tdsCode} {money(l.tds)}</>}
                  </div>
                </div>
                <span className="tabular font-medium">{money(l.net)}</span>
              </div>
              {!new Decimal(l.costChange).isZero() && (
                <div className="mt-1 text-xs text-muted-foreground">
                  Stock cost {new Decimal(l.costChange).gt(0) ? 'up' : 'down'} <span className="tabular">{money(new Decimal(l.costChange).abs().toFixed(2))}</span>
                  {l.allocations.length > 1 && <ul className="mt-1 grid gap-x-6 sm:grid-cols-2">{l.allocations.map((a) => (
                    <li key={a.receiptLineId} className="flex gap-2"><span className="min-w-0 flex-1 truncate">{a.receiptNumber} · {a.itemName} ({qty(a.qty)} {a.unitCode})</span><span className="tabular">{money(a.amount)}</span></li>
                  ))}</ul>}
                </div>
              )}
            </li>
          ))}
        </ul>
        <div className="flex flex-wrap justify-end gap-x-6 gap-y-1 border-t px-4 py-3 text-sm sm:px-5">
          <span className="text-muted-foreground">Before VAT <span className="tabular text-foreground">{money(b.net)}</span></span>
          <span className="text-muted-foreground">VAT <span className="tabular text-foreground">{money(b.vat)}</span></span>
          {Number(b.vds) > 0 && <span className="text-muted-foreground">VDS <span className="tabular text-foreground">−{money(b.vds)}</span></span>}
          {Number(b.tds) > 0 && <span className="text-muted-foreground">TDS <span className="tabular text-foreground">−{money(b.tds)}</span></span>}
          <span className="font-medium">{bill ? 'Payable' : 'Owed back'} <span className="tabular">{money(b.payable)}</span></span>
        </div>
      </Card>
      {b.notes && <Card className="mt-4 p-4 text-sm whitespace-pre-wrap sm:p-5">{b.notes}</Card>}
      {(b.costDocumentId || b.stockDocumentIds.length > 0 || b.debitNotes.length > 0) && (
        <Card className="mt-4">
          <CardHeader title="Linked documents" />
          <CardBody className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
            {b.costDocumentId && <span>Cost adjustment <Link className="text-primary hover:underline" to={`/inventory/documents/${b.costDocumentId}`}>{b.costNumber}</Link></span>}
            {b.stockDocumentIds.map((d, i) => <span key={d}>Return to supplier <Link className="text-primary hover:underline" to={`/inventory/documents/${d}`}>{b.stockNumbers[i]}</Link></span>)}
            {b.debitNotes.map((d) => <span key={d.id}>Debit note <Link className="text-primary hover:underline" to={`/purchase/debit-notes/${d.id}`}>{d.number ?? 'draft'}</Link> {d.status !== 'posted' && <BillStatusBadge status={d.status} />}</span>)}
          </CardBody>
        </Card>
      )}
      {b.withholdings.length > 0 && (
        <Card className="mt-4">
          <CardHeader title="Withheld at source" description="Deposit it to the treasury and record the challan in the withholding register." />
          <DataTable rows={b.withholdings} rowKey={(w) => w.id} columns={[
            { key: 'no', header: 'Certificate', cell: (w) => <div><div className="font-medium">{w.certificateNo}</div><div className="text-xs text-muted-foreground">{w.code}{w.section ? ` · ${w.section}` : ''}</div></div> },
            { key: 'base', header: 'On', numeric: true, hideOnMobile: true, cell: (w) => <span className="tabular">{money(w.baseAmount)} × {w.rate}%</span> },
            { key: 'amt', header: 'Withheld', numeric: true, cell: (w) => <span className="tabular">{money(w.amount)}</span> },
            { key: 'ch', header: 'Deposited', cell: (w) => (w.status === 'void' ? <Badge tone="danger">Void</Badge> : w.challanNo ? <span className="text-sm">{w.challanNo} · {fmtDate(w.challanDate)}</span> : <Badge tone="warning">Not yet</Badge>) },
          ]} />
        </Card>
      )}
      {cancelling && <CancelBillDialog bill={b} onClose={() => setCancelling(false)} />}
    </>
  );
}

function CancelBillDialog({ bill: b, onClose }: { bill: Bill; onClose: () => void }) {
  const m = useCancelBill();
  const [reason, setReason] = useState('');
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Cancel ${b.number}?`} description="The journal is reversed, stock cost changes are undone, returned goods come back into stock and certificates are voided. Not possible once a certificate is deposited or a debit note is raised against it.">
        <form onSubmit={(e) => { e.preventDefault(); if (reason.trim()) m.mutate({ id: b.id, reason: reason.trim() }, { onSuccess: onClose }); }}>
          <Field label="Reason" required><Input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus maxLength={300} /></Field>
          <DialogFooter><Button type="button" variant="outline" onClick={onClose}>Keep it</Button><Button type="submit" variant="destructive" loading={m.isPending} disabled={!reason.trim()}>Cancel {billTitle(b.kind).toLowerCase()}</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
