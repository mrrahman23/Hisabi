import { ChevronDown, ChevronRight, Eye, EyeOff, FolderTree, MoreVertical, Pencil, Plus, ScrollText, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useNavigate } from 'react-router';
import { ACCOUNT_SUBTYPES, ACCOUNT_TYPES, BALANCE_SETTING_LABELS, BALANCE_SETTINGS, type BalanceSetting, CreateAccountInput, isRestricted } from '@erp/accounting-contracts';
import { Can, useCan } from '@/auth/session';
import {
  Badge, Button, Card, Checkbox, ConfirmDialog, DataToolbar, Dialog, DialogContent, DialogFooter, DropdownMenu, DropdownMenuContent,
  DropdownMenuItem, DropdownMenuTrigger, EmptyState, ErrorState, Field, Input, ListSkeleton, PageHeader, Select, useZodForm,
} from '@/components/ui';
import { toDecimal } from '@/lib/money';
import { cn } from '@/lib/utils';
import { type Account, type Book, useAccounts, useCreateAccount, useDeleteAccount, useUpdateAccount } from '../api';
import { groupUrl, ledgerUrl } from '../drill';
import { AccountPicker, money, TYPE_LABELS, WithBook } from '../shared';

export function AccountsPage() {
  return <WithBook>{(book) => <AccountsTree book={book} />}</WithBook>;
}

const BALANCE_HINTS: Record<BalanceSetting, string> = {
  default: 'Entry screens follow Settings → Show ledger balances',
  show: 'Always show its balance on entry screens',
  hide: 'Never show its balance on entry screens',
  show_restrict: 'Show the balance, and refuse entries that take it past zero',
  hide_restrict: 'Hide the balance, and refuse entries that take it past zero',
};

const SUBTYPE_LABEL = (s: string) => s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

function AccountsTree({ book }: { book: Book }) {
  // balances stay hidden (and are not even fetched) until asked for
  const [showBalances, setShowBalances] = useState(false);
  const q = useAccounts(showBalances ? { balancesAsOf: book.today, includeInactive: true } : { includeInactive: true });
  const balancesReady = showBalances && !q.isPlaceholderData;
  const navigate = useNavigate();
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Account | 'new' | null>(null);
  const canManage = useCan('accounting.account:manage');
  const del = useDeleteAccount();

  const rows = useMemo(() => {
    const all = q.data ?? [];
    if (search) {
      const s = search.toLowerCase();
      return all.filter((a) => a.code.toLowerCase().includes(s) || a.name.toLowerCase().includes(s) || a.nameLocal?.toLowerCase().includes(s));
    }
    // hide descendants of collapsed groups (path is a "/"-joined chain of ids)
    return all.filter((a) => ![...collapsed].some((id) => a.id !== id && a.path.includes(id)));
  }, [q.data, search, collapsed]);

  const toggle = (id: string) => setCollapsed((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  return (
    <>
      <PageHeader
        title="Chart of accounts"
        description={showBalances ? `Balances as at today (${book.baseCurrency}). Tap an account to see its ledger.` : 'Tap an account to see its ledger. Balances are hidden until you show them.'}
        actions={<Can permission="accounting.account:manage"><Button onClick={() => setEditing('new')}><Plus /> New account</Button></Can>}
      />
      <Card>
        <DataToolbar search={search} onSearch={setSearch} placeholder="Search code or name…">
          <Button variant="outline" onClick={() => setCollapsed(new Set((q.data ?? []).filter((a) => a.isGroup && a.depth > 0).map((a) => a.id)))}>Collapse</Button>
          <Button variant="outline" onClick={() => setCollapsed(new Set())}>Expand all</Button>
          <Button
            variant={showBalances ? 'secondary' : 'outline'}
            aria-pressed={showBalances}
            loading={showBalances && q.isPlaceholderData && q.isFetching}
            onClick={() => setShowBalances((v) => !v)}
          >
            {showBalances ? <><EyeOff /> Hide balances</> : <><Eye /> Show balances</>}
          </Button>
        </DataToolbar>
        {q.isPending ? <ListSkeleton /> : q.isError ? <ErrorState error={q.error} onRetry={() => void q.refetch()} /> : rows.length === 0 ? (
          <EmptyState icon={<FolderTree />} title={search ? 'No matching accounts' : 'No accounts yet'} />
        ) : (
          <ul className="divide-y" role="tree" aria-label="Chart of accounts">
            {rows.map((a) => (
              <li
                key={a.id}
                role="treeitem"
                aria-expanded={a.isGroup ? !collapsed.has(a.id) : undefined}
                className={cn('flex items-center gap-1.5 py-2.5 pr-1 [--indent:0.5rem] sm:gap-2 sm:pr-3 sm:[--indent:1.1rem]', a.depth === 0 && 'bg-muted/40', !a.isActive && 'opacity-55')}
                style={{ paddingLeft: `calc(0.5rem + ${search ? 0 : a.depth} * var(--indent))` }}
              >
                {a.isGroup && !search ? (
                  <button type="button" onClick={() => toggle(a.id)} className="rounded p-0.5 text-muted-foreground hover:bg-muted" aria-label={collapsed.has(a.id) ? 'Expand' : 'Collapse'}>
                    {collapsed.has(a.id) ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
                  </button>
                ) : <span className="w-5" />}
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-3 text-left"
                  onClick={() => (a.isGroup ? toggle(a.id) : navigate(`/accounting/reports/ledger?accountId=${a.id}`))}
                >
                  <span className="w-10 shrink-0 text-xs tabular text-muted-foreground sm:w-12 sm:text-sm">{a.code}</span>
                  <span className="min-w-0 flex-1">
                    <span className={cn('block truncate', a.isGroup ? 'font-semibold' : '')}>{a.name}</span>
                    <span className="flex flex-wrap gap-1">
                      {a.subtype && a.subtype !== 'other' && <Badge tone="outline" className="mt-0.5">{SUBTYPE_LABEL(a.subtype)}</Badge>}
                      {!a.isActive && <Badge className="mt-0.5">Inactive</Badge>}
                      {!a.isGroup && !a.allowManualEntries && <Badge tone="outline" className="mt-0.5">System entries only</Badge>}
                      {!a.isGroup && a.balanceSetting !== 'default' && <Badge tone="outline" className="mt-0.5">{BALANCE_SETTING_LABELS[a.balanceSetting]}</Badge>}
                    </span>
                  </span>
                  {balancesReady && <span className={cn('shrink-0 text-right text-sm tabular', a.isGroup && 'font-semibold')}>{money(a.balance, { zeroAsDash: true })}</span>}
                </button>
                {canManage ? (
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${a.name}`}><MoreVertical /></Button></DropdownMenuTrigger>
                    <DropdownMenuContent>
                      <DropdownMenuItem onSelect={() => setEditing(a)}><Pencil /> Edit</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => navigate(a.isGroup ? groupUrl({ accountIds: [a.id] }, {}, `${a.code} ${a.name}`) : ledgerUrl(a.id))}><ScrollText /> {a.isGroup ? 'Group ledger' : 'Ledger'}</DropdownMenuItem>
                      <ConfirmDialog
                        trigger={<DropdownMenuItem destructive onSelect={(e) => e.preventDefault()}><Trash2 /> Delete</DropdownMenuItem>}
                        title={`Delete ${a.code} ${a.name}?`}
                        description="Only accounts without entries or sub-accounts can be deleted. Otherwise, mark the account inactive."
                        confirmLabel="Delete"
                        destructive
                        onConfirm={() => del.mutateAsync(a.id)}
                      />
                    </DropdownMenuContent>
                  </DropdownMenu>
                ) : <span className="w-8" />}
              </li>
            ))}
          </ul>
        )}
      </Card>
      {editing && <AccountDialog account={editing === 'new' ? null : editing} accounts={q.data ?? []} onClose={() => setEditing(null)} />}
    </>
  );
}

function AccountDialog({ account, accounts, onClose }: { account: Account | null; accounts: Account[]; onClose: () => void }) {
  const create = useCreateAccount();
  const update = useUpdateAccount();
  const { register, handleSubmit, watch, setValue, formState: { errors } } = useZodForm(CreateAccountInput, {
    defaultValues: account
      ? { code: account.code, name: account.name, nameLocal: account.nameLocal, type: account.type, subtype: account.subtype, parentId: account.parentId, isGroup: account.isGroup, allowManualEntries: account.allowManualEntries, balanceSetting: account.balanceSetting, balanceLimit: toDecimal(account.balanceLimit).toFixed(2) }
      : { type: 'expense', isGroup: false, allowManualEntries: true, balanceSetting: 'default', balanceLimit: '0' },
  });
  const [active, setActive] = useState(account?.isActive ?? true);
  const type = watch('type');
  const parents = accounts.filter((a) => a.isGroup && a.type === type && a.id !== account?.id && !a.path.includes(account?.id ?? '§'));

  const submit = handleSubmit(async (v) => {
    if (account) {
      await update.mutateAsync({ id: account.id, code: v.code, name: v.name, nameLocal: v.nameLocal, subtype: v.subtype, parentId: v.parentId, allowManualEntries: v.allowManualEntries, balanceSetting: v.balanceSetting, balanceLimit: v.balanceLimit, isActive: active });
    } else {
      await create.mutateAsync(v);
    }
    onClose();
  });

  const balanceSetting = watch('balanceSetting') ?? 'default';
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={account ? `Edit ${account.code}` : 'New account'}>
        <form className="space-y-4" onSubmit={submit}>
          <div className="grid gap-4 sm:grid-cols-[8rem_1fr]">
            <Field label="Code" error={errors.code?.message} required><Input {...register('code')} placeholder="5280" /></Field>
            <Field label="Name" error={errors.name?.message} required><Input {...register('name')} placeholder="Internet & phone" /></Field>
          </div>
          <Field label="Name in Bangla" hint="Optional, shown on Bangla reports"><Input {...register('nameLocal')} /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Type" required>
              <Select
                value={type}
                disabled={!!account}
                onValueChange={(v) => { setValue('type', v as Account['type']); setValue('parentId', null); }}
                options={ACCOUNT_TYPES.map((t) => ({ value: t, label: TYPE_LABELS[t] ?? t }))}
              />
            </Field>
            <Field label="Purpose" hint="Used by reports and the dashboard">
              <Select
                value={watch('subtype') ?? 'other'}
                onValueChange={(v) => setValue('subtype', v === 'other' ? null : (v as Account['subtype']))}
                options={ACCOUNT_SUBTYPES.map((s) => ({ value: s, label: s === 'other' ? 'General' : SUBTYPE_LABEL(s) }))}
              />
            </Field>
          </div>
          <Field label="Under group">
            <AccountPicker accounts={parents} allowGroups value={watch('parentId') ?? undefined} onChange={(id) => setValue('parentId', id)} placeholder="Top level" />
          </Field>
          {!watch('isGroup') && (
            <div className="grid gap-4 sm:grid-cols-2">
              <Field label="Balance setting" hint={BALANCE_HINTS[balanceSetting]}>
                <Select
                  value={balanceSetting}
                  onValueChange={(v) => setValue('balanceSetting', v as BalanceSetting)}
                  options={BALANCE_SETTINGS.map((b) => ({ value: b, label: BALANCE_SETTING_LABELS[b] }))}
                />
              </Field>
              {isRestricted(balanceSetting) && (
                <Field label="Allowed past zero" error={errors.balanceLimit?.message} hint="0 = never past zero; e.g. an overdraft limit">
                  <Input inputMode="decimal" className="text-right tabular" {...register('balanceLimit')} />
                </Field>
              )}
            </div>
          )}
          <div className="space-y-2.5">
            {!account && (
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={watch('isGroup')} onCheckedChange={(c) => setValue('isGroup', c === true)} /> This is a group (holds other accounts, no entries)
              </label>
            )}
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={watch('allowManualEntries')} onCheckedChange={(c) => setValue('allowManualEntries', c === true)} /> Allow manual journal entries
            </label>
            {account && (
              <label className="flex items-center gap-2 text-sm">
                <Checkbox checked={active} onCheckedChange={(c) => setActive(c === true)} /> Active
              </label>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" loading={create.isPending || update.isPending}>{account ? 'Save' : 'Create account'}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
