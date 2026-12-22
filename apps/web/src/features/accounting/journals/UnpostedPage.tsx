import { CheckCircle2, RefreshCw } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import type { UnpostedStatus } from '@erp/accounting-contracts';
import { useCan } from '@/auth/session';
import {
  Badge, Button, Card, DataTable, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Field, Input, ListSkeleton, PageHeader, Select,
} from '@/components/ui';
import { type UnpostedRow, useDismissUnposted, useRetryAllUnposted, useRetryUnposted, useUnposted } from '../api';

const STATUS: { value: UnpostedStatus; label: string }[] = [
  { value: 'open', label: 'Waiting' },
  { value: 'posted', label: 'Booked later' },
  { value: 'dismissed', label: 'Dismissed' },
];

/**
 * Stock documents that could not be booked when they were posted: an account that is inactive,
 * a closed period, stock moved between companies. Fix the cause, then book them again.
 */
export function UnpostedPage() {
  const [status, setStatus] = useState<UnpostedStatus>('open');
  const q = useUnposted({ status, limit: 200 });
  const canPost = useCan('accounting.journal:post');
  const retry = useRetryUnposted();
  const retryAll = useRetryAllUnposted();
  const [dismissing, setDismissing] = useState<UnpostedRow | null>(null);
  const open = status === 'open';
  return (
    <>
      <PageHeader
        title="Unposted stock documents"
        description="Stock documents are booked to the ledger as they are posted. These could not be booked; fix what the message says (Item accounts, periods, accounts), then book them again."
        actions={open && canPost && (q.data?.total ?? 0) > 0 && <Button onClick={() => retryAll.mutate()} loading={retryAll.isPending}><RefreshCw /> Book all again</Button>}
      />
      <Card>
        <div className="flex flex-wrap items-center gap-2 border-b p-3">
          <Select value={status} onValueChange={(v) => setStatus(v as UnpostedStatus)} options={STATUS} className="w-44" aria-label="Status" />
          <span className="text-sm text-muted-foreground">{q.data ? `${q.data.total} document${q.data.total === 1 ? '' : 's'}` : ''}</span>
          <Link to="/accounting/settings/item-accounts" className="ml-auto text-sm font-medium text-primary underline-offset-4 hover:underline">Item accounts</Link>
        </div>
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
          <DataTable
            rows={q.data.items}
            rowKey={(r) => r.id}
            empty={<EmptyState icon={<CheckCircle2 />} title={open ? 'Everything is booked' : 'Nothing here'} description={open ? 'Every stock document has its journal.' : undefined} />}
            columns={[
              { key: 'doc', header: 'Document', cell: (r) => (
                <div className="min-w-0">
                  <Link to={`/inventory/documents/${r.documentId}`} className="font-medium hover:underline" onClick={(e) => e.stopPropagation()}>{r.what}</Link>
                  <div className="text-xs text-muted-foreground">{r.documentDate ?? ''}{r.attempts > 1 ? ` · tried ${r.attempts} times` : ''}</div>
                </div>
              ) },
              { key: 'why', header: open ? 'Why it was not booked' : 'Last message', cell: (r) => <span className={open ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>{r.error}</span> },
              ...(open ? [] : [{ key: 'res', header: 'Outcome', cell: (r: UnpostedRow) => r.status === 'posted'
                ? (r.journalId ? <Link to={`/accounting/journals/${r.journalId}`} className="text-sm hover:underline">Journal</Link> : <Badge tone="outline">Nothing to book</Badge>)
                : <span className="text-sm">{r.note}</span> }]),
              ...(open && canPost ? [{ key: 'act', header: '', cell: (r: UnpostedRow) => (
                <div className="flex justify-end gap-1">
                  <Button size="sm" variant="outline" loading={retry.isPending && retry.variables === r.id}
                    onClick={() => retry.mutate(r.id, { onSuccess: (x) => (x.ok ? toast.success(`${r.documentNumber ?? 'Document'} booked`) : toast.error(x.error ?? 'Still not booked')) })}>
                    <RefreshCw /> Book again
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setDismissing(r)}>Dismiss</Button>
                </div>
              ) }] : []),
            ]}
          />
        )}
      </Card>
      {dismissing && <DismissDialog row={dismissing} onClose={() => setDismissing(null)} />}
    </>
  );
}

function DismissDialog({ row, onClose }: { row: UnpostedRow; onClose: () => void }) {
  const dismiss = useDismissUnposted();
  const [note, setNote] = useState('');
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Dismiss ${row.documentNumber ?? 'document'}`} description="It will not be booked. Use this when the entry was made by hand instead.">
        <Field label="Why" required><Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Booked by hand in JV-2026-000120" autoFocus /></Field>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="destructive" disabled={!note.trim()} loading={dismiss.isPending} onClick={() => dismiss.mutate({ id: row.id, note: note.trim() }, { onSuccess: onClose })}>Dismiss</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
