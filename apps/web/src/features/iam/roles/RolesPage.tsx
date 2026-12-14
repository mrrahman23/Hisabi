import { Copy, Lock, MoreVertical, Pencil, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { useNavigate } from 'react-router';
import { Can, useCan } from '@/auth/session';
import {
  Badge, Button, Card, ConfirmDialog, DataTable, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
  EmptyState, ErrorState, ListSkeleton, PageHeader,
} from '@/components/ui';
import { type Role, useDeleteRole, useRoles } from '../api';

export function RolesPage() {
  const q = useRoles();
  const navigate = useNavigate();
  const canCreate = useCan('iam.role:create');
  const canUpdate = useCan('iam.role:update');
  const canDelete = useCan('iam.role:delete');
  const del = useDeleteRole();

  return (
    <>
      <PageHeader
        title="Roles"
        description="A role is a named set of permissions. System templates are read-only; duplicate one to customize it."
        actions={<Can permission="iam.role:create"><Button onClick={() => navigate('/admin/roles/new')}><Plus /> New role</Button></Can>}
      />
      <Card>
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
          <DataTable<Role>
            rows={q.data}
            rowKey={(r) => r.id}
            onRowClick={(r) => navigate(`/admin/roles/${r.id}`)}
            empty={<EmptyState icon={<ShieldCheck />} title="No roles" />}
            columns={[
              {
                key: 'name',
                header: 'Role',
                cell: (r) => (
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 font-medium">{r.name}{r.isSystem && <Badge tone="outline"><Lock className="size-3" /> System</Badge>}</div>
                    {r.description && <div className="truncate text-xs text-muted-foreground">{r.description}</div>}
                  </div>
                ),
              },
              { key: 'perms', header: 'Permissions', numeric: true, cell: (r) => (r.permissions.includes('*') ? 'All' : r.permissions.length) },
            ]}
            rowActions={(r) => (canCreate || (!r.isSystem && (canUpdate || canDelete))) && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="Actions"><MoreVertical /></Button></DropdownMenuTrigger>
                <DropdownMenuContent>
                  {!r.isSystem && canUpdate && <DropdownMenuItem onSelect={() => navigate(`/admin/roles/${r.id}`)}><Pencil /> Edit</DropdownMenuItem>}
                  {canCreate && <DropdownMenuItem onSelect={() => navigate(`/admin/roles/new?from=${r.id}`)}><Copy /> Duplicate</DropdownMenuItem>}
                  {!r.isSystem && canDelete && (
                    <ConfirmDialog
                      trigger={<DropdownMenuItem destructive onSelect={(e) => e.preventDefault()}><Trash2 /> Delete</DropdownMenuItem>}
                      title={`Delete role "${r.name}"?`}
                      description="Roles that are still assigned to users cannot be deleted."
                      confirmLabel="Delete"
                      destructive
                      onConfirm={() => del.mutateAsync(r.id)}
                    />
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          />
        )}
      </Card>
    </>
  );
}
