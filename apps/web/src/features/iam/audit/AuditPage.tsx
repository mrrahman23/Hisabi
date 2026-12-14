import { ChevronDown, ScrollText, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useState } from 'react';
import { Badge, Button, Card, DataToolbar, EmptyState, ErrorState, Input, ListSkeleton, PageHeader } from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { cn, formatDateTime } from '@/lib/utils';
import { type AuditEntry, useAudit, useNameLookup, verifyAudit } from '../api';

export function AuditPage() {
  const [entityType, setEntityType] = useState('');
  const [entityId, setEntityId] = useState('');
  const [offset, setOffset] = useState(0);
  const q = useAudit({ entityType: entityType || undefined, entityId: entityId || undefined, offset });
  const { userName } = useNameLookup();
  const [verify, setVerify] = useState<{ state: 'idle' | 'busy' } | { state: 'done'; intact: boolean; at: string | null } | { state: 'error'; msg: string }>({ state: 'idle' });

  return (
    <>
      <PageHeader
        title="Audit log"
        description="Every change to access and approvals, chained with SHA-256 so tampering is detectable."
        actions={
          <div className="flex items-center gap-2">
            {verify.state === 'done' && (verify.intact
              ? <Badge tone="success"><ShieldCheck className="size-3" /> Intact</Badge>
              : <Badge tone="danger"><ShieldAlert className="size-3" /> Broken at #{verify.at}</Badge>)}
            {verify.state === 'error' && <Badge tone="danger">{verify.msg}</Badge>}
            <Button
              variant="outline"
              loading={verify.state === 'busy'}
              onClick={async () => {
                setVerify({ state: 'busy' });
                try {
                  const r = await verifyAudit();
                  setVerify({ state: 'done', intact: r.intact, at: r.brokenAtSeq });
                } catch (e) {
                  setVerify({ state: 'error', msg: errorMessage(e) });
                }
              }}
            ><ShieldCheck /> Verify integrity</Button>
          </div>
        }
      />
      <Card>
        <DataToolbar>
          <Input placeholder="Entity type, e.g. iam.role" value={entityType} onChange={(e) => { setEntityType(e.target.value.trim()); setOffset(0); }} className="sm:w-56" />
          <Input placeholder="Entity ID" value={entityId} onChange={(e) => { setEntityId(e.target.value.trim()); setOffset(0); }} className="sm:w-56" />
        </DataToolbar>
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : q.data.length === 0 ? (
          <EmptyState icon={<ScrollText />} title="No entries" />
        ) : (
          <>
            <ul className="divide-y">{q.data.map((e) => <AuditRow key={e.id} entry={e} actor={userName(e.actor_id)} />)}</ul>
            <div className="flex justify-between border-t p-3">
              <Button variant="outline" size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - 50))}>Newer</Button>
              <Button variant="outline" size="sm" disabled={q.data.length < 50} onClick={() => setOffset(offset + 50)}>Older</Button>
            </div>
          </>
        )}
      </Card>
    </>
  );
}

function AuditRow({ entry, actor }: { entry: AuditEntry; actor: string }) {
  const [open, setOpen] = useState(false);
  return (
    <li>
      <button onClick={() => setOpen(!open)} className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted/40 sm:px-5" aria-expanded={open}>
        <span className="w-12 shrink-0 font-mono text-xs text-muted-foreground">#{entry.seq}</span>
        <div className="min-w-0 flex-1">
          <div className="text-sm"><span className="font-medium">{entry.action}</span> <span className="text-muted-foreground">on</span> <code className="text-xs">{entry.entity_type}</code></div>
          <div className="truncate text-xs text-muted-foreground">{actor} · {formatDateTime(entry.created_at)}{entry.ip && ` · ${entry.ip}`}</div>
        </div>
        <ChevronDown className={cn('size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} />
      </button>
      {open && (
        <div className="space-y-2 bg-muted/30 px-4 pb-4 pt-1 sm:px-5">
          <Diff before={entry.before} after={entry.after} />
          <div className="break-all font-mono text-[10px] text-muted-foreground">hash {entry.hash} · request {entry.request_id}</div>
        </div>
      )}
    </li>
  );
}

/** Field-level before/after comparison for audit entries. */
function Diff({ before, after }: { before: unknown; after: unknown }) {
  const b = (before ?? {}) as Record<string, unknown>;
  const a = (after ?? {}) as Record<string, unknown>;
  const keys = [...new Set([...Object.keys(b), ...Object.keys(a)])];
  if (!keys.length) return <p className="text-xs text-muted-foreground">No details recorded.</p>;
  const show = (v: unknown) => (v === undefined ? '' : typeof v === 'string' ? v : JSON.stringify(v));
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-xs">
        <thead><tr className="text-left text-muted-foreground"><th className="py-1 pr-3 font-medium">Field</th><th className="py-1 pr-3 font-medium">Before</th><th className="py-1 font-medium">After</th></tr></thead>
        <tbody>
          {keys.map((k) => {
            const changed = show(b[k]) !== show(a[k]);
            return (
              <tr key={k} className="align-top">
                <td className="py-1 pr-3 font-medium">{k}</td>
                <td className={cn('max-w-xs break-all py-1 pr-3 font-mono', changed && before != null && 'bg-destructive/10')}>{show(b[k])}</td>
                <td className={cn('max-w-xs break-all py-1 font-mono', changed && after != null && 'bg-success/10')}>{show(a[k])}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
