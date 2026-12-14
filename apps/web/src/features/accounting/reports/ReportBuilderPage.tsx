import { ArrowDown, ArrowUp, Calculator, Columns3, Heading, ListTree, Plus, Save, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import {
  ACCOUNT_SUBTYPES, ACCOUNT_TYPES, MEASURES, PERIOD_PRESETS, ReportDefinition, type ReportColumn, type ReportRow, SaveReportInput,
} from '@erp/accounting-contracts';
import {
  Button, Card, CardBody, CardHeader, Checkbox, Dialog, DialogContent, DialogFooter, EmptyState, ErrorState, Field, Input, ListSkeleton,
  PageHeader, Select, Textarea,
} from '@/components/ui';
import { ApiError } from '@/lib/api';
import { cn } from '@/lib/utils';
import { type ReportInfo, useAdHocReport, useReportList, useSaveReport } from '../api';
import { DateInput, TYPE_LABELS, WithBook } from '../shared';
import { ReportTable } from './ReportTable';

/* ---------- labels ---------- */
const PRESET_LABEL: Record<string, string> = {
  this_month: 'This month', last_month: 'Last month', this_quarter: 'This quarter', last_quarter: 'Last quarter', fy_to_date: 'Fiscal year to date',
  last_fy_to_date: 'Last FY, same point', this_fy: 'This fiscal year', last_fy: 'Last fiscal year', all_to_date: 'All time to date', custom: 'Custom dates',
};
const MEASURE_LABEL: Record<string, string> = {
  opening: 'Opening balance', debit: 'Debits', credit: 'Credits', movement: 'Net change', closing: 'Closing balance',
};
const SUBTYPE_LABEL = (s: string) => s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

/* ---------- helpers ---------- */
const slug = (label: string, taken: Set<string>) => {
  const base = (label.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').replace(/^(\d)/, 'n$1') || 'row').slice(0, 32);
  let k = base, i = 2;
  while (taken.has(k)) k = `${base}_${i++}`;
  return k;
};

const BLANK: ReportDefinition = {
  title: 'New report',
  monthly: false,
  columns: [{ kind: 'period', key: 'current', label: 'This FY to date', period: { preset: 'fy_to_date' } }],
  rows: [
    { kind: 'accounts', key: 'expenses', label: 'Expenses', select: { types: ['expense'] }, measure: 'movement', sign: 'debit', expand: 'leaf', hideZero: true },
  ],
};

export function ReportBuilderPage() {
  return <WithBook>{() => <BuilderLoader />}</WithBook>;
}

function BuilderLoader() {
  const [params] = useSearchParams();
  const code = params.get('code');
  const list = useReportList();
  if (list.isPending) return <Card><ListSkeleton /></Card>;
  if (list.isError) return <Card><ErrorState error={list.error} /></Card>;
  const existing = code ? list.data.find((r) => r.code === code && !r.system) ?? null : null;
  return <Builder key={code ?? 'new'} existing={existing} templates={list.data} />;
}

function Builder({ existing, templates }: { existing: ReportInfo | null; templates: ReportInfo[] }) {
  const navigate = useNavigate();
  const [def, setDef] = useState<ReportDefinition>(existing?.definition ?? BLANK);
  const [asOf, setAsOf] = useState<string>();
  const [saving, setSaving] = useState(false);

  // live preview, debounced; only valid definitions are sent
  const parsed = useMemo(() => ReportDefinition.safeParse(def), [def]);
  const [previewDef, setPreviewDef] = useState<ReportDefinition | null>(parsed.success ? parsed.data : null);
  useEffect(() => {
    if (!parsed.success) return;
    const t = setTimeout(() => setPreviewDef(parsed.data), 450);
    return () => clearTimeout(t);
  }, [parsed]);
  const preview = useAdHocReport(previewDef, { asOf });
  const localIssue = parsed.success ? null : parsed.error.issues[0];

  const rowKeys = def.rows.filter((r) => r.kind !== 'header').map((r) => r.key);
  const colKeys = def.columns.map((c) => c.key);
  const allKeys = new Set([...def.rows.map((r) => r.key), ...colKeys]);

  const setRow = (i: number, r: ReportRow) => setDef((d) => ({ ...d, rows: d.rows.map((x, j) => (j === i ? r : x)) }));
  const moveRow = (i: number, by: number) => setDef((d) => {
    const rows = [...d.rows];
    const [r] = rows.splice(i, 1);
    rows.splice(Math.max(0, Math.min(rows.length, i + by)), 0, r!);
    return { ...d, rows };
  });
  const addRow = (kind: ReportRow['kind']) => setDef((d) => {
    const key = slug(kind === 'header' ? 'section' : kind === 'formula' ? 'total' : 'accounts', allKeys);
    const row: ReportRow =
      kind === 'header' ? { kind, key, label: 'Section' }
      : kind === 'formula' ? { kind, key, label: 'Total', formula: rowKeys.slice(0, 2).join(' + ') || '0', format: 'amount', emphasis: true }
      : { kind, key, label: 'Accounts', select: { types: ['income'] }, measure: 'movement', sign: 'credit', expand: 'none', hideZero: true };
    return { ...d, rows: [...d.rows, row] };
  });
  const setCol = (i: number, c: ReportColumn) => setDef((d) => ({ ...d, columns: d.columns.map((x, j) => (j === i ? c : x)) }));
  const addCol = (kind: ReportColumn['kind']) => setDef((d) => {
    const key = slug(kind === 'formula' ? 'change' : 'period', allKeys);
    const col: ReportColumn = kind === 'formula'
      ? { kind, key, label: 'Change', formula: colKeys.slice(0, 2).join(' - ') || '0', format: 'amount' }
      : { kind, key, label: 'Last FY', period: { preset: 'last_fy' } };
    return { ...d, columns: [...d.columns, col] };
  });

  return (
    <>
      <PageHeader
        title={existing ? `Edit: ${existing.name}` : 'Report builder'}
        description="Describe the report: which accounts, which periods, and any totals. The preview updates as you type."
        actions={
          <>
            <Select
              className="w-52"
              value=""
              placeholder="Start from…"
              onValueChange={(code) => { const t = templates.find((x) => x.code === code); if (t) setDef(structuredClone(t.definition)); }}
              options={templates.map((t) => ({ value: t.code, label: t.name, hint: t.system ? 'Built-in' : 'Saved' }))}
            />
            <Button onClick={() => setSaving(true)} disabled={!parsed.success}><Save /> Save</Button>
          </>
        }
      />

      <div className="grid gap-4 xl:grid-cols-[minmax(0,30rem)_minmax(0,1fr)]">
        {/* ---------------- editor ---------------- */}
        <div className="min-w-0 space-y-4">
          <Card>
            <CardBody className="space-y-3">
              <Field label="Title"><Input value={def.title} onChange={(e) => setDef({ ...def, title: e.target.value })} maxLength={150} /></Field>
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={def.monthly} onCheckedChange={(c) => setDef({ ...def, monthly: c === true })} />
                Split the first period column month by month
              </label>
            </CardBody>
          </Card>

          <Card>
            <CardHeader title={<span className="flex items-center gap-2"><Columns3 className="size-4" /> Columns</span>} />
            <ul className="divide-y">
              {def.columns.map((c, i) => (
                <li key={i} className="space-y-2 p-3">
                  <div className="flex items-center gap-2">
                    <Input value={c.label ?? ''} onChange={(e) => setCol(i, { ...c, label: e.target.value })} placeholder="Column heading" aria-label="Column heading" />
                    <code className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-xs" title="Use this key in formulas">{c.key}</code>
                    <Button variant="ghost" size="icon-sm" disabled={def.columns.length <= 1} onClick={() => setDef({ ...def, columns: def.columns.filter((_, j) => j !== i) })} aria-label="Remove column"><Trash2 /></Button>
                  </div>
                  {c.kind === 'period' ? (
                    <div className="flex flex-wrap gap-2">
                      <Select className="w-56" value={c.period.preset} onValueChange={(v) => setCol(i, { ...c, period: { ...c.period, preset: v as typeof c.period.preset } })} options={PERIOD_PRESETS.map((p) => ({ value: p, label: PRESET_LABEL[p] ?? p }))} />
                      {c.period.preset === 'custom' && (
                        <>
                          <DateInput value={c.period.from} onChange={(v) => setCol(i, { ...c, period: { ...c.period, from: v || undefined } })} aria-label="From" />
                          <DateInput value={c.period.to} onChange={(v) => setCol(i, { ...c, period: { ...c.period, to: v || undefined } })} aria-label="To" />
                        </>
                      )}
                    </div>
                  ) : (
                    <div className="flex gap-2">
                      <Input className="font-mono text-xs" value={c.formula} onChange={(e) => setCol(i, { ...c, formula: e.target.value })} placeholder="current - previous" aria-label="Column formula" />
                      <Select className="w-32" value={c.format} onValueChange={(v) => setCol(i, { ...c, format: v as 'amount' | 'percent' })} options={[{ value: 'amount', label: 'Amount' }, { value: 'percent', label: 'Percent' }]} />
                    </div>
                  )}
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-2 border-t p-3">
              <Button variant="outline" size="sm" onClick={() => addCol('period')} disabled={def.columns.length >= 24}><Plus /> Period</Button>
              <Button variant="outline" size="sm" onClick={() => addCol('formula')} disabled={def.columns.length >= 24}><Calculator /> Calculated column</Button>
            </div>
          </Card>

          <Card>
            <CardHeader title={<span className="flex items-center gap-2"><ListTree className="size-4" /> Rows</span>} description="Formulas use row keys, e.g. revenue - cogs. Use + - * / and brackets." />
            <ul className="divide-y">
              {def.rows.map((r, i) => (
                <li key={i} className="space-y-2 p-3">
                  <div className="flex items-center gap-1.5">
                    <span className="text-muted-foreground [&_svg]:size-4" title={r.kind}>{r.kind === 'header' ? <Heading /> : r.kind === 'formula' ? <Calculator /> : <ListTree />}</span>
                    <Input value={r.label} onChange={(e) => setRow(i, { ...r, label: e.target.value })} aria-label="Row label" />
                    <code className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-xs" title="Use this key in formulas">{r.key}</code>
                    <Button variant="ghost" size="icon-sm" disabled={i === 0} onClick={() => moveRow(i, -1)} aria-label="Move up"><ArrowUp /></Button>
                    <Button variant="ghost" size="icon-sm" disabled={i === def.rows.length - 1} onClick={() => moveRow(i, 1)} aria-label="Move down"><ArrowDown /></Button>
                    <Button variant="ghost" size="icon-sm" disabled={def.rows.length <= 1} onClick={() => setDef({ ...def, rows: def.rows.filter((_, j) => j !== i) })} aria-label="Remove row"><Trash2 /></Button>
                  </div>
                  {r.kind === 'accounts' && <AccountsRowEditor row={r} onChange={(x) => setRow(i, x)} />}
                  {r.kind === 'formula' && (
                    <div className="space-y-2">
                      <Input className="font-mono text-xs" value={r.formula} onChange={(e) => setRow(i, { ...r, formula: e.target.value })} aria-label="Row formula" />
                      <div className="flex flex-wrap items-center gap-1.5">
                        {rowKeys.filter((k) => k !== r.key).map((k) => (
                          <button key={k} type="button" className="rounded border px-1.5 py-0.5 font-mono text-xs hover:bg-muted" onClick={() => setRow(i, { ...r, formula: `${r.formula.trim()} ${r.formula.trim() ? '+ ' : ''}${k}` })}>{k}</button>
                        ))}
                        <span className="flex-1" />
                        <Select className="h-8 w-28" value={r.format} onValueChange={(v) => setRow(i, { ...r, format: v as 'amount' | 'percent' })} options={[{ value: 'amount', label: 'Amount' }, { value: 'percent', label: 'Percent' }]} />
                        <label className="flex items-center gap-1.5 text-xs"><Checkbox checked={r.emphasis} onCheckedChange={(c) => setRow(i, { ...r, emphasis: c === true })} /> Bold total</label>
                      </div>
                    </div>
                  )}
                </li>
              ))}
            </ul>
            <div className="flex flex-wrap gap-2 border-t p-3">
              <Button variant="outline" size="sm" onClick={() => addRow('accounts')}><ListTree /> Accounts</Button>
              <Button variant="outline" size="sm" onClick={() => addRow('formula')}><Calculator /> Formula</Button>
              <Button variant="outline" size="sm" onClick={() => addRow('header')}><Heading /> Heading</Button>
            </div>
          </Card>
        </div>

        {/* ---------------- preview ---------------- */}
        <div className="min-w-0 xl:sticky xl:top-4 xl:self-start">
          <Card>
            <CardHeader title="Preview" actions={<DateInput value={asOf ?? preview.data?.asOf} onChange={(v) => setAsOf(v || undefined)} aria-label="Report date" />} />
            {localIssue ? (
              <p role="alert" className="m-4 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">{localIssue.path.join(' › ')}: {localIssue.message}</p>
            ) : preview.isError ? (
              <p role="alert" className="m-4 rounded-md bg-destructive/10 px-3 py-2 text-sm text-destructive">
                {preview.error instanceof ApiError ? preview.error.message : 'The report could not be run.'}
              </p>
            ) : null}
            {preview.data ? (
              <div className={cn('transition-opacity', (preview.isFetching || preview.isError || localIssue) && 'opacity-50')}>
                <div className="px-4 pb-2 font-semibold">{preview.data.title}</div>
                <ReportTable result={preview.data} drill={false} />
              </div>
            ) : preview.isPending && !preview.isError ? <ListSkeleton /> : !preview.isError && <EmptyState title="Nothing to preview yet" />}
          </Card>
        </div>
      </div>

      {saving && parsed.success && (
        <SaveDialog
          existing={existing}
          definition={parsed.data}
          onClose={() => setSaving(false)}
          onSaved={(code) => navigate(`/accounting/reports/view/${code}`)}
        />
      )}
    </>
  );
}

function Chips<T extends string>({ all, value, onChange, label }: { all: readonly T[]; value: T[] | undefined; onChange: (v: T[] | undefined) => void; label: (v: T) => string }) {
  const set = new Set(value ?? []);
  return (
    <div className="flex flex-wrap gap-1.5">
      {all.map((v) => (
        <button
          key={v}
          type="button"
          aria-pressed={set.has(v)}
          onClick={() => { const n = new Set(set); if (n.has(v)) n.delete(v); else n.add(v); onChange(n.size ? all.filter((x) => n.has(x)) : undefined); }}
          className={cn('rounded-full border px-2.5 py-1 text-xs', set.has(v) ? 'border-primary bg-primary text-primary-foreground' : 'hover:bg-muted')}
        >
          {label(v)}
        </button>
      ))}
    </div>
  );
}

type AccountsRow = Extract<ReportRow, { kind: 'accounts' }>;
function AccountsRowEditor({ row, onChange }: { row: AccountsRow; onChange: (r: AccountsRow) => void }) {
  const sel = row.select;
  const setSel = (patch: Partial<AccountsRow['select']>) => onChange({ ...row, select: { ...sel, ...patch } });
  return (
    <div className="space-y-2.5 rounded-md bg-muted/40 p-2.5">
      <div>
        <div className="mb-1 text-xs text-muted-foreground">Account types</div>
        <Chips all={ACCOUNT_TYPES} value={sel.types} onChange={(types) => setSel({ types })} label={(t) => TYPE_LABELS[t] ?? t} />
      </div>
      <details className="text-xs">
        <summary className="cursor-pointer text-muted-foreground">Narrow down: purpose or code range{sel.subtypes?.length || sel.excludeSubtypes?.length || sel.codeFrom || sel.codeTo ? ' (set)' : ''}</summary>
        <div className="mt-2 space-y-2">
          <div><div className="mb-1 text-muted-foreground">Only these purposes</div><Chips all={ACCOUNT_SUBTYPES} value={sel.subtypes} onChange={(subtypes) => setSel({ subtypes })} label={SUBTYPE_LABEL} /></div>
          <div><div className="mb-1 text-muted-foreground">Except these purposes</div><Chips all={ACCOUNT_SUBTYPES} value={sel.excludeSubtypes} onChange={(excludeSubtypes) => setSel({ excludeSubtypes })} label={SUBTYPE_LABEL} /></div>
          <div className="flex gap-2">
            <Input className="h-8" placeholder="Code from" value={sel.codeFrom ?? ''} onChange={(e) => setSel({ codeFrom: e.target.value || undefined })} aria-label="Code from" />
            <Input className="h-8" placeholder="Code to" value={sel.codeTo ?? ''} onChange={(e) => setSel({ codeTo: e.target.value || undefined })} aria-label="Code to" />
          </div>
        </div>
      </details>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Select className="h-8 text-xs" value={row.measure} onValueChange={(v) => onChange({ ...row, measure: v as AccountsRow['measure'] })} options={MEASURES.map((m) => ({ value: m, label: MEASURE_LABEL[m] ?? m }))} />
        <Select className="h-8 text-xs" value={row.sign} onValueChange={(v) => onChange({ ...row, sign: v as 'debit' | 'credit' })} options={[{ value: 'debit', label: 'Debit as +' }, { value: 'credit', label: 'Credit as +' }]} />
        <Select className="col-span-2 h-8 text-xs sm:col-span-1" value={row.expand} onValueChange={(v) => onChange({ ...row, expand: v as AccountsRow['expand'] })} options={[{ value: 'none', label: 'Total only' }, { value: 'top', label: 'Main groups' }, { value: 'leaf', label: 'Every account' }]} />
      </div>
      <label className="flex items-center gap-1.5 text-xs"><Checkbox checked={row.hideZero} onCheckedChange={(c) => onChange({ ...row, hideZero: c === true })} /> Hide accounts with zero balance</label>
    </div>
  );
}

function SaveDialog({ existing, definition, onClose, onSaved }: { existing: ReportInfo | null; definition: ReportDefinition; onClose: () => void; onSaved: (code: string) => void }) {
  const save = useSaveReport();
  const [name, setName] = useState(existing?.name ?? definition.title);
  const [code, setCode] = useState(existing?.code ?? slug(definition.title, new Set()).replace(/_/g, '-'));
  const [description, setDescription] = useState(existing?.description ?? '');
  const input = SaveReportInput.safeParse({ code, name, description, definition });
  const err = input.success ? null : input.error.issues[0];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={existing ? 'Save changes' : 'Save report'} description="Saved reports appear under Reports for everyone with report access.">
        <div className="space-y-4">
          <Field label="Name" required><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <Field label="Code" hint="Used in links and the API. Saving with an existing code replaces that report." error={err?.path[0] === 'code' ? 'Lowercase letters, digits and dashes' : undefined}>
            <Input value={code} onChange={(e) => setCode(e.target.value.toLowerCase())} disabled={!!existing} />
          </Field>
          <Field label="Description"><Textarea rows={2} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={!input.success} loading={save.isPending} onClick={async () => { if (!input.success) return; const r = await save.mutateAsync(input.data); onSaved(r.code); }}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
