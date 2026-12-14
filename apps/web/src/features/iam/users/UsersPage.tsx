import { Plus, UserRound } from 'lucide-react';
import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router';
import { Controller } from 'react-hook-form';
import { CreateUserInput } from '@erp/iam-contracts';
import { Can } from '@/auth/session';
import {
  Badge, Button, Card, DataTable, DataToolbar, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Field, Input,
  ListSkeleton, PageHeader, Select, useZodForm,
} from '@/components/ui';
import { type User, useCreateUser, useUsers } from '../api';

export function UsersPage() {
  const [search, setSearch] = useState('');
  const onSearch = useCallback((v: string) => setSearch(v), []);
  const q = useUsers(search || undefined);
  const navigate = useNavigate();

  return (
    <>
      <PageHeader
        title="Users"
        description="People and integrations that can sign in to this organization."
        actions={<Can permission="iam.user:create"><CreateUserDialog /></Can>}
      />
      <Card>
        <DataToolbar onSearch={onSearch} placeholder="Search by name or email" />
        {q.isPending ? (
          <ListSkeleton />
        ) : q.isError ? (
          <ErrorState error={q.error} onRetry={() => void q.refetch()} />
        ) : (
          <DataTable<User>
            rows={q.data}
            rowKey={(u) => u.id}
            onRowClick={(u) => navigate(`/admin/users/${u.id}`)}
            empty={<EmptyState icon={<UserRound />} title={search ? 'No users match' : 'No users yet'} />}
            columns={[
              {
                key: 'name',
                header: 'Name',
                cell: (u) => (
                  <div className="flex items-center gap-3">
                    <span className="hidden size-8 shrink-0 items-center justify-center rounded-full bg-accent text-xs font-semibold text-accent-foreground md:flex">
                      {u.displayName.split(/\s+/).map((w) => w[0]).join('').slice(0, 2).toUpperCase()}
                    </span>
                    <div className="min-w-0">
                      <div className="truncate font-medium">{u.displayName}</div>
                      <div className="truncate text-xs text-muted-foreground">{u.email}</div>
                    </div>
                  </div>
                ),
              },
              { key: 'kind', header: 'Type', cell: (u) => (u.kind === 'service' ? <Badge tone="outline">Integration</Badge> : 'Person') },
              { key: 'status', header: 'Status', cell: (u) => <StatusBadge status={u.status} /> },
            ]}
          />
        )}
      </Card>
    </>
  );
}

export const StatusBadge = ({ status }: { status: User['status'] }) =>
  status === 'active' ? <Badge tone="success">Active</Badge> : <Badge tone="danger">Suspended</Badge>;

function CreateUserDialog() {
  const [open, setOpen] = useState(false);
  const create = useCreateUser();
  const navigate = useNavigate();
  const form = useZodForm(CreateUserInput, { defaultValues: { kind: 'human', locale: 'en', idpSubject: '', email: '', displayName: '' } });
  const { register, handleSubmit, formState: { errors }, control, reset } = form;

  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) reset(); }}>
      <Button onClick={() => setOpen(true)}><Plus /> Add user</Button>
      <DialogContent title="Add user" description="Link an account from your sign-in provider to this organization. Then assign roles.">
        <form
          className="space-y-4"
          onSubmit={handleSubmit(async (v) => {
            const u = await create.mutateAsync(v);
            setOpen(false);
            reset();
            navigate(`/admin/users/${u.id}`);
          })}
        >
          <Field label="Full name" error={errors.displayName?.message} required><Input {...register('displayName')} autoFocus /></Field>
          <Field label="Email" error={errors.email?.message} required><Input type="email" inputMode="email" {...register('email')} /></Field>
          <Field label="Sign-in account ID" error={errors.idpSubject?.message} hint="The user's subject ID from Zitadel/Keycloak (for dev: dev-…)." required>
            <Input {...register('idpSubject')} autoCapitalize="off" autoCorrect="off" />
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Type" error={errors.kind?.message}>
              <Controller control={control} name="kind" render={({ field }) => (
                <Select value={field.value} onValueChange={field.onChange} options={[{ value: 'human', label: 'Person' }, { value: 'service', label: 'Integration' }]} />
              )} />
            </Field>
            <Field label="Language" error={errors.locale?.message}>
              <Controller control={control} name="locale" render={({ field }) => (
                <Select value={field.value} onValueChange={field.onChange} options={[{ value: 'en', label: 'English' }, { value: 'bn', label: 'বাংলা' }]} />
              )} />
            </Field>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" loading={create.isPending}>Add user</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
