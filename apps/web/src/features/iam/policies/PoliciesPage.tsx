import { Plus, ShieldAlert, ShieldCheck, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { CreatePolicyInput } from '@erp/iam-contracts';
import { Can, useCan } from '@/auth/session';
import {
  Badge, Button, Card, ConfirmDialog, DataTable, DataToolbar, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Field, Input,
  ListSkeleton, PageHeader, Select, Textarea,
} from '@/components/ui';
import { type Policy, useCatalog, useCreatePolicy, useDeletePolicy, useNameLookup, usePolicies } from '../api';

export function PoliciesPage() {
  const [subjectType, setSubjectType] = useState<'all' | 'user' | 'role'>('all');
  const q = usePolicies(subjectType === 'all' ? {} : { subjectType });
  const del = useDeletePolicy();
  const canManage = useCan('iam.policy:manage');
  const { userName, roleName } = useNameLookup();

  return (
    <>
      <PageHeader
        title="Access policies"
        description="Fine-tune roles: deny rules always win (limits, date windows, hidden fields); allow rules add a conditional grant."
        actions={<Can permission="iam.policy:manage"><CreatePolicyDialog /></Can>}
      />
      <Card>
        <DataToolbar>
          <Select
            value={subjectType}
            onValueChange={(v) => setSubjectType(v as typeof subjectType)}
            className="w-44"
            options={[{ value: 'all', label: 'All subjects' }, { value: 'user', label: 'Users' }, { value: 'role', label: 'Roles' }]}
          />
        </DataToolbar>
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : (
          <DataTable<Policy>
            rows={q.data}
            rowKey={(p) => p.id}
            empty={<EmptyState icon={<ShieldCheck />} title="No policies" description="Roles alone decide access. Add a policy for limits such as a maximum amount or a backdate window." />}
            columns={[
              {
                key: 'rule',
                header: 'Rule',
                cell: (p) => (
                  <div className="min-w-0">
                    <div className="flex items-center gap-2">
                      {p.effect === 'deny' ? <Badge tone="danger">Deny</Badge> : <Badge tone="success">Allow</Badge>}
                      <code className="text-sm">{p.permission}</code>
                    </div>
                    <div className="mt-0.5 text-xs text-muted-foreground">{describePolicy(p) || p.description}</div>
                  </div>
                ),
              },
              { key: 'subject', header: 'Applies to', cell: (p) => (p.subjectType === 'user' ? `User · ${userName(p.subjectId)}` : `Role · ${roleName(p.subjectId)}`) },
              { key: 'desc', header: 'Note', hideOnMobile: true, cell: (p) => <span className="text-muted-foreground">{p.description || '—'}</span> },
            ]}
            rowActions={(p) => canManage && (
              <ConfirmDialog
                trigger={<Button variant="ghost" size="icon-sm" aria-label="Delete policy"><Trash2 /></Button>}
                title="Delete this policy?"
                confirmLabel="Delete"
                destructive
                onConfirm={() => del.mutateAsync(p.id)}
              />
            )}
          />
        )}
      </Card>
    </>
  );
}

/** Plain-language summary of common condition shapes. */
export function describePolicy(p: Pick<Policy, 'conditions' | 'fields'>): string {
  const parts: string[] = [];
  if (p.fields?.length) parts.push(`fields: ${p.fields.join(', ')}`);
  for (const [field, cond] of Object.entries(p.conditions ?? {})) {
    if (cond && typeof cond === 'object') {
      for (const [op, v] of Object.entries(cond as Record<string, unknown>)) {
        const sym = { $gt: '>', $gte: '≥', $lt: '<', $lte: '≤', $eq: '=', $ne: '≠', $in: 'in', $nin: 'not in' }[op] ?? op;
        const val = typeof v === 'string' && v.startsWith('$today') ? v.replace('$today', 'today') : JSON.stringify(v);
        parts.push(`${field} ${sym} ${val}`);
      }
    } else parts.push(`${field} = ${JSON.stringify(cond)}`);
  }
  return parts.join(' · ');
}

type Preset = 'none' | 'amount' | 'backdate' | 'fields' | 'json';

function CreatePolicyDialog() {
  const [open, setOpen] = useState(false);
  const create = useCreatePolicy();
  const catalog = useCatalog();
  const { users, roles } = useNameLookup();
  const [subjectType, setSubjectType] = useState<'user' | 'role'>('role');
  const [subjectId, setSubjectId] = useState('');
  const [effect, setEffect] = useState<'allow' | 'deny'>('deny');
  const [permission, setPermission] = useState('');
  const [preset, setPreset] = useState<Preset>('amount');
  const [amountField, setAmountField] = useState('amount');
  const [amount, setAmount] = useState('');
  const [days, setDays] = useState('3');
  const [fields, setFields] = useState('cost_price');
  const [json, setJson] = useState('{\n  \n}');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);

  const keys = useMemo(() => Object.values(catalog.data?.modules ?? {}).flat().map((p) => p.key), [catalog.data]);

  const build = (): unknown => {
    const base = { subjectType, subjectId, effect, permission: permission.trim(), description };
    switch (preset) {
      case 'amount': return { ...base, conditions: { [amountField]: { $gt: Number(amount) } } };
      case 'backdate': return { ...base, conditions: { date: { $lt: `$today-${Number(days)}d` } } };
      case 'fields': return { ...base, fields: fields.split(',').map((f) => f.trim()).filter(Boolean) };
      case 'json': {
        try { return { ...base, conditions: JSON.parse(json) as unknown }; } catch { throw new Error('Conditions are not valid JSON'); }
      }
      default: return base;
    }
  };

  const submit = async () => {
    setError(null);
    let input: unknown;
    try { input = build(); } catch (e) { setError((e as Error).message); return; }
    const parsed = CreatePolicyInput.safeParse(input);
    if (!parsed.success) {
      setError(parsed.error.issues.map((i) => `${i.path.join('.') || 'value'}: ${i.message}`).join('; '));
      return;
    }
    await create.mutateAsync(parsed.data);
    setOpen(false);
  };

  const presetHelp: Record<Preset, string> = {
    none: 'Applies always.',
    amount: effect === 'deny' ? 'Blocks documents above this amount; above it they need someone else.' : 'Grants only up to this amount.',
    backdate: 'Blocks documents dated more than N days before today (in your time zone).',
    fields: 'Hides these fields, e.g. cost price for cashiers.',
    json: 'Mongo-style conditions. Allowed operators: $eq $ne $in $nin $lt $lte $gt $gte $exists $and $or. Placeholders: $user.id, $today, $today-7d.',
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <Button onClick={() => setOpen(true)}><Plus /> New policy</Button>
      <DialogContent title="New access policy" wide>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Applies to">
            <Select value={subjectType} onValueChange={(v) => { setSubjectType(v as 'user' | 'role'); setSubjectId(''); }} options={[{ value: 'role', label: 'Everyone with a role' }, { value: 'user', label: 'One user' }]} />
          </Field>
          <Field label={subjectType === 'role' ? 'Role' : 'User'} required>
            <Select
              value={subjectId}
              onValueChange={setSubjectId}
              placeholder="Choose…"
              options={subjectType === 'role' ? roles.map((r) => ({ value: r.id, label: r.name })) : users.map((u) => ({ value: u.id, label: u.displayName, hint: u.email }))}
            />
          </Field>
          <Field label="Effect">
            <Select value={effect} onValueChange={(v) => setEffect(v as 'allow' | 'deny')} options={[
              { value: 'deny', label: 'Deny (restrict)', hint: 'Always overrides role grants' },
              { value: 'allow', label: 'Allow (extra grant)', hint: 'Only what you hold yourself' },
            ]} />
          </Field>
          <Field label="Permission or pattern" hint="e.g. accounting.journal:post or iam.*" required>
            <Input list="perm-keys" value={permission} onChange={(e) => setPermission(e.target.value)} className="font-mono" autoCapitalize="off" />
          </Field>
          <datalist id="perm-keys">{keys.map((k) => <option key={k} value={k} />)}</datalist>
        </div>

        <Field label="Condition" hint={presetHelp[preset]}>
          <Select value={preset} onValueChange={(v) => setPreset(v as Preset)} options={[
            { value: 'amount', label: 'Amount limit' },
            { value: 'backdate', label: 'Backdate window' },
            { value: 'fields', label: 'Hide fields' },
            { value: 'none', label: 'No condition' },
            { value: 'json', label: 'Advanced (JSON)' },
          ]} />
        </Field>
        {preset === 'amount' && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Field"><Input value={amountField} onChange={(e) => setAmountField(e.target.value)} className="font-mono" /></Field>
            <Field label="Greater than" required><Input inputMode="decimal" type="number" min="0" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          </div>
        )}
        {preset === 'backdate' && <Field label="Days back allowed"><Input type="number" min="0" max="3650" value={days} onChange={(e) => setDays(e.target.value)} /></Field>}
        {preset === 'fields' && <Field label="Fields (comma-separated)"><Input value={fields} onChange={(e) => setFields(e.target.value)} className="font-mono" /></Field>}
        {preset === 'json' && <Field label="Conditions JSON"><Textarea rows={5} value={json} onChange={(e) => setJson(e.target.value)} className="font-mono text-xs" /></Field>}
        <Field label="Note"><Input value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Why this rule exists" /></Field>

        {error && <p role="alert" className="flex items-start gap-2 text-sm text-destructive"><ShieldAlert className="mt-0.5 size-4 shrink-0" />{error}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
          <Button onClick={() => void submit()} loading={create.isPending}>Create policy</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
