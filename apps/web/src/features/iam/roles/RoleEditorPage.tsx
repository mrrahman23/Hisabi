import { Lock } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import { CreateRoleInput } from '@erp/iam-contracts';
import { useCan } from '@/auth/session';
import { Button, Card, CardBody, CardHeader, ErrorState, Field, Input, ListSkeleton, PageHeader, Textarea, useZodForm } from '@/components/ui';
import { cn } from '@/lib/utils';
import { useCatalog, useCreateRole, useRole, useUpdateRole } from '../api';
import { PermissionMatrix } from './permission-matrix';

const Meta = CreateRoleInput.pick({ name: true, description: true });

export function RoleEditorPage() {
  const { id } = useParams();
  const [params] = useSearchParams();
  const fromId = params.get('from') ?? undefined;
  const isNew = !id;
  const source = useRole(id ?? fromId);
  const catalog = useCatalog();
  const navigate = useNavigate();
  const create = useCreateRole();
  const update = useUpdateRole(id ?? '');
  const canWrite = useCan(isNew ? 'iam.role:create' : 'iam.role:update');
  const [permissions, setPermissions] = useState<string[]>([]);
  const [dirtyPerms, setDirtyPerms] = useState(false);

  const form = useZodForm(Meta, { defaultValues: { name: '', description: '' } });
  useEffect(() => {
    if (!source.data) return;
    form.reset({ name: isNew ? `${source.data.name} (copy)` : source.data.name, description: source.data.description });
    setPermissions(source.data.permissions);
    setDirtyPerms(false);
  }, [source.data, isNew]);

  if ((id || fromId) && source.isPending) return <ListSkeleton />;
  if (source.isError) return <ErrorState error={source.error} />;
  if (catalog.isError) return <ErrorState error={catalog.error} />;

  const readOnly = !canWrite || (!isNew && !!source.data?.isSystem);
  const { register, handleSubmit, formState: { errors, isDirty } } = form;

  const save = handleSubmit(async (v) => {
    if (isNew) {
      const r = await create.mutateAsync({ ...v, permissions });
      navigate(`/admin/roles/${r.id}`, { replace: true });
    } else {
      await update.mutateAsync({ ...v, permissions });
      setDirtyPerms(false);
      form.reset(v);
    }
  });

  return (
    <>
      <PageHeader
        title={isNew ? 'New role' : source.data?.name}
        description={readOnly && source.data?.isSystem ? 'System template: read-only.' : 'Choose what people with this role can do.'}
        actions={
          readOnly ? (
            source.data?.isSystem && <DuplicateButton id={source.data.id} navigate={navigate} />
          ) : (
            <Button className="hidden md:inline-flex" onClick={() => void save()} loading={create.isPending || update.isPending} disabled={!isNew && !isDirty && !dirtyPerms}>
              {isNew ? 'Create role' : 'Save changes'}
            </Button>
          )
        }
      />
      {readOnly && source.data?.isSystem && (
        <div className="mb-4 flex items-center gap-2 rounded-lg border bg-muted/40 p-3 text-sm"><Lock className="size-4" /> System roles are maintained by the application and update automatically when modules change.</div>
      )}
      <div className={cn('grid gap-4 [&>*]:min-w-0', !readOnly && 'pb-20 md:pb-0')}>
        <Card>
          <CardBody className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" error={errors.name?.message} required><Input {...register('name')} disabled={readOnly} /></Field>
            <Field label="Description" error={errors.description?.message}><Textarea rows={1} {...register('description')} disabled={readOnly} /></Field>
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Permissions" description="Wildcards also grant permissions that future modules add. You can only grant what you hold yourself." />
          <CardBody>
            {catalog.isPending ? <ListSkeleton /> : (
              <PermissionMatrix
                catalog={catalog.data}
                value={permissions}
                readOnly={readOnly}
                onChange={(p) => { setPermissions(p); setDirtyPerms(true); }}
              />
            )}
          </CardBody>
        </Card>
      </div>
      {!readOnly && (
        <div className="pb-safe fixed inset-x-0 bottom-16 z-30 border-t bg-card p-3 md:hidden">
          <Button className="w-full" size="lg" onClick={() => void save()} loading={create.isPending || update.isPending}>
            {isNew ? 'Create role' : 'Save changes'}
          </Button>
        </div>
      )}
    </>
  );
}

function DuplicateButton({ id, navigate }: { id: string; navigate: ReturnType<typeof useNavigate> }) {
  const can = useCan('iam.role:create');
  return can ? <Button variant="outline" onClick={() => navigate(`/admin/roles/new?from=${id}`)}>Duplicate to customize</Button> : null;
}
