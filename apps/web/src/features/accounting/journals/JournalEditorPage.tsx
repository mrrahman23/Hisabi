import { AlertTriangle, Building2, CheckCircle2, Compass, Plus, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router';
import { ACCOUNT_KIND_LABELS, accountKind, allowedOn, INTER_BRANCH_NOTE, JOURNAL_TYPES, JournalInput, type JournalType, kindList } from '@erp/accounting-contracts';
import { useCan, useSession } from '@/auth/session';
import { GLOBAL_SHORTCUTS, RightTray } from '@/components/layout/tray';
import { type TourStep, useTour } from '@/components/tour';
import { Button, Card, CardBody, ErrorState, Field, Input, Kbd, ListSkeleton, PageHeader, Select, ShortcutList, Textarea, type ShortcutGroup } from '@/components/ui';
import { sumMoney, toDecimal } from '@/lib/money';
import { cn } from '@/lib/utils';
import { type Account, type Book, type Journal, useAccounts, useCreateJournal, useJournal, usePostJournal, useUpdateJournal } from '../api';
import { AccountPicker, balanceLimit, BranchField, DateInput, drCr, JOURNAL_TYPE_LABELS, money, showsBalance, useEntryBranch, WithBook } from '../shared';
import type Decimal from 'decimal.js';
import { PartyPicker } from '@/features/parties/PartyPicker';

/** `auto` lines carry the remaining difference and keep tracking it until the user types an amount. */
/** `branchId` is set only when the line belongs to a branch other than the entry's. */
/** `partyId` names the customer or supplier on a receivable/payable line. */
interface Line { key: string; accountId?: string; partyId?: string; debit: string; credit: string; description: string; auto?: boolean; branchId?: string }
const blank = (auto = false): Line => ({ key: crypto.randomUUID(), debit: '', credit: '', description: '', auto });
const isEmpty = (l: Line) => !l.debit && !l.credit;

/**
 * Tally-style balancing: the auto line always shows what is left to balance (credit when debits
 * are ahead, debit when credits are). When every line is filled and the entry is still out of
 * balance, a new auto line is added for the remainder.
 */
function rebalance(lines: Line[]): Line[] {
  let ls = lines;
  const autoIdx = ls.findIndex((l) => l.auto);
  const others = ls.filter((_, i) => i !== autoIdx);
  const diff = sumMoney(others.map((l) => l.debit || 0)).minus(sumMoney(others.map((l) => l.credit || 0)));
  if (autoIdx >= 0) {
    ls = ls.map((l, i) => (i !== autoIdx ? l : {
      ...l,
      debit: diff.isNegative() ? diff.abs().toFixed(2) : '',
      credit: diff.gt(0) ? diff.toFixed(2) : '',
    }));
  } else {
    const last = ls[ls.length - 1];
    if (!diff.isZero() && last && last.accountId && !isEmpty(last)) ls = rebalance([...ls, blank(true)]);
  }
  return ls;
}
const AMOUNT = /^\d{0,15}(\.\d{0,4})?$/;

/** Same keys as the payment/receipt vouchers wherever the action is the same. */
const SHORTCUTS: ShortcutGroup[] = [
  { title: 'Move', items: [
    { label: 'Date', keys: [['Alt', 'T']] },
    { label: 'Reference', keys: [['Alt', 'R']] },
    { label: 'Memo', keys: [['Ctrl', 'Space']] },
    { label: 'First unfilled line', keys: [['Alt', 'A']] },
  ] },
  { title: 'Lines', items: [
    { label: 'New line', keys: [['Alt', 'N']] },
    { label: 'Next line (from an amount)', keys: [['Enter']] },
  ] },
  { title: 'Journal', items: [
    { label: 'Save & post', keys: [['Mod', 'S'], ['Ctrl', 'Enter']] },
    { label: 'Save as draft', keys: [['Alt', 'S']] },
  ] },
  GLOBAL_SHORTCUTS,
];

export function JournalEditorPage() {
  const { id } = useParams();
  const q = useJournal(id);
  return (
    <WithBook>
      {(book) => (!id ? <Editor book={book} /> : q.isPending ? <Card><ListSkeleton /></Card> : q.isError ? <Card><ErrorState error={q.error} /></Card> : <Editor book={book} journal={q.data} />)}
    </WithBook>
  );
}

/** Receipts debit cash/bank and payments credit it: those journals get one cash line whose amount is the lines' total. */
const cashSideOf = (t: JournalType): 'debit' | 'credit' | null => (t === 'receipt' ? 'debit' : t === 'payment' ? 'credit' : null);
const opposite = (s: 'debit' | 'credit') => (s === 'debit' ? 'credit' : 'debit');

/**
 * Splits plain lines into the cash line and the rest. Fails (null) when more than one line sits on
 * the cash side, e.g. a receipt that also debits a discount; those keep the debit/credit grid.
 */
function splitCash(lines: Line[], t: JournalType): { cashAccountId?: string | undefined; rest: Line[] } | null {
  const cs = cashSideOf(t);
  if (!cs) return null;
  const used = lines.filter((l) => l.accountId || l.debit || l.credit);
  const onCash = used.filter((l) => l[cs]);
  if (onCash.length > 1) return null;
  const c = onCash[0];
  const rest = used.filter((l) => l !== c).map((l) => ({ ...l, auto: false, [cs]: '' }));
  return { cashAccountId: c?.accountId, rest: rest.length ? rest : [blank()] };
}

function Editor({ book, journal }: { book: Book; journal?: Journal }) {
  const navigate = useNavigate();
  const accounts = useAccounts({ balancesAsOf: book.today });
  /** Receivable lines name a customer, payable lines a supplier. */
  const partyKindOf = (id?: string) => {
    const st = id ? accounts.data?.find((a) => a.id === id)?.subtype : undefined;
    return st === 'receivable' ? 'customer' as const : st === 'payable' ? 'supplier' as const : null;
  };
  const settings = book.settings;
  const create = useCreateJournal();
  const update = useUpdateJournal(journal?.id ?? '');
  const postJ = usePostJournal();
  const canPost = useCan('accounting.journal:post');
  const { canOnDoc } = useSession();

  const initial = useMemo(() => {
    const ib = settings.defaults.interBranchAccountId;
    const plain: Line[] = journal
      ? journal.lines
        // inter-branch balancing lines are worked out again by the server
        .filter((l) => !(l.accountId === ib && l.description === INTER_BRANCH_NOTE))
        .map((l) => ({ key: l.id, accountId: l.accountId, partyId: l.partyId ?? undefined, debit: toDecimal(l.debit).isZero() ? '' : l.debit, credit: toDecimal(l.credit).isZero() ? '' : l.credit, description: l.description ?? '', branchId: l.branchId && l.branchId !== journal.branchId ? l.branchId : undefined }))
      : [blank(), blank(true)];
    const sp = journal ? splitCash(plain, journal.journalType) : null;
    return sp ? { lines: sp.rest, cashAccountId: sp.cashAccountId, grid: false } : { lines: plain, cashAccountId: undefined, grid: !!journal && !!cashSideOf(journal.journalType) };
  }, [journal, settings]);

  const [date, setDate] = useState(journal?.date ?? book.today);
  const [branchId, setBranchId] = useEntryBranch(book, journal?.branchId);
  const [journalType, setJournalType] = useState<JournalType>(journal?.journalType ?? 'general');
  const [memo, setMemo] = useState(journal?.memo ?? '');
  const [reference, setReference] = useState(journal?.reference ?? '');
  const [lines, setLines] = useState<Line[]>(initial.lines);
  const [cashAccountId, setCashAccountId] = useState<string | undefined>(initial.cashAccountId);
  /** A receipt/payment that does not fit the one-cash-line layout keeps the debit/credit grid. */
  const [forceGrid, setForceGrid] = useState(initial.grid);
  const [error, setError] = useState<string | null>(null);
  const multiBranch = book.branches.length > 1;
  /** Per-line branches stay hidden until asked for (or the entry already uses them). */
  const [lineBranches, setLineBranches] = useState(() => initial.lines.some((l) => l.branchId));
  const branchOptions = useMemo(() => book.branches.filter((b) => b.isActive || b.id === branchId).map((b) => ({ value: b.id, label: b.name })), [book.branches, branchId]);
  const branchName = (id?: string) => book.branches.find((b) => b.id === id)?.name ?? 'Entry branch';
  useEffect(() => setError(null), [lines, date, cashAccountId]);
  const memoRef = useRef<HTMLTextAreaElement>(null);
  const referenceRef = useRef<HTMLInputElement>(null);
  /** Shortcuts target the desktop grid's account pickers (`jl-<key>`); the phone cards have no keyboard. */
  const focusLine = (key: string) => document.getElementById(`jl-${key}`)?.focus();

  const cashSide = forceGrid ? null : cashSideOf(journalType);
  const lineSide = cashSide ? opposite(cashSide) : null;
  const cashTotal = lineSide ? sumMoney(lines.map((l) => l[lineSide] || 0)) : toDecimal(0);

  /** The entry as debit/credit lines, the cash line first. */
  const plainLines = (): Line[] => (cashSide
    ? [{ ...blank(), accountId: cashAccountId, [cashSide]: cashTotal.gt(0) ? cashTotal.toFixed(2) : '', description: '' }, ...lines.map((l) => ({ ...l, auto: false }))]
    : lines);
  const allLines = plainLines();

  const totalDr = sumMoney(allLines.map((l) => l.debit || 0));
  const totalCr = sumMoney(allLines.map((l) => l.credit || 0));
  const diff = totalDr.minus(totalCr);
  const balanced = cashSide ? !!cashAccountId && cashTotal.gt(0) : diff.isZero() && !totalDr.isZero();

  const edit = (fn: (ls: Line[]) => Line[]) => setLines((ls) => (cashSide ? fn(ls) : rebalance(fn(ls))));
  const setLine = (key: string, patch: Partial<Line>) => edit((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  /** Choosing an account on a line without amounts makes it carry the remaining difference. */
  const chooseAccount = (key: string, accountId: string) =>
    edit((ls) => {
      const partyId = (l: Line) => (partyKindOf(accountId) ? l.partyId : undefined);
      if (cashSide) return ls.map((l) => (l.key !== key ? l : { ...l, accountId, partyId: partyId(l) }));
      const hasAuto = ls.some((l) => l.auto && l.key !== key);
      return ls.map((l) => (l.key !== key ? l : { ...l, accountId, partyId: partyId(l), auto: l.auto || (isEmpty(l) && !hasAuto) }));
    });
  /** A new line takes over balancing from the previous auto line (whose amount is then kept). */
  const addLine = (focus = false) => {
    const next = blank(!cashSide);
    edit((ls) => [...ls.map((l) => ({ ...l, auto: false })), next]);
    if (focus) requestAnimationFrame(() => focusLine(next.key)); // after the new row renders
  };
  /** Enter on an amount moves to the next line's account (auto-balancing may already have added it), or adds one. */
  const enterNext = (i: number) => (e: { key: string; preventDefault: () => void }) => {
    if (e.key !== 'Enter') return;
    e.preventDefault();
    const next = lines[i + 1];
    if (next) focusLine(next.key); else addLine(true);
  };
  const minLines = cashSide ? 1 : 2;
  const removeLine = (key: string) => edit((ls) => (ls.length > minLines ? ls.filter((l) => l.key !== key) : ls));
  /** Typing an amount fixes it: the line stops auto-balancing. */
  const amountChange = (key: string, side: 'debit' | 'credit', v: string) => {
    if (!AMOUNT.test(v)) return;
    edit((ls) => ls.map((l) => (l.key !== key ? l : side === 'debit'
      ? { ...l, auto: false, debit: v, credit: v ? '' : l.credit }
      : { ...l, auto: false, credit: v, debit: v ? '' : l.debit })));
  };
  const amountClass = (l: Line) => cn('text-right tabular', l.auto && (l.debit || l.credit) && 'italic text-muted-foreground');
  const autoHint = (l: Line) => (l.auto && (l.debit || l.credit) ? 'Filled in to balance the entry. Type to change it.' : undefined);

  /** Switching type converts between the cash-line layout (receipt, payment) and plain debit/credit lines. */
  const changeType = (t: JournalType) => {
    const plain = plainLines().filter((l) => l.accountId || l.debit || l.credit);
    setJournalType(t);
    const sp = splitCash(plain, t);
    if (sp) {
      setForceGrid(false);
      setCashAccountId(sp.cashAccountId ?? (t === 'receipt' || t === 'payment' ? settings.defaults.cashAccountId ?? undefined : undefined));
      setLines(sp.rest);
      return;
    }
    setForceGrid(!!cashSideOf(t));
    setCashAccountId(undefined);
    const base = plain.length >= 2 ? plain : [...plain, ...Array.from({ length: 2 - plain.length }, () => blank())];
    setLines(rebalance(base.map((l, i) => ({ ...l, auto: i === base.length - 1 && isEmpty(l) }))));
  };

  const showLineBranch = multiBranch && lineBranches;
  /** Lines without their own branch follow the entry's (`branchId`); the cash line always does. */
  const spanned = [...new Set(allLines.filter((l) => l.accountId || l.debit || l.credit).map((l) => l.branchId ?? branchId).filter((b): b is string => !!b))];
  const spansBranches = showLineBranch && spanned.length > 1;
  const lineBranchSelect = (l: Line, i: number) => (
    <Select
      value={l.branchId ?? branchId ?? ''}
      onValueChange={(b) => setLine(l.key, { branchId: b === branchId ? undefined : b })}
      options={branchOptions}
      aria-label={`Line ${i + 1} branch`}
      className={cn(l.branchId && l.branchId !== branchId && 'border-primary/60')}
    />
  );
  const branchToggle = multiBranch && !lines.some((l) => l.branchId && l.branchId !== branchId) ? (
    <Button variant="ghost" size="sm" onClick={() => setLineBranches((v) => !v)} aria-pressed={lineBranches}>
      <Building2 /> {lineBranches ? 'Hide line branches' : 'Lines in other branches'}
    </Button>
  ) : null;

  const body = {
    date, journalType, memo, reference: reference || null, branchId,
    lines: allLines.filter((l) => l.accountId || (!l.auto && (l.debit || l.credit))).map((l) => ({
      accountId: l.accountId ?? '', ...(l.partyId ? { partyId: l.partyId } : {}), ...(l.debit ? { debit: l.debit } : {}), ...(l.credit ? { credit: l.credit } : {}), description: l.description || null,
      ...(l.branchId && l.branchId !== branchId ? { branchId: l.branchId } : {}),
    })),
  };

  // mirrors the server's rule check so users see limits before they press "Post"
  const postAllowed = canPost && canOnDoc('accounting.journal:post', { amount: totalDr.toNumber(), date, journal_type: journalType, company_id: book.companyId, branch_id: branchId ?? null });

  const save = async (post: boolean) => {
    if (cashSide && !cashAccountId) { setError(`Choose the ${cashSide === 'debit' ? 'cash or bank account the money was received into' : 'cash or bank account the money was paid from'}.`); return; }
    const parsed = JournalInput.safeParse({ ...body, post });
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      const n = issue?.path[0] === 'lines' && typeof issue.path[1] === 'number' ? issue.path[1] + (cashSide ? 0 : 1) : 0;
      const lineNo = n > 0 ? `Line ${n}: ` : '';
      setError(lineNo + (issue?.path.includes('accountId') ? 'choose an account' : issue?.message ?? 'Check the entry'));
      return;
    }
    if (post && !balanced) { setError(cashSide ? 'Enter at least one amount before posting.' : 'Debits and credits must be equal before posting.'); return; }
    let saved: Journal;
    if (journal) {
      saved = await update.mutateAsync(body);
      if (post) saved = await postJ.mutateAsync(saved.id);
    } else {
      saved = await create.mutateAsync(parsed.data);
    }
    navigate(`/accounting/journals/${saved.id}`, { replace: true });
  };

  const busy = create.isPending || update.isPending || postJ.isPending;

  // keyboard (listed in the right tray). Alt+letter uses e.code so ⌥ works on a Mac; Alt+D/E/F stay with the browser.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const act = (fn: () => void) => { e.preventDefault(); fn(); };
      if (e.ctrlKey && !e.altKey && e.code === 'Space') return act(() => memoRef.current?.focus());
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.code === 'KeyS' || e.key === 'Enter')) return act(() => { if (!busy) void save(canPost); });
      if (!e.altKey || e.ctrlKey || e.metaKey) return;
      switch (e.code) {
        case 'KeyT': return act(() => document.getElementById('journal-date')?.focus());
        case 'KeyR': return act(() => referenceRef.current?.focus());
        case 'KeyA': return act(() => (cashSide && !cashAccountId ? document.getElementById('journal-cash')?.focus() : focusLine((lines.find((l) => !l.accountId) ?? lines[lines.length - 1])!.key)));
        case 'KeyN': return act(() => addLine(true));
        case 'KeyS': return act(() => { if (!busy) void save(false); });
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const accs = accounts.data ?? [];
  const byId = new Map(accs.map((a) => [a.id, a]));
  const isMoney = (a: Account) => a.subtype === 'cash' || a.subtype === 'bank';
  const partyField = (l: Line, i: number) => {
    const kind = partyKindOf(l.accountId);
    if (!kind) return null;
    return (
      <PartyPicker className="mt-1.5" kind={kind} value={l.partyId} onChange={(id) => setLine(l.key, { partyId: id ?? undefined })}
        placeholder={`${kind === 'customer' ? 'Customer' : 'Supplier'} (optional)…`} id={`jp-${l.key}-${i}`} />
    );
  };

  /**
   * Each line is a debit or a credit: from its amount, else from what the entry still needs (a new
   * line after debits is expected to be a credit). Its account list holds what the journal type's
   * rule allows on that side; an account already there that breaks the rule stays and is flagged.
   */
  const sideOf = (l: Line): 'debit' | 'credit' => {
    if (lineSide) return lineSide;
    if (l.debit) return 'debit';
    if (l.credit) return 'credit';
    const others = lines.filter((x) => x.key !== l.key);
    const d = sumMoney(others.map((x) => x.debit || 0)).minus(sumMoney(others.map((x) => x.credit || 0)));
    return d.gt(0) ? 'credit' : 'debit';
  };
  const choices = (l: Line): Account[] => {
    const side = sideOf(l);
    const ok = accs.filter((a) => !a.isGroup && allowedOn(settings, journalType, side, a) && !(cashSide && isMoney(a)));
    const cur = l.accountId ? byId.get(l.accountId) : undefined;
    return cur && !ok.includes(cur) ? [cur, ...ok] : ok;
  };
  const cashChoices = cashSide ? accs.filter((a) => !a.isGroup && isMoney(a) && allowedOn(settings, journalType, cashSide, a)) : [];
  const ruleText = (a: Account, side: 'debit' | 'credit') => {
    if (allowedOn(settings, journalType, side, a)) return null;
    const kinds = settings.accountRules[journalType][side] ?? [];
    return `A ${(JOURNAL_TYPE_LABELS[journalType] ?? journalType).toLowerCase()} cannot ${side} ${ACCOUNT_KIND_LABELS[accountKind(a)].toLowerCase()}. Allowed: ${kindList(kinds)}.`;
  };
  const ruleProblem = (l: Line): string | null => {
    const a = l.accountId ? byId.get(l.accountId) : undefined;
    if (!a) return null;
    if (cashSide && isMoney(a)) return `Cash and bank go in “${cashSide === 'debit' ? 'Received into' : 'Paid from'}” above.`;
    return ruleText(a, sideOf(l));
  };
  const cashAccount = cashAccountId ? byId.get(cashAccountId) : undefined;
  const cashProblem = cashSide && cashAccount ? (isMoney(cashAccount) ? ruleText(cashAccount, cashSide) : 'Choose a cash or bank account.') : null;

  // what the entry does to each account, for restricted accounts and negative cash
  const netOf = new Map<string, Decimal>();
  for (const l of body.lines) netOf.set(l.accountId, (netOf.get(l.accountId) ?? toDecimal(0)).plus(l.debit ?? 0).minus(l.credit ?? 0));
  const limitOf = (id: string | undefined) => (id ? balanceLimit(settings, byId.get(id), netOf.get(id) ?? toDecimal(0)) : null);
  const blockedLimit = [...netOf.keys()].some((id) => limitOf(id)?.blocked);

  const info = (a: Account | undefined, problem: string | null) => {
    if (problem) return <div className="px-1 pt-1 text-xs text-destructive">{problem}</div>;
    if (!a) return null;
    const shown = showsBalance(settings, a);
    const lim = limitOf(a.id);
    if (!shown && !lim) return null;
    return (
      <div className="px-1 pt-1 text-xs text-muted-foreground">
        {shown && <>Balance <span className="tabular">{drCr(a)}</span></>}
        {lim && <span className="text-destructive">{shown && ' · '}{lim.text}{lim.blocked && ': posting is blocked'}</span>}
      </div>
    );
  };
  const lineInfo = (l: Line) => info(l.accountId ? byId.get(l.accountId) : undefined, ruleProblem(l));
  const sideHint = (l: Line) => (cashSide ? `Choose ${cashSide === 'debit' ? 'who paid / what for' : 'who was paid / what for'}…` : `Choose ${sideOf(l)} account…`);
  const anyProblem = lines.some((l) => ruleProblem(l)) || !!cashProblem || blockedLimit;

  const tour = useTour('accounting.journal', [
    { title: 'Journal entries', body: 'For anything that is not a simple payment or receipt: adjustments, accruals, transfers. Here is how this screen helps.' } satisfies TourStep,
    { target: 'j-type', placement: 'bottom', title: 'Pick the type first', body: 'The type decides which accounts each side may use. A receipt or payment asks for the cash or bank account once and adds up its amount for you; a contra only moves money between cash and bank; a general journal allows anything.' },
    { target: 'j-lines', placement: 'top', title: 'Debits and credits', body: 'Each line lists only accounts that fit its side. After the first amount, the next line fills in the balancing figure in italics; type over it to split.' },
    { target: 'j-balance', placement: 'top', title: 'Balance check', body: 'Turns green when debits equal credits. Only then can the journal be posted.' },
    { target: 'j-save', placement: 'bottom', title: 'Save', body: <><b>Save &amp; post</b> (<Kbd keys={['Mod', 'S']} />) records it now. <b>Save draft</b> (<Kbd keys={['Alt', 'S']} />) keeps it for someone else to check and post.</> },
    { target: 'tray', placement: 'left', title: 'Shortcuts', body: <>Keyboard shortcuts for this screen. Press <Kbd keys={['?']} /> to show or hide them.</> },
  ]);

  const sideWord = lineSide === 'credit' ? 'Credit' : 'Debit';
  const cashLabel = cashSide === 'debit' ? 'Received into' : 'Paid from';

  return (
    <>
      <PageHeader
        title={journal ? 'Edit draft journal' : 'New journal'}
        description={cashSide
          ? `${cashSide === 'debit' ? 'Money received' : 'Money paid out'}: pick the cash or bank account once, then list ${cashSide === 'debit' ? 'who paid or what for' : 'who was paid or what for'}. The ${cashSide} is the total.`
          : 'Each line is either a debit or a credit. The journal can be posted when both sides are equal.'}
        actions={
          <div data-tour="j-save" className="hidden gap-2 md:flex">
            <Button variant="outline" onClick={() => void save(false)} loading={busy}>Save draft</Button>
            {canPost && <Button onClick={() => void save(true)} disabled={!balanced || !postAllowed || anyProblem} loading={busy}>Save &amp; post</Button>}
          </div>
        }
      />
      <div className="grid gap-4">
        <Card>
          <CardBody className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Field label="Date" required><DateInput id="journal-date" value={date} onChange={setDate} className="sm:w-full" /></Field>
            <BranchField book={book} value={branchId} onChange={setBranchId} />
            <div data-tour="j-type"><Field label="Type" hint="Decides which accounts each side may use">
              <Select value={journalType} onValueChange={(v) => changeType(v as JournalType)} options={JOURNAL_TYPES.filter((t) => t !== 'opening' || !journal).map((t) => ({ value: t, label: JOURNAL_TYPE_LABELS[t] ?? t }))} />
            </Field></div>
            <Field label="Reference" hint="Voucher, invoice or cheque no."><Input ref={referenceRef} value={reference} onChange={(e) => setReference(e.target.value)} maxLength={100} /></Field>
            <div className="sm:col-span-2 lg:col-span-1"><Field label={<>Memo <Kbd keys={['Ctrl', 'Space']} className="ml-1 hidden align-middle font-normal md:inline-flex" /></>}><Textarea ref={memoRef} rows={1} value={memo} onChange={(e) => setMemo(e.target.value)} maxLength={500} /></Field></div>
            {cashSide && (
              <>
                <div className="sm:col-span-2">
                  <Field label={`${cashLabel} (${cashSide})`} required>
                    <AccountPicker id="journal-cash" accounts={cashChoices} value={cashAccountId} onChange={setCashAccountId} placeholder="Choose cash or bank account…" invalid={!!cashProblem} />
                  </Field>
                  {info(cashAccount, cashProblem)}
                </div>
                <Field label={`${cashSide === 'debit' ? 'Debit' : 'Credit'} amount`} hint="The total of the lines below">
                  <Input readOnly tabIndex={-1} className="bg-muted/40 text-right font-semibold tabular" value={money(cashTotal.toFixed(2))} aria-label={`${cashLabel} amount`} />
                </Field>
              </>
            )}
          </CardBody>
          {forceGrid && (
            <p className="border-t px-4 py-2 text-xs text-muted-foreground">
              This {JOURNAL_TYPE_LABELS[journalType]?.toLowerCase()} has more than one line on the cash side (a discount, say), so it is shown as debit and credit lines.
            </p>
          )}
        </Card>

        <Card data-tour="j-lines">
          {/* desktop grid */}
          <div className="hidden md:block">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b bg-muted/50 text-left text-xs uppercase tracking-wide text-muted-foreground">
                  <th className="w-10 px-3 py-2.5">#</th>
                  <th className="px-2 py-2.5">{cashSide ? (cashSide === 'debit' ? 'Received from / for' : 'Paid to / for') : 'Account'}</th>
                  <th className="px-2 py-2.5">Description</th>
                  {showLineBranch && <th className="w-40 px-2 py-2.5">Branch</th>}
                  {lineSide ? <th className="w-44 px-2 py-2.5 text-right">{sideWord}</th> : <>
                    <th className="w-40 px-2 py-2.5 text-right">Debit</th>
                    <th className="w-40 px-2 py-2.5 text-right">Credit</th>
                  </>}
                  <th className="w-10" />
                </tr>
              </thead>
              <tbody>
                {lines.map((l, i) => (
                  <tr key={l.key} className="border-b">
                    <td className="px-3 pt-4 align-top text-muted-foreground tabular">{i + 1}</td>
                    <td className="px-2 py-1.5 align-top"><AccountPicker id={`jl-${l.key}`} accounts={choices(l)} value={l.accountId} onChange={(id) => chooseAccount(l.key, id)} placeholder={sideHint(l)} invalid={!!ruleProblem(l)} />{partyField(l, i)}{lineInfo(l)}</td>
                    <td className="px-2 py-1.5 align-top"><Input value={l.description} onChange={(e) => setLine(l.key, { description: e.target.value })} placeholder="Optional" aria-label={`Line ${i + 1} description`} /></td>
                    {showLineBranch && <td className="px-2 py-1.5 align-top">{lineBranchSelect(l, i)}</td>}
                    {lineSide ? (
                      <td className="px-2 py-1.5 align-top"><Input inputMode="decimal" className="text-right tabular" value={l[lineSide]} onChange={(e) => amountChange(l.key, lineSide, e.target.value)} onKeyDown={enterNext(i)} aria-label={`Line ${i + 1} ${lineSide}`} /></td>
                    ) : <>
                      <td className="px-2 py-1.5 align-top"><Input inputMode="decimal" className={amountClass(l)} title={autoHint(l)} value={l.debit} onChange={(e) => amountChange(l.key, 'debit', e.target.value)} onKeyDown={enterNext(i)} aria-label={`Line ${i + 1} debit`} /></td>
                      <td className="px-2 py-1.5 align-top"><Input inputMode="decimal" className={amountClass(l)} title={autoHint(l)} value={l.credit} onChange={(e) => amountChange(l.key, 'credit', e.target.value)} onKeyDown={enterNext(i)} aria-label={`Line ${i + 1} credit`} /></td>
                    </>}
                    <td className="px-1 pt-2 align-top"><Button variant="ghost" size="icon-sm" disabled={lines.length <= minLines} onClick={() => removeLine(l.key)} aria-label={`Remove line ${i + 1}`}><Trash2 /></Button></td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="font-semibold">
                  <td colSpan={showLineBranch ? 4 : 3} className="px-3 py-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <Button variant="outline" size="sm" onClick={() => addLine(true)}><Plus /> Add line</Button>
                      {branchToggle}
                    </div>
                  </td>
                  {lineSide ? <td className="px-4 py-3 text-right tabular">{money(cashTotal.toFixed(2))}</td> : <>
                    <td className="px-4 py-3 text-right tabular">{money(totalDr.toFixed(2))}</td>
                    <td className="px-4 py-3 text-right tabular">{money(totalCr.toFixed(2))}</td>
                  </>}
                  <td />
                </tr>
              </tfoot>
            </table>
          </div>

          {/* phone: one card per line */}
          <ul className="divide-y md:hidden">
            {lines.map((l, i) => (
              <li key={l.key} className="space-y-2 p-3">
                <div className="flex items-center justify-between text-xs text-muted-foreground">
                  <span>Line {i + 1}</span>
                  <Button variant="ghost" size="icon-sm" disabled={lines.length <= minLines} onClick={() => removeLine(l.key)} aria-label={`Remove line ${i + 1}`}><Trash2 /></Button>
                </div>
                <div><AccountPicker accounts={choices(l)} value={l.accountId} onChange={(id) => chooseAccount(l.key, id)} placeholder={sideHint(l)} invalid={!!ruleProblem(l)} />{partyField(l, i)}{lineInfo(l)}</div>
                {lineSide ? (
                  <Input inputMode="decimal" placeholder={sideWord} className="text-right tabular" value={l[lineSide]} onChange={(e) => amountChange(l.key, lineSide, e.target.value)} aria-label={`Line ${i + 1} ${lineSide}`} />
                ) : (
                  <div className="grid grid-cols-2 gap-2">
                    <Input inputMode="decimal" placeholder="Debit" className={amountClass(l)} title={autoHint(l)} value={l.debit} onChange={(e) => amountChange(l.key, 'debit', e.target.value)} aria-label={`Line ${i + 1} debit`} />
                    <Input inputMode="decimal" placeholder="Credit" className={amountClass(l)} title={autoHint(l)} value={l.credit} onChange={(e) => amountChange(l.key, 'credit', e.target.value)} aria-label={`Line ${i + 1} credit`} />
                  </div>
                )}
                <Input value={l.description} onChange={(e) => setLine(l.key, { description: e.target.value })} placeholder="Description (optional)" aria-label={`Line ${i + 1} description`} />
                {showLineBranch && lineBranchSelect(l, i)}
              </li>
            ))}
            <li className="space-y-2 p-3"><Button variant="outline" className="w-full" onClick={() => addLine()}><Plus /> Add line</Button>{branchToggle}</li>
          </ul>

          {spansBranches && (
            <p className="flex items-start gap-2 border-t bg-muted/40 px-4 py-2.5 text-xs text-muted-foreground">
              <Building2 className="mt-0.5 size-3.5 shrink-0" />
              <span>This entry touches {spanned.map(branchName).join(', ')}. On saving, lines on the Inter-branch Current Account are added so each branch's own books balance.</span>
            </p>
          )}
          <div className={cn('flex flex-wrap items-center gap-x-6 gap-y-1 border-t px-4 py-3 text-sm', balanced ? 'bg-success/10' : 'bg-warning/15')} aria-live="polite" data-tour="j-balance">
            {balanced ? <CheckCircle2 className="size-4 text-success" /> : <AlertTriangle className="size-4" />}
            <span className="md:hidden">Debit <b className="tabular">{money(totalDr.toFixed(2))}</b></span>
            <span className="md:hidden">Credit <b className="tabular">{money(totalCr.toFixed(2))}</b></span>
            <span className="font-medium">
              {cashSide
                ? !cashAccountId ? `Choose the account the money was ${cashSide === 'debit' ? 'received into' : 'paid from'}`
                  : cashTotal.isZero() ? 'Enter amounts'
                  : `Balanced: ${cashAccount?.name ?? 'cash'} ${cashSide}ed ${money(cashTotal.toFixed(2))}`
                : balanced ? 'Balanced' : totalDr.isZero() && totalCr.isZero() ? 'Enter amounts' : `Difference ${money(diff.abs().toFixed(2))} on the ${diff.gt(0) ? 'credit' : 'debit'} side`}
            </span>
          </div>
        </Card>

        {error && <p role="alert" className="rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive">{error}</p>}
        {blockedLimit && <p className="text-sm text-destructive">An account in this entry would go past what it allows (marked in red). Change the amount, or save it as a draft.</p>}
        {canPost && balanced && !postAllowed && (
          <p className="text-sm text-muted-foreground">This journal is above your posting limit or outside your date window. Save it as a draft for someone else to post.</p>
        )}
      </div>

      <RightTray title="Shortcuts" footer={<Button variant="ghost" size="sm" className="w-full" onClick={tour.start}><Compass /> Take the tour</Button>}>
        <ShortcutList groups={SHORTCUTS} />
        <p className="mt-5 border-t pt-3 text-xs text-muted-foreground">
          {cashSide
            ? `On a ${JOURNAL_TYPE_LABELS[journalType]?.toLowerCase()}, the cash or bank ${cashSide} is the total of the lines. Alt+A jumps to the cash account while it is empty.`
            : 'Pick an account on an empty line and it fills in whatever balances the entry (shown in italics). Type over it to change it.'}
        </p>
      </RightTray>

      {/* phone action bar */}
      <div data-tour="j-save" className="fixed inset-x-0 bottom-16 z-20 flex gap-2 border-t bg-background/95 p-3 backdrop-blur md:hidden">
        <Button variant="outline" className="flex-1" onClick={() => void save(false)} loading={busy}>Save draft</Button>
        {canPost && <Button className="flex-1" onClick={() => void save(true)} disabled={!balanced || !postAllowed || anyProblem} loading={busy}>Post</Button>}
      </div>
      <div className="h-20 md:hidden" />
    </>
  );
}
