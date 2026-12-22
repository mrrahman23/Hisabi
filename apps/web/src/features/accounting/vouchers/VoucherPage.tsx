import { CheckCircle2, Compass, Copy, Filter, History, Plus, Printer, Search, Trash2, X } from 'lucide-react';
import { forwardRef, type InputHTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { accountKind, allowedOn, VoucherInput, type VoucherKind, type VoucherMode } from '@erp/accounting-contracts';
import { useCan, useSession } from '@/auth/session';
import { GLOBAL_SHORTCUTS, RightTray } from '@/components/layout/tray';
import { type TourStep, useTour } from '@/components/tour';
import { Button, Card, CardBody, Dialog, DialogContent, Field, Input, Kbd, Label, PageHeader, Select, ShortcutList, Switch, Textarea, type ShortcutGroup } from '@/components/ui';
import { sumMoney, toDecimal } from '@/lib/money';
import { cn } from '@/lib/utils';
import { type Book, type Journal, useAccounts, useCostCenters, useCreateVoucher, useJournal, useJournals } from '../api';
import { PartyPicker } from '@/features/parties/PartyPicker';
import { AccountPicker, balanceLimit, BranchField, DateInput, drCr, fmtDate, money, showsBalance, useEntryBranch, WithBook } from '../shared';
import type Decimal from 'decimal.js';
import { amountInWords, voucherTitle } from '../words';

const AMOUNT = /^\d{0,15}(\.\d{0,4})?$/;
const NONE = '__none';

interface Line { key: string; groupId?: string; accountId?: string; partyId?: string; amount: string; description: string; costCenterId?: string; auto?: boolean }
const blank = (auto = false): Line => ({ key: crypto.randomUUID(), amount: '', description: '', auto });

export function VoucherPage() {
  const { kind = 'payment' } = useParams();
  return <WithBook>{(book) => <Voucher key={kind} book={book} kind={kind === 'receipt' ? 'receipt' : 'payment'} />}</WithBook>;
}

function Voucher({ book, kind }: { book: Book; kind: VoucherKind }) {
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const mode: VoucherMode = params.get('mode') === 'bank' ? 'bank' : 'cash';
  const pay = kind === 'payment';
  const canPost = useCan('accounting.journal:post');
  const canCC = useCan('accounting.cost_center:read');
  const { canOnDoc } = useSession();

  const accounts = useAccounts({ balancesAsOf: book.today });
  /** Receivable lines name a customer, payable lines a supplier. */
  const partyKindOf = (id?: string) => {
    const st = id ? accounts.data?.find((a) => a.id === id)?.subtype : undefined;
    return st === 'receivable' ? 'customer' as const : st === 'payable' ? 'supplier' as const : null;
  };
  const costCenters = useCostCenters(canCC);
  const create = useCreateVoucher();

  const [date, setDate] = useState(book.today);
  const [branchId, setBranchId] = useEntryBranch(book);
  const [cashAccountId, setCashAccountId] = useState<string>();
  const [reference, setReference] = useState('');
  const [costCenterId, setCostCenterId] = useState<string>();
  const [voucherAmount, setVoucherAmount] = useState('');
  const [showDiscount, setShowDiscount] = useState(false);
  const [discountAccountId, setDiscountAccountId] = useState<string>();
  const [discountAmount, setDiscountAmount] = useState('');
  const [narration, setNarration] = useState('');
  /** Until the user types one, the narration is written from the particulars. */
  const [narrationTouched, setNarrationTouched] = useState(false);
  const [lines, setLines] = useState<Line[]>([blank(true)]);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState<{ id: string; number: string | null; status: string } | null>(null);
  const narrationRef = useRef<HTMLTextAreaElement>(null);
  const amountRef = useRef<HTMLInputElement>(null);
  const referenceRef = useRef<HTMLInputElement>(null);

  const settings = book.settings;
  const accs = accounts.data ?? [];
  const byId = useMemo(() => new Map(accs.map((a) => [a.id, a])), [accs]);
  /* ---- which accounts fit where: the book's rules for this journal type (the server enforces the same) ---- */
  const cashSide = pay ? 'credit' : 'debit';
  const lineSide = pay ? 'debit' : 'credit';
  const fits = (side: 'debit' | 'credit') => (a: (typeof accs)[number]) => !a.isGroup && a.isActive && allowedOn(settings, kind, side, a);
  const cashAccounts = accs.filter((a) => a.subtype === mode && fits(cashSide)(a));
  const discountAccounts = accs.filter((a) => fits(cashSide)(a) && !['cash', 'bank'].includes(accountKind(a)));
  const allowedLines = accs.filter((a) => fits(lineSide)(a) && a.id !== cashAccountId);
  // only groups that contain something you can pick
  const groups = accs.filter((a) => a.isGroup && allowedLines.some((x) => x.path.startsWith(a.path)));
  const particulars = (groupId?: string) => {
    const g = groupId ? byId.get(groupId) : undefined;
    return allowedLines.filter((a) => !g || a.path.startsWith(g.path));
  };
  const activeCostCenters = (costCenters.data ?? []).filter((c) => c.isActive);
  // with a single cost centre there is nothing to choose
  const showCC = canCC && activeCostCenters.length > 1;

  /* ---- prefilled: the cash/bank account last used here, else the book default, else the first ---- */
  const lastKey = `erp.voucher.${book.id}.${kind}.${mode}`;
  useEffect(() => {
    if (cashAccountId && cashAccounts.some((a) => a.id === cashAccountId)) return;
    const pick = [localStorage.getItem(lastKey), mode === 'cash' ? settings.defaults.cashAccountId : settings.defaults.bankAccountId]
      .find((id) => id && cashAccounts.some((a) => a.id === id));
    setCashAccountId(pick ?? cashAccounts[0]?.id);
  }, [mode, cashAccounts, cashAccountId, lastKey, settings.defaults]);
  const defaultDiscount = (pay ? settings.defaults.discountReceivedAccountId : settings.defaults.discountAllowedAccountId)
    ?? discountAccounts.find((a) => (pay ? /discount\s+received/i : /discount\s+allowed/i).test(a.name))?.id;
  const openDiscount = () => { setShowDiscount(true); setDiscountAccountId((id) => id ?? defaultDiscount ?? undefined); };
  const ccKey = `erp.voucher.${book.id}.costCenter`;
  useEffect(() => {
    const cc = localStorage.getItem(ccKey);
    if (cc && activeCostCenters.some((c) => c.id === cc)) setCostCenterId((v) => v ?? cc);
  }, [ccKey, activeCostCenters]);

  /* ---- amounts: particulars total = voucher amount + discount; the auto line carries the rest ---- */
  const discount = showDiscount && discountAmount ? toDecimal(discountAmount) : toDecimal(0);
  const target = voucherAmount ? toDecimal(voucherAmount).plus(discount) : null;
  const rebalance = (ls: Line[]): Line[] => {
    if (!target) return ls;
    const autoIdx = ls.findIndex((l) => l.auto);
    const others = sumMoney(ls.filter((_, i) => i !== autoIdx).map((l) => l.amount || 0));
    const rest = target.minus(others);
    if (autoIdx >= 0) return ls.map((l, i) => (i === autoIdx ? { ...l, amount: rest.gt(0) ? rest.toFixed(2) : '' } : l));
    const lastLine = ls[ls.length - 1];
    if (rest.gt(0) && lastLine?.accountId && lastLine.amount) return rebalance([...ls, blank(true)]);
    return ls;
  };
  const edit = (fn: (ls: Line[]) => Line[]) => setLines((ls) => rebalance(fn(ls)));
  // re-run balancing when the voucher amount or discount changes
  const targetKey = target?.toFixed(2) ?? '';
  const rebalanceRef = useRef(rebalance);
  rebalanceRef.current = rebalance;
  useEffect(() => { setLines((ls) => rebalanceRef.current(ls)); }, [targetKey]);

  const total = sumMoney(lines.map((l) => l.amount || 0));
  const net = total.minus(discount);
  const mismatch = target && !total.eq(target);
  const cash = cashAccountId ? byId.get(cashAccountId) : undefined;
  // the server refuses entries past an account's limit (restricted accounts; cash when the book blocks)
  const cashLimit = balanceLimit(settings, cash, pay ? net.neg() : net);
  const lineNet = new Map<string, Decimal>();
  for (const l of lines) if (l.accountId && l.amount) lineNet.set(l.accountId, (lineNet.get(l.accountId) ?? toDecimal(0)).plus(pay ? l.amount : toDecimal(l.amount).neg()));
  const lineLimit = (id: string | undefined) => (id ? balanceLimit(settings, byId.get(id), lineNet.get(id) ?? toDecimal(0)) : null);
  const blockedLimit = !!cashLimit?.blocked || [...lineNet.keys()].some((id) => lineLimit(id)?.blocked);
  const postAllowed = canPost && !blockedLimit && canOnDoc('accounting.journal:post', { amount: total.toNumber(), date, journal_type: kind, branch_id: null });

  const [showGroups, setShowGroups] = useState(false);
  const rowCols = cn('md:grid', showGroups
    ? (showCC ? 'md:grid-cols-[1.5rem_11rem_minmax(0,1.6fr)_minmax(0,1fr)_9rem_9.5rem_2rem]' : 'md:grid-cols-[1.5rem_11rem_minmax(0,1.6fr)_minmax(0,1fr)_9.5rem_2rem]')
    : (showCC ? 'md:grid-cols-[1.5rem_minmax(0,1.6fr)_minmax(0,1fr)_9rem_9.5rem_2rem]' : 'md:grid-cols-[1.5rem_minmax(0,1.6fr)_minmax(0,1fr)_9.5rem_2rem]'));
  const named = lines.map((l) => (l.accountId ? byId.get(l.accountId)?.name : undefined)).filter((n): n is string => !!n);
  const autoNarration = named.length
    ? `${pay ? 'Paid for' : 'Received from'} ${named.slice(0, 3).join(', ')}${named.length > 3 ? ` and ${named.length - 3} more` : ''}${reference ? ` (ref. ${reference})` : ''}`
    : '';
  const narrationValue = narrationTouched ? narration : autoNarration;

  const setLine = (key: string, patch: Partial<Line>) => edit((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const removeLine = (key: string) => edit((ls) => (ls.length > 1 ? ls.filter((l) => l.key !== key) : [blank(true)]));
  /** Adds a line and puts the cursor on its particular, so entry continues from the keyboard. */
  const addLine = () => {
    const next = blank(true);
    edit((ls) => [...ls.map((l) => ({ ...l, auto: false })), next]);
    requestAnimationFrame(() => document.getElementById(`line-${next.key}`)?.focus());
  };
  const setMode = (m: VoucherMode) => setParams(m === 'cash' ? {} : { mode: m }, { replace: true });

  /** Fills this voucher from an earlier one: its cash/bank account, particulars, discount and narration. The date stays today. */
  const [historyOpen, setHistoryOpen] = useState(false);
  const applyPrevious = (j: Journal, withAmounts: boolean) => {
    const amt = (l: Journal['lines'][number]) => toDecimal(pay ? l.credit : l.debit);
    const onCash = j.lines.filter((l) => !amt(l).isZero());
    const cashLine = onCash.find((l) => ['cash', 'bank'].includes(byId.get(l.accountId)?.subtype ?? ''));
    const discountLine = onCash.find((l) => l !== cashLine);
    const parts = j.lines.filter((l) => !toDecimal(pay ? l.debit : l.credit).isZero());
    // accounts closed or no longer allowed here are left out
    const usable = parts.filter((l) => allowedLines.some((a) => a.id === l.accountId));
    const cashAcc = cashLine ? byId.get(cashLine.accountId) : undefined;
    if (cashAcc && (cashAcc.subtype === 'cash' || cashAcc.subtype === 'bank') && cashAcc.subtype !== mode) setMode(cashAcc.subtype);
    if (cashAcc) setCashAccountId(cashAcc.id);
    setCostCenterId(cashLine?.costCenterId ?? undefined);
    setLines(usable.length
      ? usable.map((l) => ({ ...blank(), accountId: l.accountId, partyId: l.partyId ?? undefined, amount: withAmounts ? toDecimal(pay ? l.debit : l.credit).toFixed(2) : '', description: l.description ?? '', costCenterId: l.costCenterId && l.costCenterId !== cashLine?.costCenterId ? l.costCenterId : undefined }))
      : [blank(true)]);
    setVoucherAmount('');
    if (discountLine && withAmounts) { setShowDiscount(true); setDiscountAccountId(discountLine.accountId); setDiscountAmount(amt(discountLine).toFixed(2)); }
    else { setShowDiscount(false); setDiscountAmount(''); }
    setNarration(j.memo); setNarrationTouched(!!j.memo);
    setReference('');
    const skipped = parts.length - usable.length;
    toast.success(`Filled from ${j.number ?? 'draft'}. Check the amounts, then save.`, skipped ? { description: `${skipped} line${skipped > 1 ? 's' : ''} left out: the account is inactive or not allowed on this voucher.` } : undefined);
    requestAnimationFrame(() => (withAmounts ? amountRef.current : document.querySelector<HTMLInputElement>('[aria-label="Line 1 amount"]'))?.focus());
  };

  const reset = () => {
    setReference(''); setVoucherAmount(''); setDiscountAmount(''); setDiscountAccountId(undefined); setShowDiscount(false);
    setNarration(''); setNarrationTouched(false); setLines([blank(true)]); setError(null);
  };

  const save = async (post: boolean) => {
    setError(null);
    const used = lines.filter((l) => l.accountId || (!l.auto && l.amount));
    const parsed = VoucherInput.safeParse({
      kind, mode, date, branchId, cashAccountId, reference: reference || null, narration: narrationValue, costCenterId: costCenterId ?? null, post,
      lines: used.map((l) => ({ accountId: l.accountId ?? '', ...(l.partyId ? { partyId: l.partyId } : {}), amount: l.amount, description: l.description || null, costCenterId: l.costCenterId ?? null })),
      ...(showDiscount && discountAmount ? { discountAccountId: discountAccountId ?? null, discountAmount } : {}),
    });
    if (!parsed.success) {
      const i = parsed.error.issues[0];
      const where = i?.path[0] === 'lines' && typeof i.path[1] === 'number' ? `Line ${i.path[1] + 1}: ` : '';
      setError(where + (i?.path.includes('accountId') || i?.path[0] === 'cashAccountId' ? `choose ${i?.path[0] === 'cashAccountId' ? `the ${mode} account` : 'a particular'}` : i?.message ?? 'Check the voucher'));
      return;
    }
    if (mismatch) { setError(`Particulars add up to ${money(total.toFixed(2))} but the voucher amount plus discount is ${money(target!.toFixed(2))}.`); return; }
    const j = await create.mutateAsync(parsed.data);
    // remembered for the next voucher on this screen
    if (cashAccountId) localStorage.setItem(lastKey, cashAccountId);
    if (costCenterId) localStorage.setItem(ccKey, costCenterId); else localStorage.removeItem(ccKey);
    setLast({ id: j.id, number: j.number, status: j.status });
    toast.success(j.status === 'posted' ? `${voucherTitle(j.series, j.journalType)} ${j.number} saved` : j.status === 'pending_approval' ? 'Sent for approval' : 'Saved as draft', {
      action: { label: 'Print', onClick: () => navigate(`/accounting/journals/${j.id}/print`) },
    });
    reset();
  };

  // keyboard: the same list is shown in the right tray (SHORTCUTS). Alt+letter uses e.code so ⌥ on a Mac works too;
  // Alt+D/E/F are left alone because browsers reserve them.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const act = (fn: () => void) => { e.preventDefault(); fn(); };
      if (e.ctrlKey && !e.altKey && e.code === 'Space') return act(() => narrationRef.current?.focus());
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.code === 'KeyS' || e.key === 'Enter')) return act(() => void save(canPost));
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      switch (e.code) {
        case 'KeyA': return act(() => document.getElementById('voucher-cash')?.focus());
        case 'KeyM': return act(() => amountRef.current?.focus());
        case 'KeyT': return act(() => document.getElementById('voucher-date')?.focus());
        case 'KeyR': return act(() => referenceRef.current?.focus());
        case 'KeyN': return act(addLine);
        case 'KeyC': return act(() => setMode('cash'));
        case 'KeyB': return act(() => setMode('bank'));
        case 'KeyI': return act(() => { if (showDiscount) { setShowDiscount(false); setDiscountAmount(''); } else openDiscount(); });
        case 'KeyS': return act(() => void save(false));
        case 'KeyH': return act(() => setHistoryOpen(true));
        case 'KeyP': return act(() => { if (last) navigate(`/accounting/journals/${last.id}/print`); else toast.info('Nothing saved yet to print'); });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const tourSteps: TourStep[] = [
    { title: pay ? 'Recording a payment' : 'Recording a receipt', body: 'A quick look at this screen. Most of it is already filled in for you, so a voucher is usually: pick who, type the amount, save.' },
    { target: 'v-mode', placement: 'bottom', title: 'Cash or bank', body: <>Switch here, or press <Kbd keys={['Alt', 'C']} /> / <Kbd keys={['Alt', 'B']} />. Each has its own number series ({pay ? 'CP and BP' : 'CR and BR'}).</> },
    { target: 'v-cash', placement: 'bottom', title: pay ? 'Paid from' : 'Received into', body: `Filled in with the ${mode} account you used last${settings.showBalances ? '. Its balance shows underneath' : ''}${settings.negativeCash !== 'allow' && pay ? ', and you are warned if this payment would take it below zero' : ''}.` },
    { target: 'v-amount', placement: 'bottom', title: 'Total first (optional)', body: 'Type the total and the lines below fill in whatever is left, in italics. Type over a line to split it.' },
    { target: 'v-lines', placement: 'top', title: pay ? 'Who or what was paid' : 'Who paid, or what for', body: `Only accounts that fit a ${pay ? 'payment' : 'receipt'} are listed: cash and bank are left out, because moving money between them is a contra entry. Press Enter on an amount to go to the next line.` },
    { target: 'v-narration', placement: 'top', title: 'Narration', body: 'Written for you from the particulars. Type over it to use your own words; Bangla is fine.' },
    { target: 'v-save', placement: 'top', title: 'Save', body: <><b>Save &amp; post</b> (<Kbd keys={['Mod', 'S']} />) records it in the ledger and gives it a number. <b>Save draft</b> keeps it for someone else to check.</> },
    { target: 'tray', placement: 'left', title: 'Shortcuts', body: <>Every keyboard shortcut for this screen is listed here. Press <Kbd keys={['?']} /> to show or hide it.</> },
    { target: 'v-recent', placement: 'bottom', title: 'Copy from previous', body: <>Search earlier vouchers by particular, narration or number and fill this one from it: accounts, amounts, notes and narration. Shortcut <Kbd keys={['Alt', 'H']} />.</> },
  ];
  const tour = useTour('accounting.voucher', tourSteps);

  const title = voucherTitle(pay ? (mode === 'cash' ? 'CP' : 'BP') : (mode === 'cash' ? 'CR' : 'BR'), kind);
  const ccOptions = [{ value: NONE, label: 'All / none' }, ...(costCenters.data ?? []).filter((c) => c.isActive).map((c) => ({ value: c.id, label: `${c.code} ${c.name}` }))];

  return (
    <>
      <PageHeader
        title={title}
        description={pay ? 'Money going out: pick the cash or bank account once, then list who or what was paid.' : 'Money coming in: pick the cash or bank account once, then list who paid and for what.'}
        actions={
          <div className="flex flex-wrap items-center gap-2">
          <Button data-tour="v-recent" variant="outline" onClick={() => setHistoryOpen(true)}><History /> Copy from previous</Button>
          <div data-tour="v-mode" className="flex rounded-md border p-0.5" role="radiogroup" aria-label="Cash or bank">
            {(['cash', 'bank'] as const).map((m) => (
              <button
                key={m}
                role="radio"
                aria-checked={mode === m}
                onClick={() => setMode(m)}
                className={cn('rounded px-4 py-1.5 text-sm capitalize', mode === m ? 'bg-primary text-primary-foreground' : 'hover:bg-muted')}
              >
                {m}
              </button>
            ))}
          </div>
          </div>
        }
      />

      {last && (
        <div className="mb-4 flex flex-wrap items-center gap-3 rounded-lg border border-success/40 bg-success/10 px-4 py-2.5 text-sm">
          <CheckCircle2 className="size-4 text-success" />
          <span>Last saved: <b className="tabular">{last.number ?? 'draft'}</b> {last.status === 'pending_approval' && '(awaiting approval)'}</span>
          <Link className="text-primary hover:underline" to={`/accounting/journals/${last.id}`}>Open</Link>
          <Link className="inline-flex items-center gap-1 text-primary hover:underline" to={`/accounting/journals/${last.id}/print`}><Printer className="size-3.5" /> Print</Link>
        </div>
      )}

      <div className="grid gap-4">
        {/* voucher head: everything about the money side in one row */}
        <Card>
          <CardBody className={cn('grid gap-x-4 gap-y-3 sm:grid-cols-2', showCC ? 'lg:grid-cols-[minmax(0,2fr)_10rem_minmax(0,1fr)_11rem_minmax(0,1fr)]' : 'lg:grid-cols-[minmax(0,2fr)_10rem_minmax(0,1fr)_11rem]')}>
            <div data-tour="v-cash" className="min-w-0 space-y-1.5 sm:col-span-2 lg:col-span-1">
              <div className="relative flex pr-28">
                <Label htmlFor="voucher-cash">{mode === 'cash' ? 'Cash' : 'Bank'} account<span className="text-destructive"> *</span></Label>
                {cash && showsBalance(settings, cash) && <span className="absolute right-0 top-1/2 -translate-y-1/2"><Chip tone={cashLimit ? 'bad' : 'muted'}>{drCr(cash) ?? '—'}</Chip></span>}
              </div>
              <AccountPicker id="voucher-cash" accounts={cashAccounts} value={cashAccountId} onChange={setCashAccountId} placeholder={`Choose ${mode} account…`} invalid={!!cashLimit?.blocked} />
              {cashLimit && <p className="text-xs text-destructive">{cashLimit.text}{cashLimit.blocked && ': posting is blocked'}</p>}
            </div>
            <Field label="Date" required><DateInput id="voucher-date" value={date} onChange={setDate} className="sm:w-full" /></Field>
            <BranchField book={book} value={branchId} onChange={setBranchId} />
            <Field label={mode === 'bank' ? 'Cheque / transfer no.' : 'Reference'}><Input ref={referenceRef} value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} placeholder="Optional" /></Field>
            <div data-tour="v-amount"><Field label={pay ? 'Payment amount' : 'Amount received'}>
              <AmountInput ref={amountRef} className="text-right font-medium tabular" placeholder="0.00" title="Optional: the lines then fill in the remainder for you" value={voucherAmount} onValueChange={setVoucherAmount} />
            </Field></div>
            {showCC && (
              <Field label="Cost centre">
                <Select value={costCenterId ?? NONE} onValueChange={(v) => setCostCenterId(v === NONE ? undefined : v)} options={ccOptions} />
              </Field>
            )}
          </CardBody>
          {showDiscount && (
            <div className="grid items-end gap-2 border-t bg-muted/30 px-5 py-3 sm:grid-cols-[minmax(0,20rem)_9rem_auto]">
              <Field label={pay ? 'Discount received account' : 'Discount allowed account'}><AccountPicker accounts={discountAccounts} value={discountAccountId} onChange={setDiscountAccountId} /></Field>
              <Field label="Discount"><AmountInput className="text-right tabular" value={discountAmount} onValueChange={setDiscountAmount} /></Field>
              <Button variant="ghost" size="icon" onClick={() => { setShowDiscount(false); setDiscountAmount(''); }} aria-label="Remove discount"><Trash2 /></Button>
            </div>
          )}
        </Card>

        {/* particulars, narration and totals: one sheet, like a printed voucher */}
        <Card data-tour="v-lines" className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b px-5 py-3">
            <div>
              <h2 className="font-semibold">Particulars</h2>
              <p className="text-xs text-muted-foreground">{pay ? 'Debited: who or what the money was paid for' : 'Credited: who paid, or what the money is for'}</p>
            </div>
            <div className="flex items-center gap-1">
              {!showDiscount && <Button variant="ghost" size="sm" onClick={openDiscount}><Plus /> {pay ? 'Discount received' : 'Discount allowed'}</Button>}
              <Button variant={showGroups ? 'secondary' : 'ghost'} size="sm" className="hidden md:inline-flex" aria-pressed={showGroups} onClick={() => setShowGroups((v) => !v)}><Filter /> Group filter</Button>
            </div>
          </div>

          {/* column headings (desktop) */}
          <div className={cn('hidden border-b bg-muted/40 px-3 py-2 text-[11px] font-medium uppercase tracking-wide text-muted-foreground md:grid md:gap-2', rowCols)}>
            <span className="text-right">#</span>
            {showGroups && <span className="px-3">Group</span>}
            <span className="px-3">Particular</span>
            <span className="px-3">Note</span>
            {showCC && <span className="px-3">Cost centre</span>}
            <span className="px-3 text-right">Amount</span>
            <span />
          </div>
          <ul className="divide-y">
            {lines.map((l, i) => {
              const acc = l.accountId ? byId.get(l.accountId) : undefined;
              const lim = lineLimit(acc?.id);
              const shown = acc && showsBalance(settings, acc);
              return (
                <li key={l.key} className={cn('group/row grid grid-cols-[minmax(0,1fr)_7.5rem_2rem] items-start gap-2 px-3 py-2.5 transition-colors hover:bg-muted/30 focus-within:bg-primary/[0.03] md:py-2', rowCols)}>
                  <span className="hidden pt-2 text-right text-xs text-muted-foreground tabular md:block">{i + 1}</span>
                  {showGroups && (
                    <Select
                      className={cell}
                      value={l.groupId ?? NONE}
                      onValueChange={(v) => setLine(l.key, { groupId: v === NONE ? undefined : v, accountId: undefined })}
                      options={[{ value: NONE, label: 'Any group' }, ...groups.map((g) => ({ value: g.id, label: `${g.code} ${g.name}` }))]}
                    />
                  )}
                  <div className="order-1 col-span-2 min-w-0 md:order-none md:col-span-1">
                    <AccountPicker id={`line-${l.key}`} className={cell} accounts={particulars(l.groupId)} value={l.accountId} onChange={(id) => setLine(l.key, { accountId: id, partyId: partyKindOf(id) ? l.partyId : undefined })} placeholder="Choose particular…" invalid={!!lim?.blocked} />
                    {partyKindOf(l.accountId) && (
                      <PartyPicker id={`party-${l.key}`} className={cn(cell, 'mt-1')} kind={partyKindOf(l.accountId)!} value={l.partyId} onChange={(id) => setLine(l.key, { partyId: id ?? undefined })} placeholder={partyKindOf(l.accountId) === 'customer' ? 'Customer (optional)…' : 'Supplier (optional)…'} />
                    )}
                    {(shown || lim) && (
                      <div className="flex flex-wrap gap-1.5 px-3 pt-0.5 text-[11px] leading-4">
                        {shown && <span className="text-muted-foreground">Bal. <span className="tabular">{drCr(acc)}</span></span>}
                        {lim && <span className="text-destructive">{lim.text}</span>}
                      </div>
                    )}
                  </div>
                  <Input value={l.description} onChange={(e) => setLine(l.key, { description: e.target.value })} placeholder="Note (optional)" aria-label={`Line ${i + 1} note`} className={cn(cell, 'order-3 md:order-none')} />
                  {showCC && (
                    <Select className={cn(cell, 'order-5 col-span-3 md:order-none md:col-span-1')} value={l.costCenterId ?? NONE} onValueChange={(v) => setLine(l.key, { costCenterId: v === NONE ? undefined : v })} options={[{ value: NONE, label: 'Default' }, ...ccOptions.slice(1)]} />
                  )}
                  <AmountInput
                    className={cn(cell, 'order-4 col-span-2 text-right font-medium tabular md:order-none md:col-span-1', l.auto && l.amount && 'font-normal italic text-muted-foreground')}
                    title={l.auto && l.amount ? 'Filled in from the voucher amount. Type to change it.' : undefined}
                    placeholder="0.00"
                    value={l.amount}
                    onValueChange={(v) => edit((ls) => ls.map((x) => (x.key === l.key ? { ...x, amount: v, auto: false } : x)))}
                    onKeyDown={(e) => {
                      // Enter: next line's particular (auto-fill may already have added it), or a new line
                      if (e.key !== 'Enter') return;
                      e.preventDefault();
                      const next = lines[i + 1];
                      if (next) document.getElementById(`line-${next.key}`)?.focus(); else addLine();
                    }}
                    aria-label={`Line ${i + 1} amount`}
                  />
                  <Button variant="ghost" size="icon-sm" className="order-2 mt-0.5 justify-self-end text-muted-foreground md:order-none md:opacity-0 md:group-hover/row:opacity-100 md:focus-visible:opacity-100" onClick={() => removeLine(l.key)} aria-label={`Remove line ${i + 1}`}><X /></Button>
                </li>
              );
            })}
          </ul>
          <div className={cn('items-center gap-2 border-t border-dashed px-3 py-2 md:grid', rowCols)}>
            <span className="hidden md:block" />
            <div className={cn(showGroups ? 'md:col-span-3' : 'md:col-span-2', showCC && (showGroups ? 'md:col-span-4' : 'md:col-span-3'))}>
              <Button variant="ghost" size="sm" className="text-primary" onClick={addLine}><Plus /> Add particular</Button>
            </div>
            <span className="hidden px-3 text-right text-sm font-semibold tabular md:block">{money(total.toFixed(2))}</span>
          </div>

          <div className="grid gap-5 border-t bg-muted/20 px-5 py-4 md:grid-cols-[minmax(0,1fr)_19rem]">
            <div data-tour="v-narration"><Field label={<>Narration <Kbd keys={['Ctrl', 'Space']} className="ml-1 hidden align-middle font-normal md:inline-flex" /></>}>
              <Textarea
                ref={narrationRef}
                rows={2}
                value={narrationValue}
                onChange={(e) => { setNarration(e.target.value); setNarrationTouched(e.target.value !== ''); }}
                // the written-for-you text is selected, so typing replaces it (Tab past it to keep it)
                onFocus={(e) => { if (!narrationTouched && narrationValue) e.currentTarget.select(); }}
                maxLength={500}
                placeholder="What this voucher is for (filled in from the particulars)"
                className={cn('min-h-16 bg-card', !narrationTouched && narrationValue && 'italic text-muted-foreground')}
                title={!narrationTouched && narrationValue ? 'Written from the particulars. Type to change it.' : undefined}
              />
            </Field></div>
            <div className="flex flex-col justify-between gap-3">
              <dl className="space-y-1 text-sm">
                {!discount.isZero() && <>
                  <div className="flex justify-between"><dt className="text-muted-foreground">Particulars</dt><dd className="tabular">{money(total.toFixed(2))}</dd></div>
                  <div className="flex justify-between"><dt className="text-muted-foreground">Discount</dt><dd className="tabular">({money(discount.toFixed(2))})</dd></div>
                </>}
                <div className="flex items-baseline justify-between gap-3">
                  <dt className="text-muted-foreground">{pay ? 'Cash/bank paid' : 'Cash/bank received'}</dt>
                  <dd className="text-2xl font-semibold tracking-tight tabular">{money(net.toFixed(2))}</dd>
                </div>
                {net.gt(0) && <dd className="text-right text-xs italic text-muted-foreground">{amountInWords(net.toFixed(2), book.baseCurrency)}</dd>}
                {mismatch && <dd className="text-right text-xs text-destructive">Voucher amount{discount.isZero() ? '' : ' + discount'} is {money(target!.toFixed(2))}; difference {money(target!.minus(total).abs().toFixed(2))}</dd>}
              </dl>
              <div data-tour="v-save" className="hidden justify-end gap-2 md:flex">
                <Button variant="outline" onClick={() => void save(false)} loading={create.isPending}>Save draft</Button>
                {canPost && <Button onClick={() => void save(true)} disabled={!postAllowed} loading={create.isPending}>Save &amp; post</Button>}
              </div>
            </div>
          </div>
        </Card>

        {error && <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
        {blockedLimit && (
          <p className="text-sm text-destructive">An account on this voucher would go past what it allows (marked in red). Change the amount, or save it as a draft.</p>
        )}
        {canPost && !postAllowed && !blockedLimit && total.gt(0) && (
          <p className="text-sm text-muted-foreground">This amount is above your posting limit or the date is outside your window; save it as a draft for someone else to post.</p>
        )}

        {historyOpen && <PreviousVouchers kind={kind} onClose={() => setHistoryOpen(false)} onUse={(j, withAmounts) => { applyPrevious(j, withAmounts); setHistoryOpen(false); }} />}
      </div>

      <RightTray title="Shortcuts" footer={<Button variant="ghost" size="sm" className="w-full" onClick={tour.start}><Compass /> Take the tour</Button>}>
        <ShortcutList groups={SHORTCUTS} />
        <p className="mt-5 border-t pt-3 text-xs text-muted-foreground">
          Type a {pay ? 'payment' : 'received'} amount first and the next line fills in whatever is left. Type over it to split further.
        </p>
      </RightTray>

      <div data-tour="v-save" className="fixed inset-x-0 bottom-16 z-20 flex gap-2 border-t bg-background/95 p-3 backdrop-blur md:hidden">
        <Button variant="outline" className="flex-1" onClick={() => void save(false)} loading={create.isPending}>Draft</Button>
        {canPost && <Button className="flex-1" onClick={() => void save(true)} disabled={!postAllowed} loading={create.isPending}>Save &amp; post</Button>}
      </div>
      <div className="h-20 md:hidden" />
    </>
  );
}

const SHORTCUTS: ShortcutGroup[] = [
  { title: 'Move', items: [
    { label: 'Cash / bank account', keys: [['Alt', 'A']] },
    { label: 'Date', keys: [['Alt', 'T']] },
    { label: 'Reference', keys: [['Alt', 'R']] },
    { label: 'Voucher amount', keys: [['Alt', 'M']] },
    { label: 'Narration', keys: [['Ctrl', 'Space']] },
  ] },
  { title: 'Lines', items: [
    { label: 'New particular', keys: [['Alt', 'N']] },
    { label: 'Next line (from an amount)', keys: [['Enter']] },
    { label: 'Discount on / off', keys: [['Alt', 'I']] },
  ] },
  { title: 'Voucher', items: [
    { label: 'Switch to cash', keys: [['Alt', 'C']] },
    { label: 'Switch to bank', keys: [['Alt', 'B']] },
    { label: 'Save & post', keys: [['Mod', 'S'], ['Ctrl', 'Enter']] },
    { label: 'Save as draft', keys: [['Alt', 'S']] },
    { label: 'Print last saved', keys: [['Alt', 'P']] },
    { label: 'Copy from a previous voucher', keys: [['Alt', 'H']] },
  ] },
  GLOBAL_SHORTCUTS,
];

/** This series' vouchers for a date range, like the old voucher search bar. */
const PERIODS = [
  { key: '90', label: 'Last 90 days', days: 90 },
  { key: '365', label: 'Last year', days: 365 },
  { key: 'all', label: 'All', days: 0 },
] as const;

/** Search earlier vouchers of this kind (by particular, note, narration or number) and copy one into the form. */
function PreviousVouchers({ kind, onClose, onUse }: { kind: VoucherKind; onClose: () => void; onUse: (j: Journal, withAmounts: boolean) => void }) {
  const [search, setSearch] = useState('');
  const [period, setPeriod] = useState<(typeof PERIODS)[number]['key']>('90');
  const [withAmounts, setWithAmounts] = useState(true);
  const [active, setActive] = useState(0);
  const days = PERIODS.find((p) => p.key === period)!.days;
  const from = days ? new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10) : undefined;
  const q = useJournals({ journalType: kind, status: 'posted', search: search.trim() || undefined, from, limit: 30 });
  const items = q.data?.items ?? [];
  const current = items[Math.min(active, items.length - 1)];
  const detail = useJournal(current?.id);
  useEffect(() => setActive(0), [search, period]);
  const pay = kind === 'payment';
  const use = () => { if (detail.data) onUse(detail.data, withAmounts); };
  const onKey = (e: ReactKeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive((i) => Math.min(i + 1, items.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => Math.max(i - 1, 0)); }
    else if (e.key === 'Enter') { e.preventDefault(); use(); }
  };
  useEffect(() => { document.getElementById(`prev-${current?.id}`)?.scrollIntoView({ block: 'nearest' }); }, [current?.id]);

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="Copy from a previous voucher" description={`Find an earlier ${pay ? 'payment' : 'receipt'} and fill this voucher from it. The date stays today; nothing is saved until you save.`} className="sm:max-w-4xl">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 basis-full sm:basis-auto sm:flex-1">
            <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input autoFocus className="pl-9" placeholder="Particular, note, narration or voucher no…" value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={onKey} aria-label="Search previous vouchers" />
          </div>
          <div className="flex rounded-md border p-0.5" role="radiogroup" aria-label="Period">
            {PERIODS.map((p) => (
              <button key={p.key} role="radio" aria-checked={period === p.key} onClick={() => setPeriod(p.key)} className={cn('rounded px-2.5 py-1.5 text-xs', period === p.key ? 'bg-muted font-medium' : 'text-muted-foreground hover:text-foreground')}>{p.label}</button>
            ))}
          </div>
        </div>

        <div className="grid min-h-0 gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
          <ul role="listbox" aria-label="Previous vouchers" className="max-h-[35dvh] min-h-32 overflow-y-auto rounded-lg border md:max-h-[50dvh]">
            {q.isPending ? <li className="p-4 text-sm text-muted-foreground">Searching…</li>
              : items.length === 0 ? <li className="p-4 text-sm text-muted-foreground">No {pay ? 'payments' : 'receipts'} match{search ? ` “${search}”` : ''} in this period.</li>
              : items.map((j, i) => (
                <li
                  key={j.id}
                  id={`prev-${j.id}`}
                  role="option"
                  aria-selected={i === active}
                  onClick={() => setActive(i)}
                  onDoubleClick={use}
                  className={cn('cursor-pointer border-b px-3 py-2 last:border-b-0', i === active ? 'bg-primary/10' : 'hover:bg-muted/50')}
                >
                  <div className="flex items-baseline justify-between gap-3">
                    <span className="whitespace-nowrap text-sm font-medium tabular">{j.number ?? 'Draft'}</span>
                    <span className="text-sm font-semibold tabular">{money(j.total)}</span>
                  </div>
                  <div className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
                    <span className="truncate">{j.memo || '—'}</span>
                    <span className="whitespace-nowrap">{fmtDate(j.date)}</span>
                  </div>
                </li>
              ))}
          </ul>

          <div className="flex min-h-40 flex-col rounded-lg border bg-muted/20">
            {!current ? <p className="m-auto p-4 text-sm text-muted-foreground">Pick a voucher to see its lines.</p>
              : detail.isPending ? <p className="m-auto p-4 text-sm text-muted-foreground">Loading…</p>
              : detail.data && (
                <>
                  <div className="border-b px-4 py-2.5">
                    <div className="flex items-baseline justify-between gap-2"><span className="font-medium tabular">{detail.data.number}</span><span className="text-xs text-muted-foreground">{fmtDate(detail.data.date)}</span></div>
                    {detail.data.memo && <p className="mt-0.5 text-xs text-muted-foreground">{detail.data.memo}</p>}
                  </div>
                  <table className="w-full text-sm">
                    <tbody>
                      {detail.data.lines.map((l) => {
                        const d = toDecimal(l.debit);
                        return (
                          <tr key={l.id} className="border-b last:border-b-0">
                            <td className="px-4 py-1.5"><span className="tabular text-muted-foreground">{l.accountCode}</span> {l.accountName}{l.description && <div className="text-xs text-muted-foreground">{l.description}</div>}</td>
                            <td className="w-10 text-xs text-muted-foreground">{d.isZero() ? 'Cr' : 'Dr'}</td>
                            <td className="px-4 py-1.5 text-right tabular">{money(d.isZero() ? l.credit : l.debit)}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </>
              )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-4">
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={withAmounts} onCheckedChange={setWithAmounts} /> Copy amounts
            <span className="hidden text-xs text-muted-foreground sm:inline">(off: accounts, notes and narration only)</span>
          </label>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose}>Cancel</Button>
            <Button onClick={use} disabled={!detail.data}><Copy /> Use this voucher</Button>
          </div>
        </div>
        <p className="hidden text-xs text-muted-foreground md:block"><Kbd keys={['↑']} /> <Kbd keys={['↓']} /> to move, <Kbd keys={['Enter']} /> to use, double-click works too.</p>
      </DialogContent>
    </Dialog>
  );
}

/** Line inputs look like plain text until hovered or focused, so a voucher reads like a sheet, not a form. */
const cell = 'h-9 md:border-transparent md:bg-transparent md:shadow-none md:hover:border-input md:focus-visible:border-ring md:focus-visible:bg-card aria-[invalid=true]:border-destructive';

function Chip({ tone, children }: { tone: 'muted' | 'bad'; children: ReactNode }) {
  return <span className={cn('rounded-full px-2 py-px text-[11px] font-medium leading-4 tabular', tone === 'bad' ? 'bg-destructive/10 text-destructive' : 'bg-muted text-muted-foreground')}>{children}</span>;
}

/** Shows 6,000.00 when idle and the plain figure while typing; only valid amounts get through. */
const AmountInput = forwardRef<HTMLInputElement, Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'> & { value: string; onValueChange: (v: string) => void }>(
  ({ value, onValueChange, onFocus, onBlur, ...rest }, ref) => {
    const [editing, setEditing] = useState(false);
    const shown = editing || !value || !/^\d*\.?\d*$/.test(value) || value === '.' ? value : money(toDecimal(value).toFixed(2));
    return (
      <Input
        ref={ref}
        inputMode="decimal"
        {...rest}
        value={shown}
        onFocus={(e) => { setEditing(true); onFocus?.(e); }}
        onBlur={(e) => { setEditing(false); onBlur?.(e); }}
        onChange={(e) => AMOUNT.test(e.target.value) && onValueChange(e.target.value)}
      />
    );
  },
);
AmountInput.displayName = 'AmountInput';
