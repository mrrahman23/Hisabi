import { ArrowLeftRight, CheckCircle2, ExternalLink, Pencil, Printer, Send, Trash2, Undo2 } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useCan, useSession } from '@/auth/session';
import {
  Button, Card, CardBody, CardHeader, ConfirmDialog, Dialog, DialogContent, DialogFooter, ErrorState, Field, Input, ListSkeleton, PageHeader,
} from '@/components/ui';
import { formatDateTime } from '@/lib/utils';
import { type Journal, useBranchNames, useDeleteJournal, useJournal, usePostJournal, useReverseJournal } from '../api';
import { PartyLink } from '@/features/parties/PartyPicker';
import { DateInput, fmtDate, JOURNAL_TYPE_LABELS, JournalStatusBadge, money } from '../shared';

export function JournalDetailPage() {
  const { id } = useParams();
  const q = useJournal(id);
  if (q.isPending) return <Card><ListSkeleton /></Card>;
  if (q.isError) return <Card><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Card>;
  return <Detail j={q.data} />;
}

function Detail({ j }: { j: Journal }) {
  const branchName = useBranchNames();
  const others = [...new Set(j.lines.map((l) => l.branchId).filter((b): b is string => !!b && b !== j.branchId))];
  const interBranch = others.length ? others.map((b) => branchName(b)).join(', ') : null;
  const navigate = useNavigate();
  const { canOnDoc } = useSession();
  const canCreate = useCan('accounting.journal:create');
  const canPost = useCan('accounting.journal:post') && canOnDoc('accounting.journal:post', { amount: Number(j.total), date: j.date, journal_type: j.journalType, branch_id: null });
  const canReverse = useCan('accounting.journal:reverse');
  const post = usePostJournal();
  const del = useDeleteJournal();
  const [reversing, setReversing] = useState(false);

  const actions = (
    <>
      {j.status === 'draft' && canCreate && (
        <>
          <Button variant="outline" onClick={() => navigate(`/accounting/journals/${j.id}/edit`)}><Pencil /> Edit</Button>
          <ConfirmDialog
            trigger={<Button variant="outline"><Trash2 /> Delete</Button>}
            title="Delete this draft?"
            confirmLabel="Delete"
            destructive
            onConfirm={async () => { await del.mutateAsync(j.id); navigate('/accounting/journals'); }}
          />
        </>
      )}
      {j.status === 'draft' && canPost && <Button onClick={() => post.mutate(j.id)} loading={post.isPending}><Send /> Post</Button>}
      {j.status === 'posted' && canReverse && <Button variant="outline" onClick={() => setReversing(true)}><Undo2 /> Reverse</Button>}
      <Button variant="outline" onClick={() => navigate(`/accounting/journals/${j.id}/print`)}><Printer /> Print</Button>
    </>
  );

  return (
    <>
      <PageHeader
        title={<span className="flex items-center gap-3"><span className="tabular">{j.number ?? 'Draft journal'}</span><JournalStatusBadge status={j.status} /></span>}
        description={j.memo || undefined}
        actions={<div className="hidden flex-wrap gap-2 md:flex">{actions}</div>}
      />

      {j.status === 'pending_approval' && (
        <div className="mb-4 flex flex-wrap items-center gap-2 rounded-lg border border-warning/50 bg-warning/15 px-4 py-3 text-sm">
          This journal is waiting for approval. It posts automatically when approved.
          {j.approvalRequestId && <Link className="font-medium text-primary underline-offset-4 hover:underline" to={`/approvals/${j.approvalRequestId}`}>View request</Link>}
        </div>
      )}

      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <Card className="min-w-0">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="px-4 py-2.5">Account</th>
                  <th className="hidden px-4 py-2.5 sm:table-cell">Description</th>
                  <th className="px-4 py-2.5 text-right">Debit</th>
                  <th className="px-4 py-2.5 text-right">Credit</th>
                </tr>
              </thead>
              <tbody>
                {j.lines.map((l) => (
                  <tr key={l.id} className="border-b">
                    <td className="px-4 py-2.5">
                      <Link to={`/accounting/reports/ledger?accountId=${l.accountId}`} className="hover:underline">
                        <span className="tabular text-muted-foreground">{l.accountCode}</span> {l.accountName}
                      </Link>
                      {l.partyId && <div className="text-xs"><PartyLink id={l.partyId} /></div>}
                      {l.description && <div className="text-xs text-muted-foreground sm:hidden">{l.description}</div>}
                      {l.costCenterCode && <div className="text-xs text-muted-foreground">Cost centre {l.costCenterCode}</div>}
                      {interBranch && <div className="text-xs text-muted-foreground">{branchName(l.branchId)}</div>}
                    </td>
                    <td className="hidden px-4 py-2.5 text-muted-foreground sm:table-cell">{l.description}</td>
                    <td className="px-4 py-2.5 text-right tabular">{money(l.debit, { zeroAsDash: true })}</td>
                    <td className="px-4 py-2.5 text-right tabular">{money(l.credit, { zeroAsDash: true })}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="font-semibold">
                  <td className="px-4 py-3">Total</td>
                  <td className="hidden sm:table-cell" />
                  <td className="px-4 py-3 text-right tabular">{money(j.totalDebit)}</td>
                  <td className="px-4 py-3 text-right tabular">{money(j.totalCredit)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        </Card>

        <Card>
          <CardHeader title="Details" />
          <CardBody>
            <dl className="space-y-2.5 text-sm">
              <Row label="Date" value={fmtDate(j.date)} />
              {j.branchId && <Row label="Branch" value={branchName(j.branchId)} />}
              {interBranch && <Row label="Also in" value={interBranch} />}
              <Row label="Type" value={JOURNAL_TYPE_LABELS[j.journalType]} />
              <Row label="Reference" value={j.reference ?? '—'} />
              <Row label="Currency" value={j.currency} />
              <Row label="Source" value={j.sourceModule ? `${j.sourceModule}${j.sourceType ? ` · ${j.sourceType}` : ''}` : 'Manual entry'} />
              {j.externalId && <Row label="External id" value={<span className="break-all">{j.externalSystem}: {j.externalId}</span>} />}
              <Row label="Created" value={formatDateTime(j.createdAt)} />
              {j.postedAt && <Row label="Posted" value={formatDateTime(j.postedAt)} />}
              {j.reversalOf && <Row label="Reverses" value={<Link className="text-primary hover:underline" to={`/accounting/journals/${j.reversalOf}`}><ArrowLeftRight className="mr-1 inline size-3.5" />original</Link>} />}
              {j.reversedBy && <Row label="Reversed by" value={<Link className="text-primary hover:underline" to={`/accounting/journals/${j.reversedBy}`}><ExternalLink className="mr-1 inline size-3.5" />reversal</Link>} />}
            </dl>
            {j.status === 'posted' && (
              <p className="mt-4 flex gap-2 rounded-md bg-muted px-3 py-2 text-xs text-muted-foreground">
                <CheckCircle2 className="size-4 shrink-0 text-success" /> Posted journals cannot be changed. Reverse it and enter a new one to correct it.
              </p>
            )}
          </CardBody>
        </Card>
      </div>

      <div className="fixed inset-x-0 bottom-16 z-20 flex flex-wrap justify-end gap-2 border-t bg-background/95 p-3 backdrop-blur empty:hidden md:hidden">{actions}</div>
      <div className="h-20 md:hidden" />

      {reversing && <ReverseDialog j={j} onClose={() => setReversing(false)} />}
    </>
  );
}

const Row = ({ label, value }: { label: string; value: React.ReactNode }) => (
  <div className="flex justify-between gap-3"><dt className="text-muted-foreground">{label}</dt><dd className="min-w-0 text-right">{value}</dd></div>
);

function ReverseDialog({ j, onClose }: { j: Journal; onClose: () => void }) {
  const navigate = useNavigate();
  const reverse = useReverseJournal();
  const [date, setDate] = useState<string>();
  const [memo, setMemo] = useState('');
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Reverse ${j.number}`} description="Posts an equal and opposite journal. The original stays in the books, marked as reversed.">
        <div className="space-y-4">
          <Field label="Reversal date" hint="Leave empty for today. Must be in an open period."><DateInput value={date} onChange={(v) => setDate(v || undefined)} className="sm:w-full" /></Field>
          <Field label="Reason"><Input value={memo} onChange={(e) => setMemo(e.target.value)} placeholder={`Reversal of ${j.number}`} maxLength={500} /></Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button
            variant="destructive"
            loading={reverse.isPending}
            onClick={async () => {
              const r = await reverse.mutateAsync({ id: j.id, date, memo: memo || undefined });
              onClose();
              navigate(`/accounting/journals/${r.id}`);
            }}
          >
            Reverse journal
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
