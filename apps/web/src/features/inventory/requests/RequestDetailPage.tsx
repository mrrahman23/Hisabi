import { Ban, Pencil, Send, Trash2, Truck, XCircle } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useCan } from '@/auth/session';
import { Button, Card, ConfirmDialog, DataTable, Dialog, DialogContent, DialogFooter, ErrorState, Field, Input, ListSkeleton, PageHeader } from '@/components/ui';
import { fmtDate } from '@/features/accounting/shared';
import { cn } from '@/lib/utils';
import { type StockRequest, useDecideRequest, useDeleteRequest, useRequest, useUpdateRequest } from '../api';
import { DocStatusBadge, qty } from '../shared';
import { RequestStatusBadge } from './RequestsPage';

export function RequestDetailPage() {
  const { id } = useParams();
  const q = useRequest(id);
  const navigate = useNavigate();
  const del = useDeleteRequest();
  const send = useUpdateRequest();
  const canCreate = useCan('inventory.request:create');
  const canFulfil = useCan('inventory.request:fulfil');
  const canTransfer = useCan('inventory.document:create');
  const [deciding, setDeciding] = useState<'cancel' | 'reject' | null>(null);
  if (q.isPending) return <Card><ListSkeleton /></Card>;
  if (q.isError) return <Card><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Card>;
  const r = q.data;
  const resubmit = () => send.mutate({
    id: r.id, date: r.date, neededBy: r.neededBy, warehouseId: r.warehouseId, fromWarehouseId: r.fromWarehouseId, notes: r.notes, submit: true,
    lines: r.lines.map((l) => ({ itemId: l.itemId, unitId: l.unitId, qty: l.qty, notes: l.notes })),
  });
  return (
    <>
      <PageHeader
        title={<span className="flex flex-wrap items-center gap-2">{r.number ?? 'Draft request'} <RequestStatusBadge status={r.status} /></span>}
        description={`${r.warehouseName} asks ${r.fromWarehouseName} · ${fmtDate(r.date)}${r.neededBy ? ` · needed by ${fmtDate(r.neededBy)}` : ''}`}
        actions={
          <div className="flex flex-wrap gap-2">
            {r.status === 'open' && canTransfer && <Button onClick={() => navigate(`/inventory/new/transfer?request=${r.id}`)}><Truck /> Send stock</Button>}
            {r.status === 'open' && canFulfil && <Button variant="outline" onClick={() => setDeciding('reject')}><XCircle /> Refuse / close</Button>}
            {r.status === 'open' && canCreate && <Button variant="outline" onClick={() => setDeciding('cancel')}><Ban /> Withdraw</Button>}
            {r.status === 'draft' && canCreate && <Button variant="outline" onClick={() => navigate(`/inventory/requests/${r.id}/edit`)}><Pencil /> Edit</Button>}
            {r.status === 'draft' && canCreate && (
              <ConfirmDialog title="Delete this draft?" confirmLabel="Delete" destructive onConfirm={() => del.mutate(r.id, { onSuccess: () => navigate('/inventory/requests') })}
                trigger={<Button variant="outline"><Trash2 /> Delete</Button>} />
            )}
            {r.status === 'draft' && canCreate && <Button onClick={resubmit} loading={send.isPending}><Send /> Send request</Button>}
          </div>
        }
      />
      {r.decisionNote && <Card className="mb-4 p-4 text-sm">{r.status === 'rejected' ? 'Refused' : 'Closed'}: {r.decisionNote}</Card>}
      <Card>
        <DataTable
          rows={r.lines}
          rowKey={(l) => l.id}
          columns={[
            { key: 'item', header: 'Item', cell: (l) => <div><div className="font-medium">{l.itemName}</div><div className="text-xs text-muted-foreground">{l.itemCode}{l.notes ? ` · ${l.notes}` : ''}</div></div> },
            { key: 'asked', header: 'Asked', numeric: true, cell: (l) => `${qty(l.qty, 6)} ${l.unitCode}` },
            { key: 'sent', header: 'Sent', numeric: true, cell: (l) => `${qty(l.sentQty, 6)} ${l.unitCode}` },
            { key: 'left', header: 'Still to send', numeric: true, cell: (l) => <span className={cn(Number(l.outstandingQty) > 0 && r.status === 'open' && 'font-medium text-warning')}>{qty(l.outstandingQty, 6)} {l.unitCode}</span> },
          ]}
        />
      </Card>
      {r.transfers.length > 0 && (
        <Card className="mt-4 p-4 sm:p-5">
          <h2 className="mb-2 text-sm font-medium">Transfers for this request</h2>
          <ul className="space-y-1.5 text-sm">
            {r.transfers.map((t) => (
              <li key={t.id} className="flex items-center gap-2">
                <Link className="text-primary hover:underline" to={`/inventory/documents/${t.id}`}>{t.number ?? 'Draft transfer'}</Link>
                <span className="text-muted-foreground">{fmtDate(t.date)}</span>
                <DocStatusBadge status={t.status} />
              </li>
            ))}
          </ul>
        </Card>
      )}
      {r.notes && <Card className="mt-4 p-4 text-sm"><span className="text-muted-foreground">Notes: </span>{r.notes}</Card>}
      {deciding && <DecideDialog request={r} action={deciding} onClose={() => setDeciding(null)} />}
    </>
  );
}

function DecideDialog({ request, action, onClose }: { request: StockRequest; action: 'cancel' | 'reject'; onClose: () => void }) {
  const decide = useDecideRequest();
  const [note, setNote] = useState('');
  const sent = request.lines.some((l) => Number(l.sentQty) > 0);
  const title = action === 'reject' ? (sent ? 'Close: no more will be sent' : 'Refuse this request') : sent ? 'Close: no more is needed' : 'Withdraw this request';
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={title} description={action === 'reject' ? `${request.warehouseName} will see the reason.` : undefined}>
        <form onSubmit={(e) => { e.preventDefault(); decide.mutate({ id: request.id, action, note: note || undefined }, { onSuccess: onClose }); }}>
          <Field label="Reason" required={action === 'reject'}><Input value={note} onChange={(e) => setNote(e.target.value)} autoFocus maxLength={300} /></Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Back</Button>
            <Button type="submit" variant="destructive" loading={decide.isPending} disabled={action === 'reject' && !note.trim()}>{title.split(':')[0]}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
