import { AlertTriangle, Printer, Receipt, RefreshCw, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { useCan } from '@/auth/session';
import {
  Badge, Button, Card, DataTable, DataToolbar, Dialog, DialogContent, EmptyState, ErrorState, Input, ListSkeleton, PageHeader, Select, TabsContent, TabsList, TabsRoot, TabsTrigger,
} from '@/components/ui';
import { formatMoney } from '@/lib/money';
import { formatDateTime } from '@/lib/utils';
import { type SaleRow, useDismissRejected, useRegisters, useRejected, useRetryStock, useSale, useSales, useShift, useShifts } from './api';
import { shiftReportHtml } from './pos/dialogs';
import { printHtml, printReceipt } from './pos/receipt';

const money = (v: string) => formatMoney(v);
const today = () => new Date().toLocaleDateString('en-CA');

const stockBadge = (s: SaleRow['stockStatus']) =>
  s === 'posted' ? null : s === 'failed' ? <Badge tone="danger"><AlertTriangle className="size-3" /> Stock not taken</Badge> : s === 'pending' ? <Badge tone="warning">Stock pending</Badge> : null;

/* ---------------------------------------------------------------- sales */

export function SalesListPage() {
  const regs = useRegisters();
  // from a shift's report: that shift's receipts, whatever the dates
  const shiftId = useSearchParams()[0].get('shift') ?? undefined;
  const [registerId, setRegisterId] = useState('');
  const [from, setFrom] = useState(shiftId ? '' : today());
  const [to, setTo] = useState(shiftId ? '' : today());
  const [search, setSearch] = useState('');
  const [stock, setStock] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const q = useSales({ shiftId, registerId: registerId || undefined, from: from || undefined, to: to || undefined, search: search || undefined, stock: stock || undefined, limit: 300 });
  return (
    <>
      <PageHeader title="Sales" description="Every receipt and refund from the tills." actions={<Button asChild variant="outline"><Link to="/sales/shifts">Shifts & Z-reports</Link></Button>} />
      <Card>
        <DataToolbar search={search} onSearch={setSearch} placeholder="Receipt number, customer, phone">
          <Select className="w-44" value={registerId || 'all'} onValueChange={(v) => setRegisterId(v === 'all' ? '' : v)} options={[{ value: 'all', label: 'All registers' }, ...(regs.data ?? []).map((r) => ({ value: r.id, label: r.name }))]} />
          <Input type="date" className="w-40" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="From" />
          <Input type="date" className="w-40" value={to} onChange={(e) => setTo(e.target.value)} aria-label="To" />
          <Select className="w-44" value={stock || 'all'} onValueChange={(v) => setStock(v === 'all' ? '' : v)} options={[{ value: 'all', label: 'Any stock status' }, { value: 'failed', label: 'Stock not taken' }, { value: 'pending', label: 'Stock pending' }]} />
        </DataToolbar>
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
          <>
            <div className="border-b px-4 py-2 text-sm text-muted-foreground">{q.data.total} receipts · net {money(q.data.amount)}</div>
            <DataTable
              rows={q.data.rows}
              rowKey={(r) => r.id}
              onRowClick={(r) => setOpen(r.id)}
              empty={<EmptyState icon={<Receipt />} title="No sales" description="Nothing sold in these dates." />}
              columns={[
                { key: 'no', header: 'Receipt', cell: (r) => <span className="font-medium">{r.number} {r.kind === 'return' && <Badge tone="warning">Refund</Badge>}</span> },
                { key: 'at', header: 'When', cell: (r) => formatDateTime(r.soldAt) },
                { key: 'reg', header: 'Register', cell: (r) => r.registerCode, hideOnMobile: true },
                { key: 'cust', header: 'Customer', cell: (r) => r.customerName ?? '', hideOnMobile: true },
                { key: 'stock', header: '', cell: (r) => stockBadge(r.stockStatus) },
                { key: 'due', header: 'Amount', numeric: true, cell: (r) => (r.kind === 'return' ? `−${money(r.due)}` : money(r.due)) },
              ]}
            />
          </>
        )}
      </Card>
      <SaleDialog id={open} onClose={() => setOpen(null)} />
    </>
  );
}

function SaleDialog({ id, onClose }: { id: string | null; onClose: () => void }) {
  const q = useSale(id ?? undefined);
  const retry = useRetryStock();
  const canManage = useCan('sales.shift:manage');
  const s = q.data;
  return (
    <Dialog open={!!id} onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={s ? `${s.kind === 'return' ? 'Refund' : 'Receipt'} ${s.number}` : 'Receipt'} description={s ? `${s.registerName} · shift ${s.shiftNumber} · ${formatDateTime(s.soldAt)}` : undefined} wide>
        {!s ? <ListSkeleton rows={3} /> : (
          <div className="space-y-4 text-sm">
            {s.stockStatus === 'failed' && (
              <div className="flex items-start gap-3 rounded-md border border-destructive/40 bg-destructive/5 p-3">
                <AlertTriangle className="mt-0.5 size-4 text-destructive" />
                <div className="flex-1"><div className="font-medium">The stock was not taken out</div><div className="text-muted-foreground">{s.stockError}</div></div>
                {canManage && <Button size="sm" variant="outline" disabled={retry.isPending} onClick={() => retry.mutate(s.id)}><RefreshCw /> Try again</Button>}
              </div>
            )}
            {s.returnOfNumber && <p>Refund for <b>{s.returnOfNumber}</b></p>}
            <table className="w-full">
              <thead className="text-xs text-muted-foreground"><tr><th className="text-left font-medium">Item</th><th className="text-right font-medium">Qty</th><th className="text-right font-medium">Price</th><th className="text-right font-medium">VAT</th><th className="text-right font-medium">Total</th></tr></thead>
              <tbody className="divide-y">
                {s.lines.map((l) => (
                  <tr key={l.id}>
                    <td className="py-1.5">{l.itemName}<div className="text-xs text-muted-foreground">{l.itemCode}{Number(l.returnedQty) ? ` · ${l.returnedQty} returned` : ''}</div></td>
                    <td className="text-right tabular-nums">{l.qty} {l.unitCode}</td>
                    <td className="text-right tabular-nums">{money(l.price)}</td>
                    <td className="text-right tabular-nums">{Number(l.vat) ? `${money(l.vat)} (${l.vatCode})` : ''}</td>
                    <td className="text-right tabular-nums">{money(l.total)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="ml-auto w-full max-w-xs space-y-1">
              {Number(s.discount) ? <div className="flex justify-between"><span>Discount</span><span>−{money(s.discount)}</span></div> : null}
              {Number(s.serviceCharge) ? <div className="flex justify-between"><span>Service charge</span><span>{money(s.serviceCharge)}</span></div> : null}
              <div className="flex justify-between"><span>VAT</span><span>{money(s.vat)}</span></div>
              {Number(s.rounding) ? <div className="flex justify-between"><span>Rounding</span><span>{money(s.rounding)}</span></div> : null}
              <div className="flex justify-between text-base font-semibold"><span>{s.kind === 'return' ? 'Refunded' : 'Total'}</span><span>{money(s.due)}</span></div>
              {s.payments.map((p, i) => <div key={i} className="flex justify-between text-muted-foreground"><span>{p.label}{p.reference ? ` (${p.reference})` : ''}</span><span>{money(p.amount)}</span></div>)}
              {Number(s.change) ? <div className="flex justify-between"><span>Change</span><span>{money(s.change)}</span></div> : null}
            </div>
            {s.returns.length > 0 && <p className="text-muted-foreground">Refunds: {s.returns.map((r) => `${r.number} (${money(r.due)})`).join(', ')}</p>}
            {s.stockDocNumber && <p className="text-muted-foreground">Stock: {s.stockDocId ? <Link className="text-primary hover:underline" to={`/inventory/documents/${s.stockDocId}`}>{s.stockDocNumber}</Link> : s.stockDocNumber}</p>}
            <div className="flex justify-end">
              <Button variant="outline" onClick={() => printReceipt({
                kind: s.kind, number: s.number, soldAt: s.soldAt, registerName: s.registerName, header: s.receiptHeader, footer: s.receiptFooter, customerName: s.customerName, returnOfNumber: s.returnOfNumber,
                lines: s.lines.map((l) => ({ name: l.itemName, qty: l.qty, unit: l.unitCode, price: l.price, discount: l.discount, total: l.total })),
                gross: s.gross, discount: s.discount, serviceCharge: s.serviceCharge, vat: s.vat, pricesIncludeVat: s.pricesIncludeVat, rounding: s.rounding, due: s.due,
                payments: s.payments.map((p) => ({ label: p.label, amount: p.amount })), change: s.change,
              })}><Printer /> Print copy</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

/* ---------------------------------------------------------------- shifts */

export function ShiftsPage() {
  const navigate = useNavigate();
  const regs = useRegisters();
  const canManage = useCan('sales.shift:manage');
  const [registerId, setRegisterId] = useState('');
  const [status, setStatus] = useState('');
  const q = useShifts({ registerId: registerId || undefined, status: status || undefined });
  const rejected = useRejected(canManage);
  return (
    <>
      <PageHeader title="Shifts" description="Each till's shifts: takings, the cash count, and the Z-report. A closed shift is booked to the accounts as one sales journal." />
      <TabsRoot defaultValue="shifts">
        <TabsList className="mb-3">
          <TabsTrigger value="shifts">Shifts</TabsTrigger>
          {canManage && <TabsTrigger value="rejected">Refused from tills {rejected.data?.length ? <Badge tone="danger">{rejected.data.length}</Badge> : null}</TabsTrigger>}
        </TabsList>
        <TabsContent value="shifts">
          <Card>
            <DataToolbar>
              <Select className="w-48" value={registerId || 'all'} onValueChange={(v) => setRegisterId(v === 'all' ? '' : v)} options={[{ value: 'all', label: 'All registers' }, ...(regs.data ?? []).map((r) => ({ value: r.id, label: r.name }))]} />
              <Select className="w-36" value={status || 'all'} onValueChange={(v) => setStatus(v === 'all' ? '' : v)} options={[{ value: 'all', label: 'Open & closed' }, { value: 'open', label: 'Open' }, { value: 'closed', label: 'Closed' }]} />
            </DataToolbar>
            {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
              <DataTable
                rows={q.data}
                rowKey={(r) => r.id}
                onRowClick={(r) => navigate(`/sales/shifts/${r.id}`)}
                empty={<EmptyState title="No shifts" />}
                columns={[
                  { key: 'no', header: 'Shift', cell: (r) => <span className="font-medium">{r.number}</span> },
                  { key: 'reg', header: 'Register', cell: (r) => r.registerName },
                  { key: 'open', header: 'Opened', cell: (r) => formatDateTime(r.openedAt), hideOnMobile: true },
                  { key: 'st', header: 'Status', cell: (r) => (r.status === 'open' ? <Badge tone="success">Open</Badge> : <Badge>Closed</Badge>) },
                  { key: 'n', header: 'Receipts', numeric: true, cell: (r) => r.sales, hideOnMobile: true },
                  { key: 'amt', header: 'Takings', numeric: true, cell: (r) => money(r.amount) },
                  { key: 'var', header: 'Cash over/short', numeric: true, cell: (r) => (r.variance === null ? '' : <span className={Number(r.variance) < 0 ? 'text-destructive' : Number(r.variance) > 0 ? 'text-success' : ''}>{money(r.variance)}</span>) },
                ]}
              />
            )}
          </Card>
        </TabsContent>
        {canManage && (
          <TabsContent value="rejected"><RejectedList /></TabsContent>
        )}
      </TabsRoot>
    </>
  );
}

function RejectedList() {
  const q = useRejected();
  const dismiss = useDismissRejected();
  return (
    <Card>
      <p className="border-b p-4 text-sm text-muted-foreground">What a till sent that could not be kept: a sale paid short, a shift already closed, an item no longer sold. Put it right (ring it up again if needed), then dismiss it.</p>
      {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} /> : (
        <DataTable
          rows={q.data}
          rowKey={(r) => r.id}
          empty={<EmptyState title="Nothing refused" />}
          columns={[
            { key: 'what', header: 'What', cell: (r) => <span className="font-medium">{r.type.replace('_', ' ')} {String((r.payload as { number?: string }).number ?? '')}</span> },
            { key: 'err', header: 'Why', cell: (r) => r.error },
            { key: 'dev', header: 'Till', cell: (r) => r.deviceId, hideOnMobile: true },
            { key: 'at', header: 'When', cell: (r) => formatDateTime(r.createdAt), hideOnMobile: true },
          ]}
          rowActions={(r) => <Button variant="ghost" size="icon-sm" aria-label="Dismiss" onClick={() => dismiss.mutate(r.id)}><Trash2 /></Button>}
        />
      )}
    </Card>
  );
}

export function ShiftDetailPage() {
  const { id } = useParams();
  const q = useShift(id);
  if (q.isPending) return <ListSkeleton />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const s = q.data;
  const r = s.report;
  const Line = ({ label, value, strong }: { label: string; value: string; strong?: boolean }) => (
    <div className={`flex justify-between py-1 ${strong ? 'font-semibold' : ''}`}><span>{label}</span><span className="tabular-nums">{money(value)}</span></div>
  );
  return (
    <>
      <PageHeader
        title={`${s.status === 'closed' ? 'Z' : 'X'}-report · ${s.number}`}
        description={`${r.registerName} · ${formatDateTime(r.openedAt)}${r.closedAt ? ` – ${formatDateTime(r.closedAt)}` : ' · still open'}`}
        actions={<>
          <Button asChild variant="outline"><Link to={`/sales?shift=${s.id}`}>Receipts</Link></Button>
          <Button variant="outline" onClick={() => printHtml(shiftReportHtml(s))}><Printer /> Print</Button>
        </>}
      />
      {r.stockProblems > 0 && <p className="mb-3 rounded-md border border-destructive/40 bg-destructive/5 p-3 text-sm">{r.stockProblems} sale(s) in this shift could not take their stock out. Find them under Sales with “Stock not taken”.</p>}
      <div className="grid gap-4 md:grid-cols-2">
        <Card className="p-4 text-sm">
          <h3 className="mb-2 font-semibold">Takings</h3>
          <Line label={`Sales (${r.sales.count})`} value={r.sales.total} />
          <Line label={`Returns (${r.returns.count})`} value={`-${r.returns.total}`} />
          <Line label="Discounts given" value={r.discount} />
          {Number(r.serviceCharge) ? <Line label="Service charge" value={r.serviceCharge} /> : null}
          <Line label="VAT" value={r.vat} />
          {Number(r.rounding) ? <Line label="Rounding" value={r.rounding} /> : null}
          <Line label="Net takings" value={r.due} strong />
          <h3 className="mt-4 mb-2 font-semibold">By payment</h3>
          {r.byMethod.map((m) => <Line key={m.method} label={`${m.label} (${m.count})`} value={m.amount} />)}
        </Card>
        <Card className="p-4 text-sm">
          <h3 className="mb-2 font-semibold">Cash drawer</h3>
          <Line label="Float" value={r.cash.float} />
          <Line label="Cash takings" value={r.cash.takings} />
          <Line label="Put in" value={r.cash.in} />
          <Line label="Taken out" value={`-${r.cash.out}`} />
          <Line label="Expected" value={r.cash.expected} strong />
          {r.cash.counted !== null && <><Line label="Counted" value={r.cash.counted} /><Line label={Number(r.cash.variance) < 0 ? 'Short' : 'Over'} value={r.cash.variance ?? '0'} strong /></>}
          {r.cashMoves.length > 0 && (
            <>
              <h3 className="mt-4 mb-2 font-semibold">Cash in and out</h3>
              {r.cashMoves.map((m) => <Line key={m.id} label={`${m.direction === 'in' ? 'In' : 'Out'}: ${m.reason}${m.note ? ` (${m.note})` : ''}`} value={m.direction === 'in' ? m.amount : `-${m.amount}`} />)}
            </>
          )}
          {r.byVat.length > 0 && (
            <>
              <h3 className="mt-4 mb-2 font-semibold">VAT</h3>
              {r.byVat.map((v) => <Line key={v.vatCode ?? ''} label={`${v.vatCode ?? 'No VAT code'} ${v.rate}% on ${money(v.net)}`} value={v.vat} />)}
            </>
          )}
        </Card>
        <Card className="p-4 text-sm md:col-span-2">
          <h3 className="mb-2 font-semibold">Items sold</h3>
          <table className="w-full">
            <tbody className="divide-y">
              {r.items.map((i) => (
                <tr key={`${i.itemId}${i.unitCode}`}><td className="py-1">{i.name} <span className="text-xs text-muted-foreground">{i.code}</span></td><td className="text-right tabular-nums">{i.qty} {i.unitCode}</td><td className="w-32 text-right tabular-nums">{money(i.total)}</td></tr>
              ))}
            </tbody>
          </table>
        </Card>
      </div>
    </>
  );
}
