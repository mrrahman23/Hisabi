import { ArrowDown, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { CreateWorkflowInput } from '@erp/iam-contracts';
import { Button, Card, CardBody, CardHeader, Field, Input, PageHeader, Select, Switch, Textarea } from '@/components/ui';
import { useCreateWorkflow, useNameLookup } from '../api';

interface StepDraft { name: string; approverType: 'role' | 'user'; approverRef: string; requiredApprovals: number }
const blankStep = (n: number): StepDraft => ({ name: `Step ${n}`, approverType: 'role', approverRef: '', requiredApprovals: 1 });

export function WorkflowBuilderPage() {
  const navigate = useNavigate();
  const create = useCreateWorkflow();
  const { users, roles } = useNameLookup();
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [documentType, setDocumentType] = useState('accounting.journal');
  const [priority, setPriority] = useState('100');
  const [selfApproval, setSelfApproval] = useState(false);
  const [conditionMode, setConditionMode] = useState<'always' | 'amount' | 'json'>('amount');
  const [threshold, setThreshold] = useState('100000');
  const [json, setJson] = useState('{\n  "amount": { "$gt": 100000 }\n}');
  const [steps, setSteps] = useState<StepDraft[]>([blankStep(1)]);
  const [errors, setErrors] = useState<string[]>([]);

  const updateStep = (i: number, patch: Partial<StepDraft>) => setSteps((s) => s.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const move = (i: number, d: -1 | 1) => setSteps((s) => {
    const next = [...s];
    const [item] = next.splice(i, 1);
    next.splice(i + d, 0, item!);
    return next;
  });

  const submit = async () => {
    let condition: unknown = null;
    if (conditionMode === 'amount') condition = { amount: { $gt: Number(threshold) } };
    if (conditionMode === 'json') {
      try { condition = JSON.parse(json); } catch { setErrors(['Condition is not valid JSON']); return; }
    }
    const parsed = CreateWorkflowInput.safeParse({
      code, name, documentType, condition, priority: Number(priority), allowSelfApproval: selfApproval,
      steps: steps.map((s) => ({ ...s, requiredApprovals: Number(s.requiredApprovals) })),
    });
    if (!parsed.success) {
      setErrors(parsed.error.issues.map((i) => `${i.path.join('.') || 'value'}: ${i.message}`));
      return;
    }
    setErrors([]);
    await create.mutateAsync(parsed.data);
    navigate('/admin/workflows');
  };

  return (
    <>
      <PageHeader
        title="New approval workflow"
        description="Saving with an existing code creates a new version and retires the old one."
        actions={<Button onClick={() => void submit()} loading={create.isPending}>Save workflow</Button>}
      />
      <div className="grid gap-4">
        <Card>
          <CardBody className="grid gap-4 sm:grid-cols-2">
            <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Large journal approval" /></Field>
            <Field label="Code" hint="Lowercase, e.g. journal-large" required>
              <Input value={code} onChange={(e) => setCode(e.target.value.toLowerCase())} className="font-mono" autoCapitalize="off" />
            </Field>
            <Field label="Document type" hint="<module>.<document>" required>
              <Input value={documentType} onChange={(e) => setDocumentType(e.target.value)} className="font-mono" list="doc-types" />
            </Field>
            <datalist id="doc-types">
              {['accounting.journal', 'purchase.order', 'sales.invoice', 'inventory.adjustment', 'payroll.run'].map((d) => <option key={d} value={d} />)}
            </datalist>
            <Field label="Priority" hint="Lower number is checked first when several workflows match.">
              <Input type="number" value={priority} onChange={(e) => setPriority(e.target.value)} />
            </Field>
            <label className="flex items-center gap-3 sm:col-span-2">
              <Switch checked={selfApproval} onCheckedChange={setSelfApproval} />
              <span className="text-sm">Allow the requester to approve their own request <span className="text-muted-foreground">(not recommended)</span></span>
            </label>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="When does it apply?" />
          <CardBody className="grid gap-4 sm:grid-cols-2">
            <Field label="Condition">
              <Select value={conditionMode} onValueChange={(v) => setConditionMode(v as typeof conditionMode)} options={[
                { value: 'amount', label: 'Amount above a threshold' },
                { value: 'always', label: 'Always' },
                { value: 'json', label: 'Advanced (JSON)' },
              ]} />
            </Field>
            {conditionMode === 'amount' && <Field label="Amount greater than"><Input type="number" inputMode="decimal" value={threshold} onChange={(e) => setThreshold(e.target.value)} /></Field>}
            {conditionMode === 'json' && <div className="sm:col-span-2"><Field label="Condition JSON" hint="Matched against the document summary, e.g. amount, branch_id."><Textarea rows={4} value={json} onChange={(e) => setJson(e.target.value)} className="font-mono text-xs" /></Field></div>}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Approval steps" description="Steps run in order. Each needs the set number of approvals from different people." actions={
            <Button size="sm" variant="outline" disabled={steps.length >= 10} onClick={() => setSteps((s) => [...s, blankStep(s.length + 1)])}><Plus /> Add step</Button>
          } />
          <ol className="divide-y">
            {steps.map((s, i) => (
              <li key={i} className="grid gap-3 p-4 sm:grid-cols-[auto_1fr_1fr_1fr_6rem_auto] sm:items-end sm:p-5">
                <div className="flex sm:h-10 sm:items-center"><span className="flex size-8 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground">{i + 1}</span></div>
                <Field label="Step name"><Input value={s.name} onChange={(e) => updateStep(i, { name: e.target.value })} /></Field>
                <Field label="Approver type">
                  <Select value={s.approverType} onValueChange={(v) => updateStep(i, { approverType: v as 'role' | 'user', approverRef: '' })} options={[{ value: 'role', label: 'Anyone with role' }, { value: 'user', label: 'Specific user' }]} />
                </Field>
                <Field label={s.approverType === 'role' ? 'Role' : 'User'}>
                  <Select
                    value={s.approverRef}
                    onValueChange={(v) => updateStep(i, { approverRef: v })}
                    placeholder="Choose…"
                    options={s.approverType === 'role' ? roles.map((r) => ({ value: r.id, label: r.name })) : users.map((u) => ({ value: u.id, label: u.displayName }))}
                  />
                </Field>
                <Field label="Approvals"><Input type="number" min={1} max={20} value={s.requiredApprovals} onChange={(e) => updateStep(i, { requiredApprovals: Number(e.target.value) })} /></Field>
                <div className="flex gap-1 sm:h-10 sm:items-center">
                  <Button variant="ghost" size="icon-sm" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up"><ArrowUp /></Button>
                  <Button variant="ghost" size="icon-sm" disabled={i === steps.length - 1} onClick={() => move(i, 1)} aria-label="Move down"><ArrowDown /></Button>
                  <Button variant="ghost" size="icon-sm" disabled={steps.length === 1} onClick={() => setSteps((x) => x.filter((_, j) => j !== i))} aria-label="Remove step"><Trash2 /></Button>
                </div>
              </li>
            ))}
          </ol>
        </Card>
        {errors.length > 0 && (
          <ul role="alert" className="list-disc rounded-lg border border-destructive/40 bg-destructive/5 p-3 pl-7 text-sm text-destructive">
            {errors.map((e) => <li key={e}>{e}</li>)}
          </ul>
        )}
      </div>
    </>
  );
}
