import { Check, ChevronRight, X } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router';
import { useSession } from '@/auth/session';
import { Button, Card, CardBody, CardHeader, Dialog, DialogContent, DialogFooter, ErrorState, Field, ListSkeleton, PageHeader, Textarea } from '@/components/ui';
import { formatMoney } from '@/lib/money';
import { cn, formatDateTime } from '@/lib/utils';
import { useApproval, useDecide, useNameLookup } from '../api';
import { ApprovalStatusBadge, docLabel } from './ApprovalsPage';

/** Ids and the like that workflows match on; approvers read the plain fields instead. */
const HIDDEN_KEY = /(_id|_by)$/;
/** Where each kind of document opens. */
const DOC_LINKS: Record<string, (id: string) => string> = {
  'accounting.journal': (id) => `/accounting/journals/${id}`,
};

export function ApprovalDetailPage() {
  const { id = '' } = useParams();
  const q = useApproval(id);
  const decide = useDecide(id);
  const { me } = useSession();
  const { userName, roleName } = useNameLookup(q.data?.names);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [comment, setComment] = useState('');

  if (q.isPending) return <ListSkeleton />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const r = q.data;
  const pending = r.status === 'pending';
  const actedOnCurrent = r.actions.some((a) => a.seq === r.currentSeq && a.actorId === me.user.id);
  const isRequester = r.requestedBy === me.user.id;

  return (
    <div className={cn(pending && 'pb-24 md:pb-0')}>
      <PageHeader
        title={typeof r.snapshot.title === 'string' && r.snapshot.title ? r.snapshot.title : <span className="capitalize">{docLabel(r.documentType)} <span className="font-mono text-muted-foreground">{r.documentId}</span></span>}
        description={`${docLabel(r.documentType)} · requested by ${userName(r.requestedBy)} · ${formatDateTime(r.createdAt)}`}
        actions={<ApprovalStatusBadge status={r.status} />}
      />
      <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_20rem] [&>*]:min-w-0">
        <Card>
          <CardHeader title="Document summary" />
          <CardBody>
            <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2 text-sm">
              {Object.entries(r.snapshot).filter(([k, v]) => !HIDDEN_KEY.test(k) && v !== null && v !== '').map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="capitalize text-muted-foreground">{k.replaceAll('_', ' ')}</dt>
                  <dd className="break-all font-medium tabular">{formatSnapshotValue(k, v)}</dd>
                </div>
              ))}
            </dl>
            {DOC_LINKS[r.documentType] && (
              <Link to={DOC_LINKS[r.documentType]!(r.documentId)} className="mt-4 inline-flex items-center gap-1 text-sm font-medium text-primary hover:underline">Open the document <ChevronRight className="size-4" /></Link>
            )}
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Steps" />
          <ol className="space-y-4 p-4 sm:p-5">
            {r.steps.map((s) => {
              const actions = r.actions.filter((a) => a.seq === s.seq);
              const done = r.status === 'approved' || s.seq < r.currentSeq;
              const current = pending && s.seq === r.currentSeq;
              return (
                <li key={s.id} className="flex gap-3">
                  <span className={cn(
                    'flex size-7 shrink-0 items-center justify-center rounded-full border text-xs font-semibold',
                    done && 'border-success bg-success text-white',
                    current && 'border-warning bg-warning/20',
                    r.status === 'rejected' && actions.some((a) => a.decision === 'reject') && 'border-destructive bg-destructive text-white',
                  )}>{s.seq}</span>
                  <div className="min-w-0 text-sm">
                    <div className="font-medium">{s.name}</div>
                    <div className="text-xs text-muted-foreground">
                      {s.approverType === 'role' ? `Any ${roleName(s.approverRef)}` : userName(s.approverRef)}
                      {s.requiredApprovals > 1 && ` · needs ${s.requiredApprovals}`}
                    </div>
                    {actions.map((a) => (
                      <div key={a.id} className="mt-1.5 rounded-md bg-muted/60 p-2 text-xs">
                        <span className={a.decision === 'approve' ? 'text-success' : 'text-destructive'}>{a.decision === 'approve' ? 'Approved' : 'Rejected'}</span>
                        {' '}by {userName(a.actorId)} · {formatDateTime(a.createdAt)}
                        {a.comment && <p className="mt-1 text-foreground">“{a.comment}”</p>}
                      </div>
                    ))}
                  </div>
                </li>
              );
            })}
          </ol>
        </Card>
      </div>

      {pending && !actedOnCurrent && (
        <div className="pb-safe fixed inset-x-0 bottom-16 z-30 flex gap-2 border-t bg-card p-3 md:static md:mt-4 md:justify-end md:border-0 md:bg-transparent md:p-0">
          {isRequester && <p className="hidden flex-1 self-center text-sm text-muted-foreground md:block">You requested this; another approver usually has to decide.</p>}
          <Button size="lg" variant="outline" className="flex-1 md:flex-none" onClick={() => setRejectOpen(true)}><X /> Reject</Button>
          <Button size="lg" className="flex-1 md:flex-none" loading={decide.isPending} onClick={() => decide.mutate({ decision: 'approve' })}><Check /> Approve</Button>
        </div>
      )}

      <Dialog open={rejectOpen} onOpenChange={setRejectOpen}>
        <DialogContent title="Reject request" description="The requester will see your reason.">
          <Field label="Reason" required><Textarea autoFocus value={comment} onChange={(e) => setComment(e.target.value)} rows={3} /></Field>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRejectOpen(false)}>Cancel</Button>
            <Button
              variant="destructive"
              disabled={!comment.trim()}
              loading={decide.isPending}
              onClick={async () => {
                await decide.mutateAsync({ decision: 'reject', comment: comment.trim() });
                setRejectOpen(false);
              }}
            >Reject</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

const MONEY_KEYS = /amount|total|debit|credit|balance|price|value/i;
function formatSnapshotValue(key: string, v: unknown): string {
  if (v === null || v === undefined) return '—';
  if (typeof v === 'object') return JSON.stringify(v);
  if (MONEY_KEYS.test(key) && (typeof v === 'number' || (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v)))) return formatMoney(v);
  return String(v);
}
