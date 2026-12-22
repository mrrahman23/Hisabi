import { Ban, PackageCheck, Pencil, Printer, Send, Trash2, Truck } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useCan } from '@/auth/session';
import { Badge, Button, Card, Checkbox, ConfirmDialog, Dialog, DialogContent, DialogFooter, ErrorState, Field, Input, ListSkeleton, PageHeader } from '@/components/ui';
import { DateInput, fmtDate, money } from '@/features/accounting/shared';
import { cn } from '@/lib/utils';
import { type Doc, useCancelDocument, useDeleteDocument, useDocument, usePostDocument, useReceiveTransfer } from '../api';
import { DocStatusBadge, docLabel, qty } from '../shared';

export function DocumentDetailPage() {
  const { id } = useParams();
  const q = useDocument(id);
  const navigate = useNavigate();
  const post = usePostDocument();
  const del = useDeleteDocument();
  const canCreate = useCan('inventory.document:create');
  const canPost = useCan('inventory.document:post');
  const canCancel = useCan('inventory.document:cancel');
  const [cancelling, setCancelling] = useState(false);
  const [receiving, setReceiving] = useState(false);
  if (q.isPending) return <Card><ListSkeleton /></Card>;
  if (q.isError) return <Card><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Card>;
  const d = q.data;
  const value = Number(d.valueIn) ? d.valueIn : d.valueOut;
  return (
    <>
      <PageHeader
        title={<span className="flex flex-wrap items-center gap-2">{d.number ?? 'Draft'} <DocStatusBadge status={d.status} /></span>}
        description={`${docLabel(d.docType, d.purpose)} · ${fmtDate(d.date)} · ${d.toWarehouseName ? `${d.warehouseName} → ${d.toWarehouseName}` : d.warehouseName}`}
        actions={
          <div className="flex flex-wrap gap-2 print:hidden">
            {d.status === 'draft' && canCreate && <Button variant="outline" onClick={() => navigate(`/inventory/documents/${d.id}/edit`)}><Pencil /> Edit</Button>}
            {d.status === 'draft' && canCreate && (
              <ConfirmDialog title="Delete this draft?" confirmLabel="Delete" destructive onConfirm={() => del.mutate(d.id, { onSuccess: () => navigate('/inventory/documents') })}
                trigger={<Button variant="outline"><Trash2 /> Delete</Button>} />
            )}
            {d.status === 'draft' && canPost && <Button onClick={() => post.mutate(d.id)} loading={post.isPending}><Send /> Post</Button>}
            {d.status === 'posted' && <Button variant="outline" onClick={() => window.print()}><Printer /> Print</Button>}
            {d.status === 'in_transit' && canPost && <Button onClick={() => setReceiving(true)}><PackageCheck /> Receive</Button>}
            {(d.status === 'posted' || d.status === 'in_transit') && canCancel && d.docType !== 'cost' && <Button variant="outline" onClick={() => setCancelling(true)}><Ban /> Cancel</Button>}
          </div>
        }
      />
      {d.status === 'cancelled' && (
        <Card className="mb-4 border-destructive/40 bg-destructive/5 p-4 text-sm">Cancelled {d.cancelledAt ? fmtDate(d.cancelledAt.slice(0, 10)) : ''}: {d.cancelReason}. Its stock movements were reversed.</Card>
      )}
      {d.status === 'in_transit' && (
        <Card className="mb-4 flex items-start gap-3 border-warning/50 bg-warning/10 p-4 text-sm">
          <Truck className="mt-0.5 size-4 shrink-0" />
          <span>On its way to <b>{d.toWarehouseName}</b> since {fmtDate(d.date)}. It left {d.warehouseName}; it counts in {d.toWarehouseName} once someone there receives it{canPost ? ' (Receive)' : ''}.</span>
        </Card>
      )}
      {d.docType === 'transfer' && d.receivedAt && (
        <Card className={cn('mb-4 p-4 text-sm', Number(d.transitLoss) > 0 && 'border-destructive/40 bg-destructive/5')}>
          Received {fmtDate(d.receivedAt.slice(0, 10))}{Number(d.transitLoss) > 0 ? <> with a shortage worth <b>{money(d.transitLoss)}</b></> : ' in full'}{d.receiptNote ? `: ${d.receiptNote}` : '.'}
        </Card>
      )}
      <Card className="p-4 sm:p-5">
        <dl className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
          {d.partyName && <Info label={d.docType === 'issue' ? 'Customer / to' : 'Supplier / from'} value={d.partyName} />}
          {d.reference && <Info label="Reference" value={d.reference} />}
          {d.status !== 'draft' && <Info label="Value" value={money(value)} />}
          {d.docType === 'production' && Number(d.extraCost) > 0 && <Info label="Extra cost" value={money(d.extraCost)} />}
          {d.notes && <Info label="Notes" value={d.notes} />}
          {d.requestId && <div><dt className="text-xs text-muted-foreground">For stock request</dt><dd className="mt-0.5"><Link className="text-primary hover:underline" to={`/inventory/requests/${d.requestId}`}>View request</Link></dd></div>}
          {d.countId && <div><dt className="text-xs text-muted-foreground">From stock count</dt><dd className="mt-0.5"><Link className="text-primary hover:underline" to={`/inventory/counts/${d.countId}`}>View count</Link></dd></div>}
        </dl>
      </Card>
      <Card className="mt-4 overflow-hidden">
        <ul className="divide-y">
          {d.lines.map((l) => (
            <li key={l.id} className="px-4 py-3 sm:px-5">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-medium">
                    {(d.docType === 'adjustment' || d.docType === 'production') && (
                      <Badge tone={l.direction === 'in' ? 'success' : 'danger'} className="mr-2">{d.docType === 'production' ? (l.direction === 'in' ? 'Makes' : 'Uses') : l.direction === 'in' ? 'Add' : 'Remove'}</Badge>
                    )}
                    <Link to={`/inventory/reports/ledger?item=${l.itemId}`} className="hover:underline">{l.itemName}</Link> <span className="text-xs text-muted-foreground">{l.itemCode}</span>
                  </div>
                  <div className="text-sm text-muted-foreground tabular">
                    {qty(l.qty, 6)} {l.unitCode}{l.unitCode !== l.baseUnitCode && <> = {qty(l.baseQty, 6)} {l.baseUnitCode}</>}
                    {l.rate && <> · {money(l.rate)} / {l.unitCode}</>}
                    {l.price && <> · sold at {money(l.price)} / {l.unitCode}</>}
                  </div>
                  {d.docType === 'transfer' && d.status === 'in_transit' && <div className="text-xs text-warning">{qty(l.inTransitQty, 6)} {l.baseUnitCode} on the way</div>}
                  {d.docType === 'transfer' && d.receivedAt && l.receivedQty !== null && (
                    <div className={cn('text-xs', Number(l.receivedQty) < Number(l.baseQty) ? 'text-destructive' : 'text-success')}>
                      Received {qty(l.receivedQty, 6)} of {qty(l.baseQty, 6)} {l.baseUnitCode}
                    </div>
                  )}
                </div>
                <div className="text-right font-medium tabular">{l.amount ? money(l.amount) : '—'}</div>
              </div>
              {(l.lots.length > 0 || l.serials.length > 0 || l.batchNo) && (
                <div className="mt-2 flex flex-wrap gap-1.5">
                  {(l.lots.length ? l.lots.filter((x) => d.docType !== 'transfer' || x.warehouseId !== d.toWarehouseId) : []).map((x, i) => (
                    <span key={i} className={cn('rounded-md border px-2 py-0.5 text-xs', x.serialNo && 'font-mono')}>
                      {x.itemId !== l.itemId && <b className="font-medium">{x.itemName} </b>}{x.serialNo ?? x.batchNo ?? (x.itemId !== l.itemId ? '' : 'No batch')}{!x.serialNo && <> · {qty(Math.abs(Number(x.qty)), 6)} {l.baseUnitCode}</>}{x.expiryDate && <span className="text-muted-foreground"> · exp. {fmtDate(x.expiryDate)}</span>}
                    </span>
                  ))}
                  {!l.lots.length && l.batchNo && <span className="rounded-md border px-2 py-0.5 text-xs">Batch {l.batchNo}</span>}
                  {!l.lots.length && l.serials.map((s) => <span key={s} className="rounded-md border px-2 py-0.5 font-mono text-xs">{s}</span>)}
                </div>
              )}
            </li>
          ))}
        </ul>
      </Card>
      {cancelling && <CancelDialog id={d.id} number={d.number ?? ''} onClose={() => setCancelling(false)} />}
      {receiving && <ReceiveDialog doc={d} onClose={() => setReceiving(false)} />}
    </>
  );
}

const Info = ({ label, value }: { label: string; value: string }) => (
  <div><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-0.5">{value}</dd></div>
);

function CancelDialog({ id, number, onClose }: { id: string; number: string; onClose: () => void }) {
  const cancel = useCancelDocument();
  const [reason, setReason] = useState('');
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Cancel ${number}?`} description="Its stock movements are reversed. Stock it brought in must still be in the store.">
        <form onSubmit={(e) => { e.preventDefault(); cancel.mutate({ id, reason }, { onSuccess: onClose }); }}>
          <Field label="Reason" required><Input value={reason} onChange={(e) => setReason(e.target.value)} autoFocus maxLength={300} /></Field>
          <DialogFooter><Button type="button" variant="outline" onClick={onClose}>Keep it</Button><Button type="submit" variant="destructive" loading={cancel.isPending} disabled={!reason.trim()}>Cancel document</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Receive a transfer: how much of each line arrived. Serial-numbered items are ticked off piece by piece. */
function ReceiveDialog({ doc, onClose }: { doc: Doc; onClose: () => void }) {
  const receive = useReceiveTransfer();
  const lines = doc.lines.filter((l) => Number(l.inTransitQty) > 0);
  const ratio = (l: Doc['lines'][number]) => Number(l.baseQty) / Number(l.qty);
  const [got, setGot] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((l) => [l.id, String(+(Number(l.inTransitQty) / ratio(l)).toFixed(6))])));
  const [missing, setMissing] = useState<Record<string, string[]>>({});
  const [date, setDate] = useState(new Date().toISOString().slice(0, 10));
  const [note, setNote] = useState('');
  const short = lines.some((l) => (l.tracking === 'serial' ? (missing[l.id]?.length ?? 0) > 0 : Number(got[l.id] || 0) < Number(l.inTransitQty) / ratio(l)));
  const submit = () => receive.mutate({
    id: doc.id, date, note: note || null,
    lines: lines.map((l) => l.tracking === 'serial'
      ? { lineId: l.id, qty: String((l.inTransitSerials.length - (missing[l.id]?.length ?? 0)) / ratio(l)), missingSerials: missing[l.id] ?? [] }
      : { lineId: l.id, qty: got[l.id] || '0', missingSerials: [] }),
  }, { onSuccess: onClose });
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Receive ${doc.number}`} description={`What arrived at ${doc.toWarehouseName}. Anything less than sent is recorded as lost on the way.`}>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <ul className="max-h-[50vh] divide-y overflow-y-auto rounded-md border">
            {lines.map((l) => (
              <li key={l.id} className="space-y-2 p-3">
                <div className="flex items-center justify-between gap-2 text-sm">
                  <span className="font-medium">{l.itemName}</span>
                  <span className="text-muted-foreground tabular">sent {qty(Number(l.inTransitQty) / ratio(l), 6)} {l.unitCode}</span>
                </div>
                {l.tracking === 'serial' ? (
                  <div className="flex flex-wrap gap-2">
                    {l.inTransitSerials.map((sn) => {
                      const off = missing[l.id]?.includes(sn) ?? false;
                      return (
                        <label key={sn} className={cn('flex items-center gap-1.5 rounded-md border px-2 py-1 font-mono text-xs', off && 'border-destructive/50 text-destructive line-through')}>
                          <Checkbox checked={!off} onCheckedChange={(v) => setMissing((m) => ({ ...m, [l.id]: v === true ? (m[l.id] ?? []).filter((x) => x !== sn) : [...(m[l.id] ?? []), sn] }))} />
                          {sn}
                        </label>
                      );
                    })}
                  </div>
                ) : (
                  <Field label={`Received (${l.unitCode})`}>
                    <Input inputMode="decimal" value={got[l.id] ?? ''} onChange={(e) => setGot((g) => ({ ...g, [l.id]: e.target.value }))} className="tabular" />
                  </Field>
                )}
              </li>
            ))}
          </ul>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Arrived on"><DateInput value={date} onChange={setDate} /></Field>
            <Field label={short ? 'What happened? (shortage)' : 'Note'}><Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={300} placeholder={short ? 'e.g. 2 bottles broken on the way' : ''} /></Field>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Not yet</Button>
            <Button type="submit" loading={receive.isPending} disabled={short && !note.trim()}>{short ? 'Receive with shortage' : 'Receive all'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
