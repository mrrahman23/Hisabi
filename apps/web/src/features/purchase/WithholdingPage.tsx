import { Landmark, Printer } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { useCan } from '@/auth/session';
import { Badge, Button, Card, Checkbox, DataTable, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Field, Input, ListSkeleton, PageHeader, Select } from '@/components/ui';
import { DateInput, fmtDate, money } from '@/features/accounting/shared';
import { PartyPicker } from '@/features/parties/PartyPicker';
import { fetchCertificate, useDeposit, useWithholdingRegister, type WithholdingRow } from './api';
import { Pager } from './OrdersPages';
import { printCertificate } from './shared';

const PAGE = 100;
const today = () => new Date().toISOString().slice(0, 10);

/** VDS and TDS withheld from suppliers: certificates issued, and the challans they were deposited on. */
export function WithholdingPage() {
  const canManage = useCan('purchase.withholding:manage');
  const [kind, setKind] = useState<'' | 'vds' | 'tds'>('');
  const [deposited, setDeposited] = useState<'' | 'true' | 'false'>('false');
  const [supplierId, setSupplierId] = useState<string | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(0);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [depositing, setDepositing] = useState(false);
  const q = useWithholdingRegister({ kind: kind || undefined, deposited: deposited || undefined, supplierId: supplierId ?? undefined, from: from || undefined, to: to || undefined, limit: PAGE, offset: page * PAGE });
  const reset = () => { setPage(0); setSel(new Set()); };
  const open = (q.data?.rows ?? []).filter((r) => r.status === 'active' && !r.challanNo);
  const chosen = (q.data?.rows ?? []).filter((r) => sel.has(r.id));
  const total = chosen.reduce((s, r) => s + Number(r.amount), 0);
  return (
    <>
      <PageHeader title="VDS & TDS withheld" description="Tax deducted from supplier bills. Deposit it to the treasury, then record the challan here; print the certificate (Mushak 6.6 for VDS) for the supplier."
        actions={canManage && <Button disabled={!chosen.length} onClick={() => setDepositing(true)}><Landmark /> Record challan{chosen.length ? ` (${chosen.length})` : ''}</Button>} />
      <Card>
        <div className="grid gap-3 border-b p-4 sm:grid-cols-2 sm:px-5 lg:grid-cols-5">
          <Field label="Kind"><Select value={kind || '_'} onValueChange={(v) => { setKind(v === '_' ? '' : (v as 'vds' | 'tds')); reset(); }} options={[{ value: '_', label: 'VDS and TDS' }, { value: 'vds', label: 'VDS (VAT)' }, { value: 'tds', label: 'TDS (income tax)' }]} /></Field>
          <Field label="Deposited"><Select value={deposited || '_'} onValueChange={(v) => { setDeposited(v === '_' ? '' : (v as 'true' | 'false')); reset(); }} options={[{ value: 'false', label: 'Not yet deposited' }, { value: 'true', label: 'Deposited' }, { value: '_', label: 'All' }]} /></Field>
          <Field label="Supplier"><PartyPicker kind="supplier" value={supplierId} onChange={(id) => { setSupplierId(id); reset(); }} placeholder="Any supplier" /></Field>
          <Field label="From"><DateInput value={from} onChange={(v) => { setFrom(v); reset(); }} className="sm:w-full" /></Field>
          <Field label="To"><DateInput value={to} onChange={(v) => { setTo(v); reset(); }} className="sm:w-full" /></Field>
        </div>
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
          <>
            <DataTable
              rows={q.data.rows}
              rowKey={(r) => r.id}
              empty={<EmptyState icon={<Landmark />} title="Nothing here" description={deposited === 'false' ? 'Everything withheld has been deposited.' : 'Withholding appears when a bill with VDS or TDS is posted.'} />}
              columns={[
                ...(canManage ? [{
                  key: 'sel', header: <Checkbox aria-label="Select all not deposited" checked={open.length > 0 && open.every((r) => sel.has(r.id))} onCheckedChange={(v) => setSel(v === true ? new Set(open.map((r) => r.id)) : new Set())} />,
                  cell: (r: WithholdingRow) => (r.status === 'active' && !r.challanNo ? <Checkbox aria-label={`Select ${r.certificateNo}`} checked={sel.has(r.id)} onCheckedChange={(v) => setSel((s) => { const n = new Set(s); if (v === true) n.add(r.id); else n.delete(r.id); return n; })} /> : null),
                }] : []),
                { key: 'no', header: 'Certificate', cell: (r) => <div><div className="font-medium">{r.certificateNo}</div><div className="text-xs text-muted-foreground">{fmtDate(r.date)} · {r.code}{r.section ? ` · ${r.section}` : ''}</div></div> },
                { key: 'sup', header: 'Supplier', cell: (r) => <div className="min-w-0"><div className="truncate">{r.supplierName}</div><div className="truncate text-xs text-muted-foreground"><Link className="text-primary hover:underline" to={`/purchase/bills/${r.billId}`}>{r.billNumber}</Link>{r.supplierInvoiceNo ? ` · invoice ${r.supplierInvoiceNo}` : ''}</div></div> },
                { key: 'base', header: 'On', numeric: true, hideOnMobile: true, cell: (r) => <span className="tabular">{money(r.baseAmount)} × {r.rate}%</span> },
                { key: 'amt', header: 'Withheld', numeric: true, cell: (r) => <span className="tabular">{money(r.amount)}</span> },
                { key: 'ch', header: 'Challan', cell: (r) => (r.status === 'void' ? <Badge tone="danger">Void</Badge> : r.challanNo ? <span className="text-sm">{r.challanNo}<span className="block text-xs text-muted-foreground">{fmtDate(r.challanDate)}</span></span> : <Badge tone="warning">Not deposited</Badge>) },
                { key: 'pr', header: '', cell: (r) => (r.status === 'active' ? <Button variant="ghost" size="icon-sm" aria-label={`Print ${r.certificateNo}`} onClick={(e) => { e.stopPropagation(); void fetchCertificate(r.billId, r.kind).then(printCertificate); }}><Printer /></Button> : null) },
              ]}
            />
            <div className="flex items-center justify-between border-t px-4 py-3 text-sm sm:px-5">
              <span className="text-muted-foreground">{q.data.total} certificate line{q.data.total === 1 ? '' : 's'}</span>
              <span>Total <span className="tabular font-medium">{money(q.data.amount)}</span></span>
            </div>
            <Pager total={q.data.total} page={page} setPage={setPage} size={PAGE} />
          </>
        )}
      </Card>
      {depositing && <DepositDialog ids={chosen.map((r) => r.id)} total={total} onClose={() => setDepositing(false)} onDone={() => { setDepositing(false); setSel(new Set()); }} />}
    </>
  );
}

function DepositDialog({ ids, total, onClose, onDone }: { ids: string[]; total: number; onClose: () => void; onDone: () => void }) {
  const m = useDeposit();
  const [challanNo, setChallanNo] = useState('');
  const [challanDate, setChallanDate] = useState(today());
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Record the treasury challan" description={`${ids.length} certificate line${ids.length === 1 ? '' : 's'}, ${money(total.toFixed(2))} in all. The payment itself is entered in accounting (Dr TDS / VDS payable, Cr bank).`}>
        <form onSubmit={(e) => { e.preventDefault(); if (challanNo.trim()) m.mutate({ ids, challanNo: challanNo.trim(), challanDate }, { onSuccess: onDone }); }}>
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Challan / e-payment no." required><Input value={challanNo} onChange={(e) => setChallanNo(e.target.value)} autoFocus maxLength={60} /></Field>
            <Field label="Date" required><DateInput value={challanDate} onChange={setChallanDate} className="sm:w-full" /></Field>
          </div>
          <DialogFooter><Button type="button" variant="outline" onClick={onClose}>Cancel</Button><Button type="submit" loading={m.isPending} disabled={!challanNo.trim()}>Record</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
