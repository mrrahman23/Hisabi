import { FlaskConical, Plug, Plus, Trash2, Workflow } from 'lucide-react';
import { useMemo, useState } from 'react';
import { CreatePostingRuleInput, JOURNAL_TYPES, type JournalType, type RuleLine } from '@erp/accounting-contracts';
import { Can } from '@/auth/session';
import {
  Badge, Button, Card, CardBody, CardHeader, DataTable, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Field, Input, ListSkeleton,
  PageHeader, Select, Textarea,
} from '@/components/ui';
import { errorMessage } from '@/lib/api';
import { formatDateTime } from '@/lib/utils';
import { type PostingRule, type RulePreview, useCreateRule, useRules, useTestRule } from '../api';
import { JOURNAL_TYPE_LABELS, money, WithBook } from '../shared';

export function PostingRulesPage() {
  return <WithBook>{() => <Rules />}</WithBook>;
}

const EXAMPLE: { rule: Omit<CreatePostingRuleInput, 'bookId'>; payload: Record<string, unknown> } = {
  rule: {
    eventType: 'sales.invoice_issued',
    name: 'Sales invoice',
    definition: {
      journalType: 'sales', memo: 'Invoice {{$.number}} to {{$.customer}}', reference: '{{$.number}}', date: '$.date',
      lines: [
        { side: 'debit', account: '1130', amount: '$.total' },
        { side: 'credit', account: '4100', amount: '$.net' },
        { side: 'credit', account: '2120', amount: '$.vat' },
      ],
    },
  },
  payload: { number: 'INV-1001', customer: 'Rahim Traders', date: '2026-12-14', net: 10000, vat: 1500, total: 11500 },
};

function Rules() {
  const q = useRules();
  const [editing, setEditing] = useState<PostingRule | 'new' | null>(null);
  return (
    <>
      <PageHeader
        title="Posting rules"
        description="Other software (POS, inventory, payroll, hotel) sends business events; these rules turn each event into a journal."
        actions={<Can permission="accounting.posting_rule:manage"><Button onClick={() => setEditing('new')}><Plus /> New rule</Button></Can>}
      />
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card className="min-w-0">
          {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} /> : (
            <DataTable<PostingRule>
              rows={q.data.filter((r) => r.isActive)}
              rowKey={(r) => r.id}
              onRowClick={(r) => setEditing(r)}
              empty={
                <EmptyState
                  icon={<Workflow />}
                  title="No posting rules yet"
                  description="Create one for each kind of event your other systems send, e.g. sales.invoice_issued."
                  action={<Can permission="accounting.posting_rule:manage"><Button onClick={() => setEditing('new')}><Plus /> New rule</Button></Can>}
                />
              }
              columns={[
                { key: 'name', header: 'Rule', cell: (r) => <div><div className="font-medium">{r.name}</div><code className="text-xs text-muted-foreground">{r.eventType}</code></div> },
                { key: 'type', header: 'Journal type', cell: (r) => JOURNAL_TYPE_LABELS[r.definition.journalType] },
                { key: 'lines', header: 'Lines', numeric: true, hideOnMobile: true, cell: (r) => r.definition.lines.length },
                { key: 'version', header: 'Version', cell: (r) => <Badge tone="outline">v{r.version}</Badge> },
                { key: 'updated', header: 'Updated', hideOnMobile: true, cell: (r) => formatDateTime(r.createdAt) },
              ]}
            />
          )}
        </Card>
        <Card>
          <CardHeader title={<span className="flex items-center gap-2"><Plug className="size-4" /> Sending events</span>} />
          <CardBody className="space-y-3 text-sm">
            <p className="text-muted-foreground">Give the sending system a user with the <b>Accounting Integration</b> role, then:</p>
            <pre className="overflow-x-auto rounded-md bg-muted p-3 text-xs leading-relaxed">{`POST /v1/accounting/events
{
  "eventType": "sales.invoice_issued",
  "eventId": "INV-1001",
  "sourceSystem": "pos",
  "payload": { ... }
}`}</pre>
            <p className="text-muted-foreground">Sending the same <code>eventId</code> again returns the same journal, so retries never double-book.</p>
          </CardBody>
        </Card>
      </div>
      {editing && <RuleDialog rule={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  );
}

function RuleDialog({ rule, onClose }: { rule: PostingRule | null; onClose: () => void }) {
  const save = useCreateRule();
  const test = useTestRule();
  const start = rule ? { eventType: rule.eventType, name: rule.name, definition: rule.definition } : EXAMPLE.rule;
  const [eventType, setEventType] = useState(start.eventType);
  const [name, setName] = useState(start.name);
  const [journalType, setJournalType] = useState<JournalType>(start.definition.journalType);
  const [memo, setMemo] = useState(start.definition.memo);
  const [reference, setReference] = useState(start.definition.reference ?? '');
  const [date, setDate] = useState(start.definition.date ?? '');
  const [lines, setLines] = useState<RuleLine[]>(start.definition.lines);
  const [payload, setPayload] = useState(JSON.stringify(EXAMPLE.payload, null, 2));
  const [problem, setProblem] = useState<string | null>(null);
  const [preview, setPreview] = useState<RulePreview | null>(null);

  const input = useMemo(() => ({
    eventType, name,
    definition: { journalType, memo, ...(reference ? { reference } : {}), ...(date ? { date } : {}), lines: lines.map((l) => ({ ...l, ...(l.forEach ? {} : { forEach: undefined }) })) },
  }), [eventType, name, journalType, memo, reference, date, lines]);

  const parsed = () => {
    const r = CreatePostingRuleInput.safeParse(input);
    if (!r.success) { const i = r.error.issues[0]; setProblem(`${i?.path.join('.')}: ${i?.message}`); return null; }
    return r.data;
  };
  const runTest = async () => {
    setPreview(null); setProblem(null);
    const r = parsed();
    if (!r) return;
    let data: Record<string, unknown>;
    try { data = JSON.parse(payload) as Record<string, unknown>; } catch { setProblem('Sample event is not valid JSON'); return; }
    try { setPreview(await test.mutateAsync({ definition: r.definition, payload: data })); } catch (e) { setProblem(errorMessage(e)); }
  };
  const setLine = (i: number, patch: Partial<RuleLine>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent wide title={rule ? `${rule.name} (v${rule.version})` : 'New posting rule'} description="Saving creates a new version; events already booked are not changed.">
        <div className="max-h-[70vh] space-y-4 overflow-y-auto pr-1">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Event type" hint="e.g. sales.invoice_issued" required><Input value={eventType} onChange={(e) => setEventType(e.target.value)} disabled={!!rule} /></Field>
            <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label="Journal type"><Select value={journalType} onValueChange={(v) => setJournalType(v as JournalType)} options={JOURNAL_TYPES.map((t) => ({ value: t, label: JOURNAL_TYPE_LABELS[t] ?? t }))} /></Field>
            <Field label="Date field" hint="Payload path, e.g. $.date. Empty = event date."><Input value={date} onChange={(e) => setDate(e.target.value)} /></Field>
            <Field label="Memo" hint="Use {{$.field}} to insert values"><Input value={memo} onChange={(e) => setMemo(e.target.value)} /></Field>
            <Field label="Reference"><Input value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
          </div>

          <div>
            <div className="mb-2 text-sm font-medium">Lines</div>
            <div className="space-y-2">
              {lines.map((l, i) => (
                <div key={i} className="grid grid-cols-[6.5rem_1fr_auto] gap-2 rounded-md border p-2 sm:grid-cols-[6.5rem_8rem_1fr_9rem_auto]">
                  <Select value={l.side} onValueChange={(v) => setLine(i, { side: v as 'debit' | 'credit' })} options={[{ value: 'debit', label: 'Debit' }, { value: 'credit', label: 'Credit' }]} />
                  <Input value={l.account} onChange={(e) => setLine(i, { account: e.target.value })} placeholder="Account code" aria-label={`Line ${i + 1} account code`} />
                  <Input className="col-span-3 font-mono text-xs sm:col-span-1" value={l.amount} onChange={(e) => setLine(i, { amount: e.target.value })} placeholder="$.total" aria-label={`Line ${i + 1} amount`} />
                  <Input className="col-span-2 font-mono text-xs sm:col-span-1" value={l.forEach ?? ''} onChange={(e) => setLine(i, { forEach: e.target.value || undefined })} placeholder="for each: $.items" aria-label={`Line ${i + 1} repeat for each`} />
                  <Button variant="ghost" size="icon" className="row-start-1 col-start-3 sm:col-start-5" disabled={lines.length <= 2} onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} aria-label={`Remove line ${i + 1}`}><Trash2 /></Button>
                </div>
              ))}
            </div>
            <Button variant="outline" size="sm" className="mt-2" onClick={() => setLines((ls) => [...ls, { side: 'credit', account: '', amount: '' }])}><Plus /> Add line</Button>
            <p className="mt-2 text-xs text-muted-foreground">Amounts are expressions such as <code>$.net * 0.15</code>. With "for each", use <code>@.field</code> for the current item. Account codes can use templates, e.g. <code>{'{{$.bank_account}}'}</code>.</p>
          </div>

          <Field label="Sample event (for testing)">
            <Textarea rows={6} className="font-mono text-xs" value={payload} onChange={(e) => setPayload(e.target.value)} />
          </Field>

          {problem && <p role="alert" className="rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{problem}</p>}
          {preview && (
            <div className="rounded-md border">
              <div className="border-b bg-muted/50 px-3 py-2 text-sm"><b>Preview:</b> {preview.memo} · {preview.date}</div>
              <table className="w-full text-sm">
                <tbody>
                  {preview.lines.map((l, i) => (
                    <tr key={i} className="border-b last:border-0">
                      <td className="px-3 py-1.5"><span className="tabular text-muted-foreground">{l.accountCode}</span> {l.accountName}</td>
                      <td className="px-3 py-1.5 text-right tabular">{money(l.debit, { zeroAsDash: true })}</td>
                      <td className="px-3 py-1.5 text-right tabular">{money(l.credit, { zeroAsDash: true })}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={runTest} loading={test.isPending}><FlaskConical /> Test</Button>
          <Can permission="accounting.posting_rule:manage">
            <Button
              loading={save.isPending}
              onClick={async () => { const r = parsed(); if (!r) return; await save.mutateAsync(r); onClose(); }}
            >
              Save rule
            </Button>
          </Can>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
