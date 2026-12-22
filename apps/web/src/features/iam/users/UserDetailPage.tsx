import { Ban, CheckCircle2, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useParams } from 'react-router';
import { Controller } from 'react-hook-form';
import { CreateAssignmentInput, UpdateUserInput } from '@erp/iam-contracts';
import { Can, useCan, useSession } from '@/auth/session';
import {
  Badge, Button, Card, CardBody, CardHeader, ConfirmDialog, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Field, Input,
  ListSkeleton, PageHeader, Select, TabsContent, TabsList, TabsRoot, TabsTrigger, useZodForm,
} from '@/components/ui';
import { formatDate } from '@/lib/utils';
import { useAddAssignment, useCatalog, useRemoveAssignment, useRoles, useUpdateUser, useUser, useUserAccess } from '../api';
import { StatusBadge } from './UsersPage';
import { type ScopeType, scopeName, scopeOptions, useOrgTree } from '@/features/org/api';

export function UserDetailPage() {
  const { id = '' } = useParams();
  const q = useUser(id);
  const [tab, setTab] = useState('roles');
  if (q.isPending) return <ListSkeleton />;
  if (q.isError) return <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  const u = q.data;

  return (
    <>
      <PageHeader
        title={<span className="flex items-center gap-2">{u.displayName} <StatusBadge status={u.status} /></span>}
        description={`${u.email} · ${u.kind === 'service' ? 'Integration' : 'Person'}`}
        actions={<Can permission="iam.user:update"><StatusAction id={u.id} status={u.status} /></Can>}
      />
      <TabsRoot value={tab} onValueChange={setTab}>
        <TabsList className="mb-4">
          <TabsTrigger value="roles">Roles</TabsTrigger>
          <TabsTrigger value="access">Effective access</TabsTrigger>
          <TabsTrigger value="profile">Profile</TabsTrigger>
        </TabsList>
        <TabsContent value="roles"><AssignmentsCard userId={u.id} assignments={u.assignments} /></TabsContent>
        <TabsContent value="access"><AccessCard userId={u.id} active={tab === 'access'} /></TabsContent>
        <TabsContent value="profile"><ProfileCard id={u.id} displayName={u.displayName} locale={u.locale} subject={u.idpSubject} createdAt={u.createdAt} /></TabsContent>
      </TabsRoot>
    </>
  );
}

function StatusAction({ id, status }: { id: string; status: 'active' | 'suspended' }) {
  const update = useUpdateUser(id);
  const { me } = useSession();
  if (id === me.user.id) return null;
  return status === 'active' ? (
    <ConfirmDialog
      trigger={<Button variant="outline"><Ban /> Suspend</Button>}
      title="Suspend this user?"
      description="They will be signed out of the API immediately and cannot sign in until reactivated."
      confirmLabel="Suspend"
      destructive
      onConfirm={() => update.mutateAsync({ status: 'suspended' })}
    />
  ) : (
    <Button variant="outline" loading={update.isPending} onClick={() => update.mutate({ status: 'active' })}><CheckCircle2 /> Reactivate</Button>
  );
}

const SCOPES = [
  { value: 'tenant', label: 'Whole organization' },
  { value: 'company', label: 'One company' },
  { value: 'branch', label: 'One branch' },
  { value: 'location', label: 'One location / warehouse' },
];
const scopeLabel = (t: string) => SCOPES.find((s) => s.value === t)?.label ?? t;

function AssignmentsCard({ userId, assignments }: { userId: string; assignments: { id: string; roleName: string; scopeType: string; scopeId: string | null; validFrom: string | null; validTo: string | null }[] }) {
  const remove = useRemoveAssignment(userId);
  const canManage = useCan('iam.assignment:manage');
  const tree = useOrgTree();
  return (
    <Card>
      <CardHeader
        title="Role assignments"
        description="A role can be given for the whole organization or for one company, branch or location."
        actions={canManage && <AssignRoleDialog userId={userId} />}
      />
      {assignments.length === 0 ? (
        <EmptyState icon={<ShieldCheck />} title="No roles" description="This user can sign in but cannot do anything yet." />
      ) : (
        <ul className="divide-y">
          {assignments.map((a) => (
            <li key={a.id} className="flex items-center gap-3 px-4 py-3 sm:px-5">
              <div className="min-w-0 flex-1">
                <div className="font-medium">{a.roleName}</div>
                <div className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                  <span>{a.scopeType === 'tenant' ? scopeLabel(a.scopeType) : <>At {scopeName(tree.data, a.scopeId ?? '') ?? <span className="font-mono">{a.scopeId?.slice(0, 8)}…</span>}</>}</span>
                  {(a.validFrom || a.validTo) && <span>{formatDate(a.validFrom)} → {formatDate(a.validTo)}</span>}
                </div>
              </div>
              {canManage && (
                <ConfirmDialog
                  trigger={<Button variant="ghost" size="icon-sm" aria-label={`Remove ${a.roleName}`}><Trash2 /></Button>}
                  title={`Remove ${a.roleName}?`}
                  confirmLabel="Remove"
                  destructive
                  onConfirm={() => remove.mutateAsync(a.id)}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function AssignRoleDialog({ userId }: { userId: string }) {
  const [open, setOpen] = useState(false);
  const roles = useRoles();
  const add = useAddAssignment(userId);
  const { register, control, handleSubmit, watch, formState: { errors }, reset } = useZodForm(CreateAssignmentInput, {
    defaultValues: { scopeType: 'tenant', roleId: '' },
  });
  const scopeType = watch('scopeType');
  const tree = useOrgTree();
  return (
    <Dialog open={open} onOpenChange={(o) => { setOpen(o); if (!o) reset(); }}>
      <Button size="sm" onClick={() => setOpen(true)}><Plus /> Assign role</Button>
      <DialogContent title="Assign role">
        <form
          className="space-y-4"
          onSubmit={handleSubmit(async (v) => {
            await add.mutateAsync(v);
            setOpen(false);
            reset();
          })}
        >
          <Field label="Role" error={errors.roleId?.message} required>
            <Controller control={control} name="roleId" render={({ field }) => (
              <Select
                value={field.value}
                onValueChange={field.onChange}
                placeholder={roles.isPending ? 'Loading…' : 'Choose a role'}
                options={(roles.data ?? []).map((r) => ({ value: r.id, label: r.name, hint: r.description || undefined }))}
              />
            )} />
          </Field>
          <Field label="Where" error={errors.scopeType?.message}>
            <Controller control={control} name="scopeType" render={({ field }) => <Select value={field.value} onValueChange={field.onChange} options={SCOPES} />} />
          </Field>
          {scopeType !== 'tenant' && (
            <Field label={scopeLabel(scopeType ?? '')} error={errors.scopeId?.message} required
              hint={tree.data ? 'The role works only for documents and stock in this place.' : 'You need access to Organization to pick from a list; paste the ID instead.'}>
              {tree.data ? (
                <Controller control={control} name="scopeId" render={({ field }) => (
                  <Select value={field.value ?? ''} onValueChange={field.onChange} placeholder="Choose…" options={scopeOptions(tree.data, scopeType as ScopeType)} />
                )} />
              ) : <Input {...register('scopeId')} placeholder="UUID" className="font-mono" />}
            </Field>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Valid from" error={errors.validFrom?.message}><Input type="date" {...register('validFrom', { setValueAs: (v) => v || null })} /></Field>
            <Field label="Valid until" error={errors.validTo?.message}><Input type="date" {...register('validTo', { setValueAs: (v) => v || null })} /></Field>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button type="submit" loading={add.isPending}>Assign</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function AccessCard({ userId, active }: { userId: string; active: boolean }) {
  const q = useUserAccess(userId, active);
  const catalog = useCatalog();
  if (q.isPending || catalog.isPending) return <Card><ListSkeleton /></Card>;
  if (q.isError) return <Card><ErrorState error={q.error} /></Card>;
  const granted = new Set(q.data.permissions);
  const modules = Object.entries(catalog.data?.modules ?? {});
  const denyRules = (q.data.rules as unknown[]).filter((r) => Array.isArray(r) && r.length > 0).length;
  return (
    <Card>
      <CardHeader title="Effective access" description="What this user can actually do after roles, scopes and policies. Conditions (branch, amount, dates) still apply per document." />
      <CardBody className="space-y-5">
        {granted.size === 0 && <EmptyState title="No permissions" />}
        {modules.map(([module, perms]) => {
          const have = perms.filter((p) => granted.has(p.key));
          if (!have.length) return null;
          return (
            <section key={module}>
              <h3 className="mb-2 text-sm font-semibold capitalize">{module} <span className="font-normal text-muted-foreground">· {have.length}/{perms.length}</span></h3>
              <div className="flex flex-wrap gap-1.5">
                {have.map((p) => <Badge key={p.key} tone={p.sensitive ? 'warning' : 'primary'} title={p.description}>{p.key.split('.')[1]}</Badge>)}
              </div>
            </section>
          );
        })}
        <p className="text-xs text-muted-foreground">{denyRules} access rule(s) evaluated.</p>
      </CardBody>
    </Card>
  );
}

function ProfileCard({ id, displayName, locale, subject, createdAt }: { id: string; displayName: string; locale: string; subject: string; createdAt: string }) {
  const update = useUpdateUser(id);
  const canEdit = useCan('iam.user:update');
  const { register, control, handleSubmit, formState: { errors, isDirty } } = useZodForm(UpdateUserInput, { defaultValues: { displayName, locale } });
  return (
    <Card>
      <CardHeader title="Profile" />
      <CardBody>
        <form className="grid max-w-lg gap-4" onSubmit={handleSubmit((v) => update.mutate(v))}>
          <Field label="Full name" error={errors.displayName?.message}><Input {...register('displayName')} disabled={!canEdit} /></Field>
          <Field label="Language" error={errors.locale?.message}>
            <Controller control={control} name="locale" render={({ field }) => (
              <Select value={field.value} onValueChange={field.onChange} disabled={!canEdit} options={[{ value: 'en', label: 'English' }, { value: 'bn', label: 'বাংলা' }]} />
            )} />
          </Field>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-muted-foreground">Sign-in ID</dt><dd className="font-mono">{subject}</dd>
            <dt className="text-muted-foreground">Added</dt><dd>{formatDate(createdAt)}</dd>
          </dl>
          {canEdit && <div><Button type="submit" disabled={!isDirty} loading={update.isPending}>Save</Button></div>}
        </form>
      </CardBody>
    </Card>
  );
}
