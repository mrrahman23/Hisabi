import * as Popover from '@radix-ui/react-popover';
import { CountUp } from '@/components/CountUp';
import { Command } from 'cmdk';
import { AlertTriangle, BookPlus, Check, ChevronsUpDown, MapPin } from 'lucide-react';
import { Link } from 'react-router';
import { type ReactNode, useMemo, useState } from 'react';
import type { JournalStatus } from '@erp/accounting-contracts';
import type Decimal from 'decimal.js';
import { type BookSettings, DEBIT_NORMAL, isRestricted, SetupInput } from '@erp/accounting-contracts';
import { Can, useCan } from '@/auth/session';
import { Badge, Button, Card, CardBody, EmptyState, ErrorState, Field, Input, ListSkeleton, PageHeader, Select } from '@/components/ui';
import { useZodForm } from '@/components/ui';
import { formatMoney, toDecimal } from '@/lib/money';
import { cn } from '@/lib/utils';
import { type Account, type Book, useBook, useBooks, useSetup, useUnposted } from './api';

/* ---------- formatting ---------- */

/** Bangladesh-style grouping for amounts throughout accounting screens. */
export const money = (v: string | null | undefined, opts: { zeroAsDash?: boolean } = {}) =>
  v === null || v === undefined ? '' : formatMoney(v, { grouping: 'lakh', ...opts });

/** Natural balance -> "1,234.00 Dr" / "Cr", as accountants read it. */
export function drCr(a: Account | undefined): string | null {
  if (!a || a.balance === null) return null;
  const v = toDecimal(a.balance);
  if (v.isZero()) return '0.00';
  const debitNormal = DEBIT_NORMAL.includes(a.type);
  const isDr = debitNormal ? v.gt(0) : v.isNegative();
  return `${money(v.abs().toFixed(2))} ${isDr ? 'Dr' : 'Cr'}`;
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Date-only strings (YYYY-MM-DD) shown without time-zone shifts. */
export function fmtDate(d: string | null | undefined): string {
  if (!d) return '—';
  const [y, m, day] = d.slice(0, 10).split('-').map(Number) as [number, number, number];
  // fixed names: Intl's en-GB writes "Sept", which clashes with "Sep" elsewhere
  return `${String(day).padStart(2, '0')} ${SHORT_MONTHS[m - 1]} ${y}`;
}

const STATUS: Record<JournalStatus, { label: string; tone: 'neutral' | 'warning' | 'success' | 'danger' }> = {
  draft: { label: 'Draft', tone: 'neutral' },
  pending_approval: { label: 'Awaiting approval', tone: 'warning' },
  posted: { label: 'Posted', tone: 'success' },
  reversed: { label: 'Reversed', tone: 'danger' },
};
export const JournalStatusBadge = ({ status }: { status: JournalStatus }) => <Badge tone={STATUS[status].tone}>{STATUS[status].label}</Badge>;

export const JOURNAL_TYPE_LABELS: Record<string, string> = {
  general: 'General', sales: 'Sales', purchase: 'Purchase', receipt: 'Receipt', payment: 'Payment', contra: 'Contra', opening: 'Opening', adjustment: 'Adjustment',
};
export const TYPE_LABELS: Record<string, string> = { asset: 'Assets', liability: 'Liabilities', equity: 'Equity', income: 'Income', expense: 'Expenses' };

/* ---------- account picker ---------- */

/** Searchable account selector (code or name). Only posting accounts unless `allowGroups`. */
export function AccountPicker({
  accounts, value, onChange, allowGroups = false, placeholder = 'Choose account…', invalid, className, id, disabled,
}: {
  accounts: Account[];
  value: string | undefined;
  onChange: (id: string) => void;
  allowGroups?: boolean;
  placeholder?: string;
  invalid?: boolean;
  className?: string;
  id?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const options = useMemo(() => accounts.filter((a) => a.isActive && (allowGroups || !a.isGroup)), [accounts, allowGroups]);
  const selected = accounts.find((a) => a.id === value);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button
          id={id}
          type="button"
          disabled={disabled}
          aria-invalid={invalid}
          className={cn(
            'flex h-10 w-full min-w-0 items-center justify-between gap-2 rounded-md border border-input bg-card px-3 text-left text-sm aria-[invalid=true]:border-destructive disabled:cursor-not-allowed disabled:opacity-60',
            className,
          )}
        >
          <span className={cn('truncate', !selected && 'text-muted-foreground')}>
            {selected ? <><span className="tabular text-muted-foreground">{selected.code}</span> {selected.name}</> : placeholder}
          </span>
          <ChevronsUpDown className="size-4 shrink-0 opacity-60" />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="start" sideOffset={4} className="z-50 w-[min(26rem,calc(100vw-2rem))] rounded-md border bg-card shadow-lg">
          <Command filter={rankAccount}>
            <Command.Input autoFocus placeholder="Search by code or name…" className="h-10 w-full border-b bg-transparent px-3 text-sm outline-none" />
            <Command.List className="max-h-72 overflow-y-auto p-1">
              <Command.Empty className="p-4 text-center text-sm text-muted-foreground">No matching account</Command.Empty>
              {options.map((a) => (
                <Command.Item
                  key={a.id}
                  value={`${a.code} ${a.name} ${a.nameLocal ?? ''}`}
                  onSelect={() => { onChange(a.id); setOpen(false); }}
                  className="flex cursor-pointer items-center gap-2 rounded-sm px-2 py-2 text-sm data-[selected=true]:bg-muted"
                  style={{ paddingLeft: allowGroups ? `${0.5 + a.depth * 0.75}rem` : undefined }}
                >
                  <Check className={cn('size-4 shrink-0', a.id === value ? 'opacity-100' : 'opacity-0')} />
                  <span className="w-12 shrink-0 tabular text-muted-foreground">{a.code}</span>
                  <span className={cn('min-w-0 flex-1 truncate', a.isGroup && 'font-medium')}>{a.name}</span>
                  <span className="text-xs text-muted-foreground">{TYPE_LABELS[a.type]}</span>
                </Command.Item>
              ))}
            </Command.List>
          </Command>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * Rank matches so "rent" finds Rent before cuRRENT assets: exact code, code prefix,
 * then a word that starts with the search, then anywhere.
 */
function rankAccount(value: string, search: string): number {
  const q = search.trim().toLowerCase();
  if (!q) return 1;
  const v = value.toLowerCase();
  const code = v.split(' ', 1)[0] ?? '';
  if (code === q) return 1;
  if (code.startsWith(q)) return 0.9;
  if (new RegExp(`(^|[\\s(/&-])${q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(v)) return 0.7;
  return v.includes(q) ? 0.2 : 0;
}

/* ---------- book gate & setup ---------- */

/**
 * Renders children with the book of the place the user works in (see the top-bar switcher), or the
 * setup screen when accounting is not set up. A line on top says which company and branch is shown.
 */
export function WithBook({ children }: { children: (book: Book) => ReactNode }) {
  const q = useBook();
  if (q.isPending) return <Card><ListSkeleton /></Card>;
  if (q.isError) return <Card><ErrorState error={q.error} onRetry={() => void q.refetch()} /></Card>;
  if (!q.book) return <SetupScreen />;
  return <><ScopeLine book={q.book} branchName={q.branch?.name} />{children(q.book)}</>;
}

/** Which books and branch the page shows. Only when there is a choice (several companies or branches). */
function ScopeLine({ book, branchName }: { book: Book; branchName: string | undefined }) {
  const books = useBooks();
  const several = (books.data?.length ?? 0) > 1;
  if (!several && book.branches.length < 2) return null;
  const named = (n: string) => (/branch/i.test(n) ? n : `${n} branch`);
  const where = branchName ? named(branchName) : book.allBranches ? 'All branches' : book.branches.length === 1 ? named(book.branches[0]!.name) : 'Your branches';
  return (
    <p className="-mt-2 mb-3 flex items-center gap-1.5 text-xs text-muted-foreground print:mt-0">
      <MapPin className="size-3.5" /> {several && <><span className="font-medium text-foreground">{book.companyName ?? book.name}</span> ·</>} {where}
    </p>
  );
}

/** The branch a new entry goes to: the one being worked in, else the user's only branch, else the head office. */
export function useEntryBranch(book: Book, initial?: string | null) {
  const { branch } = useBook();
  return useState<string | undefined>(initial ?? branch?.id ?? book.branches[0]?.id);
}

/** Branch picker for entry forms; hidden when the user has a single branch. */
export function BranchField({ book, value, onChange }: { book: Book; value: string | undefined; onChange: (id: string) => void }) {
  if (book.branches.length < 2) return null;
  return (
    <Field label="Branch" required hint="Whose cash, sales or costs these are">
      <Select value={value ?? ''} onValueChange={onChange} options={book.branches.filter((b) => b.isActive || b.id === value).map((b) => ({ value: b.id, label: b.name }))} />
    </Field>
  );
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

function SetupScreen() {
  const setup = useSetup();
  const form = useZodForm(SetupInput, {
    defaultValues: { bookName: 'Main Book', baseCurrency: 'BDT', fiscalYearStartMonth: 7, timeZone: 'Asia/Dhaka', chartTemplate: 'standard' },
  });
  const { register, handleSubmit, watch, setValue, formState: { errors } } = form;
  return (
    <>
      <PageHeader title="Set up accounting" description="One minute: we create your books, a ready-made chart of accounts and this year's accounting periods." />
      <Can
        permission="accounting.book:manage"
        fallback={<Card><EmptyState icon={<BookPlus />} title="Accounting is not set up yet" description="Ask an administrator or chief accountant to set it up." /></Card>}
      >
        <Card className="max-w-xl">
          <CardBody>
            <form className="space-y-4" onSubmit={handleSubmit((v) => setup.mutate(v))}>
              <Field label="Name of the books" error={errors.bookName?.message} required><Input {...register('bookName')} /></Field>
              <div className="grid gap-4 sm:grid-cols-2">
                <Field label="Currency" error={errors.baseCurrency?.message} required>
                  <Input {...register('baseCurrency')} maxLength={3} className="uppercase" />
                </Field>
                <Field label="Fiscal year starts in" hint="Bangladesh: July. Calendar year: January.">
                  <Select
                    value={String(watch('fiscalYearStartMonth'))}
                    onValueChange={(v) => setValue('fiscalYearStartMonth', Number(v))}
                    options={MONTHS.map((m, i) => ({ value: String(i + 1), label: m }))}
                  />
                </Field>
              </div>
              <Field label="Chart of accounts">
                <Select
                  value={watch('chartTemplate')}
                  onValueChange={(v) => setValue('chartTemplate', v as 'standard' | 'empty')}
                  options={[
                    { value: 'standard', label: 'Standard', hint: 'About 40 accounts including VAT, AIT and TDS/VDS' },
                    { value: 'empty', label: 'Start empty', hint: 'Build your own chart' },
                  ]}
                />
              </Field>
              <Button type="submit" loading={setup.isPending} className="w-full sm:w-auto">Set up accounting</Button>
            </form>
          </CardBody>
        </Card>
      </Can>
    </>
  );
}

/* ---------- small pieces ---------- */

export function Stat({ label, value, hint, tone }: { label: string; value: ReactNode; hint?: ReactNode; tone?: 'success' | 'danger' }) {
  return (
    <div data-enter="item" className="h-full min-w-0 rounded-card border bg-card p-4 shadow-card sm:px-5">
      <div className="text-sm font-semibold text-muted-foreground">{label}</div>
      <div className={cn('mt-1.5 truncate text-xl font-semibold tracking-[-0.02em] tabular sm:text-[22px]', tone === 'success' && 'text-success', tone === 'danger' && 'text-destructive')}>{typeof value === 'string' || typeof value === 'number' ? <CountUp text={String(value)} /> : value}</div>
      {hint && <div className="mt-0.5 text-xs text-muted-foreground">{hint}</div>}
    </div>
  );
}

/** Date input that keeps the value as YYYY-MM-DD. */
export function DateInput({ value, onChange, className, ...rest }: { value: string | undefined; onChange: (v: string) => void; className?: string; 'aria-label'?: string; id?: string }) {
  return <Input type="date" value={value ?? ''} onChange={(e) => onChange(e.target.value)} className={cn('w-full sm:w-40', className)} {...rest} />;
}

/** Company letterhead for printouts, from Settings → Company details; falls back to the book's name. */
export function Letterhead({ book, className, children }: { book: Book; className?: string; children?: ReactNode }) {
  const c = book.settings.company;
  const contact = [c.phone && `Phone: ${c.phone}`, c.email && `Email: ${c.email}`, c.taxId && `BIN/VAT: ${c.taxId}`].filter(Boolean);
  return (
    <header className={cn('text-center', className)}>
      <div className="text-xl font-bold uppercase tracking-wide">{c.name || book.name}</div>
      {c.address && <div className="whitespace-pre-line text-[13px]">{c.address}</div>}
      {contact.length > 0 && <div className="text-[13px]">{contact.join(' · ')}</div>}
      {children}
    </header>
  );
}

/** Whether entry screens show this account's balance: its own balance setting, else the book's. */
export function showsBalance(settings: Pick<BookSettings, 'showBalances'>, a: Account): boolean {
  if (a.balanceSetting === 'show' || a.balanceSetting === 'show_restrict') return true;
  if (a.balanceSetting === 'hide' || a.balanceSetting === 'hide_restrict') return false;
  return settings.showBalances;
}

export interface LimitCheck { blocked: boolean; text: string }
/**
 * Mirrors the server's check: an account set to restrict, or cash/bank when the book warns or
 * blocks, must not be taken past zero (on its normal side) by this entry. `net` is the debit minus
 * credit the entry puts on the account. A hidden balance is never revealed in the message.
 */
export function balanceLimit(settings: Pick<BookSettings, 'showBalances' | 'negativeCash'>, a: Account | undefined, net: Decimal): LimitCheck | null {
  if (!a || a.balance === null) return null;
  const debitNormal = DEBIT_NORMAL.includes(a.type);
  const move = debitNormal ? net : net.neg();
  if (!move.isNegative()) return null;
  const restricted = isRestricted(a.balanceSetting);
  const cashRule = a.subtype === 'cash' || a.subtype === 'bank' ? settings.negativeCash : 'allow';
  if (!restricted && cashRule === 'allow') return null;
  const limit = restricted ? toDecimal(a.balanceLimit) : toDecimal(0);
  const balance = toDecimal(a.balance);
  if (!balance.plus(move).plus(limit).isNegative()) return null;
  const blocked = restricted || cashRule === 'block';
  if (!blocked) return { blocked, text: 'will go below zero' };
  if (!showsBalance(settings, a)) return { blocked, text: 'more than this account allows' };
  const room = balance.plus(limit);
  return { blocked, text: `at most ${money((room.isNegative() ? toDecimal(0) : room).toFixed(2))} allowed` };
}

/** A line when stock documents are waiting to be booked. */
export function UnpostedNotice() {
  const can = useCan('accounting.journal:read');
  const q = useUnposted({ status: 'open', limit: 1 }, can);
  const n = q.data?.total ?? 0;
  if (!n) return null;
  return (
    <Link to="/accounting/unposted" className="mb-3 flex items-center gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm hover:bg-warning/15">
      <AlertTriangle className="size-4 shrink-0 text-warning" />
      <span><span className="font-medium">{n} stock document{n === 1 ? ' was' : 's were'} not booked.</span> See why and book again →</span>
    </Link>
  );
}
