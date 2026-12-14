import { GitBranch, Plus, Trash2 } from 'lucide-react';
import { useNavigate } from 'react-router';
import { Can, useCan } from '@/auth/session';
import { Badge, Button, Card, CardBody, ConfirmDialog, EmptyState, ErrorState, ListSkeleton, PageHeader } from '@/components/ui';
import { describePolicy } from '../policies/PoliciesPage';
import { useNameLookup, useRetireWorkflow, useWorkflows } from '../api';

export function WorkflowsPage() {
  const q = useWorkflows();
  const navigate = useNavigate();
  const retire = useRetireWorkflow();
  const canManage = useCan('iam.workflow:manage');
  const { userName, roleName } = useNameLookup();

  return (
    <>
      <PageHeader
        title="Approval workflows"
        description="Decide which documents need approval, when, and by whom."
        actions={<Can permission="iam.workflow:manage"><Button onClick={() => navigate('/admin/workflows/new')}><Plus /> New workflow</Button></Can>}
      />
      {q.isPending ? <Card><ListSkeleton /></Card> : q.isError ? <Card><ErrorState error={q.error} /></Card> : q.data.length === 0 ? (
        <Card><EmptyState icon={<GitBranch />} title="No workflows" description="Without a workflow, documents are posted directly." /></Card>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {q.data.map((w) => (
            <Card key={w.id}>
              <CardBody className="space-y-3">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-semibold">{w.name}</div>
                    <div className="text-xs text-muted-foreground"><code>{w.documentType}</code> · v{w.version} · priority {w.priority}</div>
                  </div>
                  {canManage && (
                    <ConfirmDialog
                      trigger={<Button variant="ghost" size="icon-sm" aria-label="Retire"><Trash2 /></Button>}
                      title={`Retire "${w.name}"?`}
                      description="New documents will no longer use it. Requests already in progress continue."
                      confirmLabel="Retire"
                      destructive
                      onConfirm={() => retire.mutateAsync(w.code)}
                    />
                  )}
                </div>
                <div className="text-sm">
                  <span className="text-muted-foreground">When: </span>
                  {w.condition ? describePolicy({ conditions: w.condition, fields: null }) : 'always'}
                  {w.allowSelfApproval && <Badge tone="warning" className="ml-2">self-approval allowed</Badge>}
                </div>
                <ol className="space-y-1.5">
                  {w.steps.map((s) => (
                    <li key={s.id} className="flex items-center gap-2 text-sm">
                      <span className="flex size-6 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-semibold text-accent-foreground">{s.seq}</span>
                      <span className="font-medium">{s.name}</span>
                      <span className="truncate text-muted-foreground">
                        · {s.approverType === 'role' ? `role ${roleName(s.approverRef)}` : userName(s.approverRef)}
                        {s.requiredApprovals > 1 && ` · ${s.requiredApprovals} approvals`}
                      </span>
                    </li>
                  ))}
                </ol>
              </CardBody>
            </Card>
          ))}
        </div>
      )}
    </>
  );
}
