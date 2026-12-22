import { RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import {
  ACCOUNT_KIND_LABELS,
  ACCOUNT_KINDS,
  type AccountKind,
  type BookSettings,
  DEFAULT_ACCOUNT_RULES,
  JOURNAL_TYPES,
  type JournalType,
  type SideRule,
} from '@erp/accounting-contracts';
import { useCan } from '@/auth/session';
import { Button, Card, CardBody, CardHeader, Field, Input, PageHeader, Switch, Textarea } from '@/components/ui';
import { cn } from '@/lib/utils';
import { type Account, type Book, useAccounts, useUpdateSettings } from '../api';
import { AccountPicker, JOURNAL_TYPE_LABELS, WithBook } from '../shared';

export function SettingsPage() {
  return <WithBook>{(book) => <Settings key={book.id} book={book} />}</WithBook>;
}

const NEGATIVE: { value: BookSettings['negativeCash']; label: string; hint: string }[] = [
  { value: 'allow', label: 'Allow', hint: 'No message.' },
  { value: 'warn', label: 'Warn', hint: 'Show a warning; saving still works.' },
  { value: 'block', label: 'Block', hint: 'Refuse to post. Enforced by the server.' },
];

const NUMBERING: { value: BookSettings['numbering']; label: string; hint: string }[] = [
  { value: 'book', label: 'One series', hint: 'CP-2026-000001: one sequence for the whole company.' },
  { value: 'branch', label: 'Per branch', hint: 'CP-CTG-2026-000001: each branch numbers its own vouchers, with its code. Applies to entries posted from now on.' },
];

const TYPE_HELP: Partial<Record<JournalType, string>> = {
  payment: 'Money paid out from cash or bank.',
  receipt: 'Money received into cash or bank.',
  contra: 'Moving money between cash and bank, e.g. a deposit or withdrawal.',
  sales: 'Sales on cash or credit.',
  purchase: 'Purchases on cash or credit.',
};

const same = (a: SideRule, b: SideRule) => (a === null || b === null ? a === b : a.length === b.length && a.every((k) => b.includes(k)));

function Settings({ book }: { book: Book }) {
  const canManage = useCan('accounting.book:manage');
  const save = useUpdateSettings();
  const accounts = useAccounts();
  const [s, setS] = useState<BookSettings>(book.settings);
  useEffect(() => setS(book.settings), [book.settings]);
  const dirty = JSON.stringify(s) !== JSON.stringify(book.settings);

  const accs = (accounts.data ?? []).filter((a) => !a.isGroup && a.isActive);
  const setCompany = (k: keyof BookSettings['company'], v: string) => setS({ ...s, company: { ...s.company, [k]: v } });
  const setDefault = (k: keyof BookSettings['defaults'], v: string | null) => setS({ ...s, defaults: { ...s.defaults, [k]: v } });
  const setRule = (t: JournalType, side: 'debit' | 'credit', v: SideRule) => setS({ ...s, accountRules: { ...s.accountRules, [t]: { ...s.accountRules[t], [side]: v } } });
  const rulesAreDefault = JOURNAL_TYPES.every((t) => same(s.accountRules[t].debit, DEFAULT_ACCOUNT_RULES[t].debit) && same(s.accountRules[t].credit, DEFAULT_ACCOUNT_RULES[t].credit));

  const defaultPicker = (k: keyof BookSettings['defaults'], label: string, hint: string, filter: (a: Account) => boolean) => (
    <Field label={label} hint={hint}>
      <AccountPicker accounts={accs.filter(filter)} value={s.defaults[k] ?? undefined} onChange={(id) => setDefault(k, id)} placeholder="None" disabled={!canManage} />
    </Field>
  );

  return (
    <>
      <PageHeader
        title="Accounting settings"
        description={`For ${book.name}. These apply to everyone entering vouchers and journals.`}
        actions={canManage && (
          <div className="hidden gap-2 md:flex">
            <Button variant="outline" disabled={!dirty} onClick={() => setS(book.settings)}>Discard</Button>
            <Button disabled={!dirty} loading={save.isPending} onClick={() => save.mutate(s)}>Save settings</Button>
          </div>
        )}
      />
      {!canManage && <p className="mb-4 rounded-md border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">You can view these settings. Changing them needs the “Set up books” permission.</p>}

      <div className="grid grid-cols-1 gap-4 pb-20 md:pb-0">
        <Card>
          <CardHeader
            title="Stock in the books"
            description="Every stock document is booked as it is posted. Choose which accounts each account group of items uses, and see what could not be booked."
            actions={<>
              <Button variant="outline" size="sm" asChild><Link to="/accounting/unposted">Unposted</Link></Button>
              <Button size="sm" asChild><Link to="/accounting/settings/item-accounts">Item accounts</Link></Button>
            </>}
          />
        </Card>
        <Card>
          <CardHeader
            title="Customers, suppliers & VAT"
            description="The control account each customer and supplier group posts to, and the VAT codes with their accounts."
            actions={<>
              <Button variant="outline" size="sm" asChild><Link to="/accounting/settings/vat">VAT codes</Link></Button>
              <Button variant="outline" size="sm" asChild><Link to="/accounting/settings/withholding">VDS &amp; TDS</Link></Button>
              <Button size="sm" asChild><Link to="/accounting/settings/party-accounts">Control accounts</Link></Button>
            </>}
          />
        </Card>
        <Card>
          <CardHeader title="Entry screens" />
          <CardBody className="grid gap-5 md:grid-cols-2">
            <label className="flex items-start justify-between gap-4">
              <span>
                <span className="block text-sm font-medium">Show ledger balances</span>
                <span className="block text-sm text-muted-foreground">Show the current balance under an account once it is picked in a voucher or journal.</span>
              </span>
              <Switch checked={s.showBalances} onCheckedChange={(v) => setS({ ...s, showBalances: v })} disabled={!canManage} aria-label="Show ledger balances" />
            </label>
            <div>
              <span className="block text-sm font-medium">When cash or bank would go below zero</span>
              <div className="mt-2 inline-flex rounded-md border p-0.5" role="radiogroup" aria-label="Negative cash or bank balance">
                {NEGATIVE.map((o) => (
                  <button
                    key={o.value}
                    role="radio"
                    aria-checked={s.negativeCash === o.value}
                    disabled={!canManage}
                    onClick={() => setS({ ...s, negativeCash: o.value })}
                    className={cn('rounded px-4 py-1.5 text-sm', s.negativeCash === o.value ? 'bg-primary text-primary-foreground' : 'hover:bg-muted')}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
              <p className="mt-1.5 text-sm text-muted-foreground">{NEGATIVE.find((o) => o.value === s.negativeCash)?.hint}</p>
            </div>
            {book.branches.length > 1 && (
              <div>
                <span className="block text-sm font-medium">Voucher numbers</span>
                <div className="mt-2 inline-flex rounded-md border p-0.5" role="radiogroup" aria-label="Voucher numbers">
                  {NUMBERING.map((o) => (
                    <button key={o.value} role="radio" aria-checked={s.numbering === o.value} disabled={!canManage} onClick={() => setS({ ...s, numbering: o.value })}
                      className={cn('rounded px-4 py-1.5 text-sm', s.numbering === o.value ? 'bg-primary text-primary-foreground' : 'hover:bg-muted')}>
                      {o.label}
                    </button>
                  ))}
                </div>
                <p className="mt-1.5 text-sm text-muted-foreground">{NUMBERING.find((o) => o.value === s.numbering)?.hint}</p>
              </div>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Company details" description="Printed at the top of vouchers and reports. Leave a field blank to leave it off." />
          <CardBody className="grid gap-4 md:grid-cols-2">
            <Field label="Company name" hint={`Blank prints the book's name, “${book.name}”.`}>
              <Input value={s.company.name} maxLength={120} placeholder={book.name} disabled={!canManage} onChange={(e) => setCompany('name', e.target.value)} />
            </Field>
            <Field label="BIN / VAT registration no.">
              <Input value={s.company.taxId} maxLength={60} disabled={!canManage} onChange={(e) => setCompany('taxId', e.target.value)} />
            </Field>
            <div className="md:col-span-2">
              <Field label="Address">
                <Textarea rows={2} value={s.company.address} maxLength={300} disabled={!canManage} onChange={(e) => setCompany('address', e.target.value)} />
              </Field>
            </div>
            <Field label="Phone">
              <Input type="tel" value={s.company.phone} maxLength={60} disabled={!canManage} onChange={(e) => setCompany('phone', e.target.value)} />
            </Field>
            <Field label="Email">
              <Input type="email" value={s.company.email} maxLength={120} disabled={!canManage} onChange={(e) => setCompany('email', e.target.value)} />
            </Field>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Voucher defaults" description="Filled in for you on payment and receipt vouchers. People can still change them per voucher." />
          <CardBody className="grid gap-4 md:grid-cols-2">
            {defaultPicker('cashAccountId', 'Cash account', 'Cash vouchers', (a) => a.subtype === 'cash')}
            {defaultPicker('bankAccountId', 'Bank account', 'Bank vouchers', (a) => a.subtype === 'bank')}
            {defaultPicker('discountReceivedAccountId', 'Discount received', 'Payment vouchers (an income account)', (a) => a.type === 'income')}
            {defaultPicker('discountAllowedAccountId', 'Discount allowed', 'Receipt vouchers (an expense account)', (a) => a.type === 'expense')}
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title="Which accounts each journal type may use"
            description="Entry screens only list accounts that fit the side, and the server refuses others. Entries from other software (posting rules) are not limited."
            actions={canManage && !rulesAreDefault && (
              <Button variant="outline" size="sm" onClick={() => setS({ ...s, accountRules: DEFAULT_ACCOUNT_RULES })}><RotateCcw /> Recommended</Button>
            )}
          />
          <ul className="divide-y">
            {JOURNAL_TYPES.map((t) => (
              <li key={t} className="grid gap-3 p-4 lg:grid-cols-[12rem_1fr]">
                <div>
                  <div className="font-medium">{JOURNAL_TYPE_LABELS[t] ?? t}</div>
                  {TYPE_HELP[t] && <div className="text-sm text-muted-foreground">{TYPE_HELP[t]}</div>}
                  {!same(s.accountRules[t].debit, DEFAULT_ACCOUNT_RULES[t].debit) || !same(s.accountRules[t].credit, DEFAULT_ACCOUNT_RULES[t].credit)
                    ? <div className="mt-1 text-xs text-warning-foreground">Changed from recommended</div> : null}
                </div>
                <div className="grid gap-3">
                  <KindPicker label="Debit" value={s.accountRules[t].debit} onChange={(v) => setRule(t, 'debit', v)} disabled={!canManage} />
                  <KindPicker label="Credit" value={s.accountRules[t].credit} onChange={(v) => setRule(t, 'credit', v)} disabled={!canManage} />
                </div>
              </li>
            ))}
          </ul>
        </Card>
      </div>

      {canManage && (
        <>
          <div className="fixed inset-x-0 bottom-16 z-20 flex gap-2 border-t bg-background/95 p-3 backdrop-blur md:hidden">
            <Button variant="outline" className="flex-1" disabled={!dirty} onClick={() => setS(book.settings)}>Discard</Button>
            <Button className="flex-1" disabled={!dirty} loading={save.isPending} onClick={() => save.mutate(s)}>Save</Button>
          </div>
          <div className="h-20 md:hidden" />
        </>
      )}
    </>
  );
}

/** "Any account", or a set of account kinds as toggle chips. */
function KindPicker({ label, value, onChange, disabled }: { label: string; value: SideRule; onChange: (v: SideRule) => void; disabled: boolean }) {
  const any = value === null;
  const toggle = (k: AccountKind) => {
    const cur = value ?? [];
    const next = cur.includes(k) ? cur.filter((x) => x !== k) : [...cur, k];
    onChange(ACCOUNT_KINDS.filter((x) => next.includes(x)));
  };
  const chip = (on: boolean) => cn(
    'rounded-full border px-2.5 py-1 text-xs transition-colors disabled:cursor-not-allowed disabled:opacity-60',
    on ? 'border-primary bg-primary/10 font-medium text-foreground' : 'text-muted-foreground hover:bg-muted',
  );
  return (
    <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={label}>
      <span className="w-14 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</span>
      <button className={chip(any)} aria-pressed={any} disabled={disabled} onClick={() => onChange(any ? [...ACCOUNT_KINDS] : null)}>Any account</button>
      {!any && ACCOUNT_KINDS.map((k) => (
        <button key={k} className={chip(value.includes(k))} aria-pressed={value.includes(k)} disabled={disabled} onClick={() => toggle(k)}>
          {ACCOUNT_KIND_LABELS[k]}
        </button>
      ))}
      {!any && value.length === 0 && <span className="text-xs text-destructive">Nothing allowed: pick at least one</span>}
    </div>
  );
}
