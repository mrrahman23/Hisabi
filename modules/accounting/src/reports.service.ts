import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { Decimal } from 'decimal.js';
import type { AppAbility } from '@erp/authz';
import { DATABASE, type Db, newId, type RequestContext, type Tx } from '@erp/platform';
import { type AccountSelector, DEBIT_NORMAL, type ReceiptsPaymentsQuery, type ReceiptsPaymentsResult, ReportDefinition, type ReportResult, type RpGroup, type RpView, rpContinuous, rpSplitTable, type SaveReportInput } from '@erp/accounting-contracts';
import { type Book, BooksService } from './books.service.js';
import { BranchesService } from './branches.service.js';
import { accounts, costCenters, reportDefinitions } from './db/schema.js';
import { ExprError } from './engine/expr.js';
import { fiscalYearRange, fiscalYearStart, localToday, monthsBetween, resolvePeriod } from './engine/periods.js';
import { type AccountInfo, type Balances, evaluateReport, type ResolvedColumn, selectAccounts } from './engine/report.js';
import { allocateCashMovements } from './engine/receipts-payments.js';
import { SYSTEM_REPORTS } from './engine/system-reports.js';

export interface ReportFilters {
  /** Branches whose lines count; null or missing = the whole book. */
  branchIds?: string[] | null | undefined;
  costCenterId?: string | undefined;
}
/** What a caller may ask for: one branch, or every branch they may see. */
type BranchParam = { branchId?: string | undefined };

const ZERO = new Decimal(0);
const f2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);

@Injectable()
export class ReportsService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    private readonly books: BooksService,
    private readonly branches: BranchesService,
  ) {}

  /** The branches a report covers for this user (see BranchesService.scope). */
  private scope(ctx: RequestContext, ability: AppAbility, book: Book, branchId?: string) {
    return this.branches.scope(ctx, ability, 'accounting.report:read', book, branchId);
  }

  /* ------------------------------------------------------------ data access */

  /**
   * Per posting account: opening (before `from`), debit and credit within [from, to].
   * Posted and reversed journals both count (a reversal is its own posted journal).
   */
  async balances(tx: Tx, bookId: string, from: string | null, to: string, f: ReportFilters): Promise<Balances> {
    const r = await tx.execute<{ account_id: string; opening: string; debit: string; credit: string }>(sql`
      select l.account_id,
             coalesce(sum(case when ${from}::date is not null and j.date < ${from}::date then l.debit - l.credit end), 0) as opening,
             coalesce(sum(case when ${from}::date is null or j.date >= ${from}::date then l.debit end), 0) as debit,
             coalesce(sum(case when ${from}::date is null or j.date >= ${from}::date then l.credit end), 0) as credit
        from accounting.journal_lines l
        join accounting.journals j on j.id = l.journal_id
       where j.book_id = ${bookId} and j.status in ('posted', 'reversed') and j.date <= ${to}::date
         and ${BranchesService.filter('l', f.branchIds ?? null)}
         and (${f.costCenterId ?? null}::uuid is null or l.cost_center_id = ${f.costCenterId ?? null}::uuid)
       group by l.account_id`);
    return new Map(r.rows.map((x) => [x.account_id, { opening: new Decimal(x.opening), debit: new Decimal(x.debit), credit: new Decimal(x.credit) }]));
  }

  async accountInfo(tx: Tx, bookId: string): Promise<AccountInfo[]> {
    const rows = await tx.select().from(accounts).where(eq(accounts.bookId, bookId)).orderBy(asc(accounts.code));
    return rows.map((a) => ({ id: a.id, code: a.code, name: a.name, type: a.type, subtype: a.subtype, parentId: a.parentId, isGroup: a.isGroup, path: a.path, depth: a.depth }));
  }

  /* ------------------------------------------------------------ dynamic reports */

  run(ctx: RequestContext, ability: AppAbility, def: ReportDefinition, p: { bookId?: string | undefined; asOf?: string | undefined; costCenterId?: string | undefined } & BranchParam): Promise<ReportResult> {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, p.bookId);
      return this.runInTx(tx, book, def, { asOf: p.asOf, costCenterId: p.costCenterId, branchIds: await this.scope(ctx, ability, book, p.branchId) });
    });
  }

  private async runInTx(tx: Tx, book: Book, def: ReportDefinition, p: { asOf?: string | undefined } & ReportFilters): Promise<ReportResult> {
    const asOf = p.asOf ?? localToday(book.timeZone);
    const columns: (ResolvedColumn & { from?: string | null; to?: string })[] = [];
    const cache = new Map<string, Promise<Balances>>();
    const balancesFor = (from: string | null, to: string) => {
      const k = `${from}|${to}`;
      if (!cache.has(k)) cache.set(k, this.balances(tx, book.id, from, to, p));
      return cache.get(k)!;
    };

    for (const c of def.columns) {
      if (c.kind === 'formula') {
        columns.push({ kind: 'formula', key: c.key, label: c.label, formula: c.formula, format: c.format });
        continue;
      }
      let range: { from: string | null; to: string };
      try {
        range = resolvePeriod(c.period, asOf, book.fiscalYearStartMonth);
      } catch (err) {
        throw new BadRequestException((err as Error).message);
      }
      if (def.monthly && range.from) {
        for (const [i, m] of monthsBetween(range.from, range.to).entries()) {
          columns.push({ kind: 'period', key: `${c.key}_m${i + 1}`, label: m.label, from: m.from, to: m.to, balances: await balancesFor(m.from, m.to) });
        }
      } else {
        columns.push({ kind: 'period', key: c.key, label: c.label ?? defaultLabel(range), from: range.from, to: range.to, balances: await balancesFor(range.from, range.to) });
      }
    }

    let rows;
    try {
      rows = evaluateReport(def, await this.accountInfo(tx, book.id), columns);
    } catch (err) {
      if (err instanceof ExprError) throw new BadRequestException(err.message);
      throw err;
    }
    return {
      title: def.title,
      bookId: book.id,
      currency: book.baseCurrency,
      asOf,
      columns: columns.map((c) => ({
        key: c.key,
        label: c.label,
        format: c.kind === 'formula' ? c.format : 'amount',
        ...(c.kind === 'period' ? { ...(c.from ? { from: c.from } : {}), to: c.to } : {}),
      })),
      rows,
    };
  }

  /** Built-in statements plus this book's saved reports. */
  listDefinitions(ctx: RequestContext, bookId?: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, bookId);
      const saved = await tx.select().from(reportDefinitions).where(eq(reportDefinitions.bookId, book.id)).orderBy(asc(reportDefinitions.name));
      return [
        ...Object.entries(SYSTEM_REPORTS).map(([code, r]) => ({ id: null, code, name: r.name, description: r.description, system: true, definition: r.definition })),
        ...saved.map((r) => ({ id: r.id, code: r.code, name: r.name, description: r.description, system: false, definition: r.definition as ReportDefinition })),
      ];
    });
  }

  /** Run a built-in (by code) or saved report. */
  runByCode(ctx: RequestContext, ability: AppAbility, code: string, p: { bookId?: string | undefined; asOf?: string | undefined; costCenterId?: string | undefined } & BranchParam) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, p.bookId);
      const branchIds = await this.scope(ctx, ability, book, p.branchId);
      let def: ReportDefinition | undefined = SYSTEM_REPORTS[code]?.definition;
      if (!def) {
        const [saved] = await tx.select().from(reportDefinitions).where(and(eq(reportDefinitions.bookId, book.id), eq(reportDefinitions.code, code)));
        if (!saved) throw new NotFoundException(`Report "${code}" not found`);
        def = ReportDefinition.parse(saved.definition);
      }
      return this.runInTx(tx, book, def, { asOf: p.asOf, costCenterId: p.costCenterId, branchIds });
    });
  }

  /** Create or replace a saved report (by code). The definition is test-run before saving. */
  save(ctx: RequestContext, input: SaveReportInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, input.bookId);
      if (SYSTEM_REPORTS[input.code]) throw new BadRequestException('That code is reserved for a built-in report');
      await this.runInTx(tx, book, input.definition, {}); // validates formulas and periods
      const [existing] = await tx.select().from(reportDefinitions).where(and(eq(reportDefinitions.bookId, book.id), eq(reportDefinitions.code, input.code)));
      if (existing) {
        await tx
          .update(reportDefinitions)
          .set({ name: input.name, description: input.description, definition: input.definition, updatedAt: new Date() })
          .where(eq(reportDefinitions.id, existing.id));
        return { id: existing.id, code: input.code };
      }
      const id = newId();
      await tx.insert(reportDefinitions).values({ id, tenantId: ctx.tenantId, bookId: book.id, code: input.code, name: input.name, description: input.description, definition: input.definition, createdBy: ctx.userId });
      return { id, code: input.code };
    });
  }

  removeSaved(ctx: RequestContext, code: string, bookId?: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, bookId);
      const res = await tx.delete(reportDefinitions).where(and(eq(reportDefinitions.bookId, book.id), eq(reportDefinitions.code, code))).returning({ id: reportDefinitions.id });
      if (!res.length) throw new NotFoundException('Saved report not found');
    });
  }

  /* ------------------------------------------------------------ fixed reports */

  /** Trial balance: opening, period movement and closing for every account, debit/credit columns. */
  trialBalance(ctx: RequestContext, ability: AppAbility, q: { bookId?: string | undefined; from?: string | undefined; to?: string | undefined; asOf?: string | undefined; hierarchy: boolean; costCenterId?: string | undefined } & BranchParam & SelectorParams) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, q.bookId);
      const branchIds = await this.scope(ctx, ability, book, q.branchId);
      const to = q.to ?? q.asOf ?? localToday(book.timeZone);
      const from = q.from ?? fiscalYearRange(fiscalYearStart(to, book.fiscalYearStartMonth), book.fiscalYearStartMonth).from;
      if (from > to) throw new BadRequestException('"from" must not be after "to"');
      const bal = await this.balances(tx, book.id, from, to, { branchIds, costCenterId: q.costCenterId });
      const accs = await this.accountInfo(tx, book.id);
      // optional selection (drill-down from a report row): only these posting accounts count
      const sel = selectorOf(q);
      const picked = sel ? new Set(selectAccounts(accs, sel).map((a) => a.id)) : null;
      const inScope = (a: AccountInfo) => !picked || picked.has(a.id);
      // narrowed to groups: show only those groups and their sub-groups, never their ancestors
      const scopePaths = sel?.accountIds?.map((id) => accs.find((a) => a.id === id)?.path).filter((p): p is string => !!p) ?? null;
      const groupInScope = (a: AccountInfo) => !scopePaths || scopePaths.some((p) => a.path.startsWith(p));

      const roll = (a: AccountInfo) => {
        const members = a.isGroup ? accs.filter((x) => !x.isGroup && inScope(x) && x.path.startsWith(a.path)) : inScope(a) ? [a] : [];
        return members.reduce(
          (s, m) => {
            const b = bal.get(m.id);
            return b ? { o: s.o.plus(b.opening), d: s.d.plus(b.debit), c: s.c.plus(b.credit) } : s;
          },
          { o: ZERO, d: ZERO, c: ZERO },
        );
      };
      const split = (v: Decimal) => ({ debit: v.isPositive() && !v.isZero() ? f2(v) : '0.00', credit: v.isNegative() ? f2(v.neg()) : '0.00' });

      const rows = [];
      const totals = { od: ZERO, oc: ZERO, d: ZERO, c: ZERO, cd: ZERO, cc: ZERO };
      for (const a of accs) {
        if (a.isGroup && !q.hierarchy) continue;
        if (!a.isGroup && !inScope(a)) continue;
        if (a.isGroup && !groupInScope(a)) continue;
        const { o, d, c } = roll(a);
        const close = o.plus(d).minus(c);
        if (o.isZero() && d.isZero() && c.isZero()) continue;
        const op = split(o);
        const cl = split(close);
        if (!a.isGroup) {
          totals.od = totals.od.plus(op.debit); totals.oc = totals.oc.plus(op.credit);
          totals.d = totals.d.plus(d); totals.c = totals.c.plus(c);
          totals.cd = totals.cd.plus(cl.debit); totals.cc = totals.cc.plus(cl.credit);
        }
        rows.push({
          accountId: a.id, code: a.code, name: a.name, type: a.type, isGroup: a.isGroup, level: a.depth,
          openingDebit: op.debit, openingCredit: op.credit, debit: f2(d), credit: f2(c), closingDebit: cl.debit, closingCredit: cl.credit,
        });
      }
      return {
        bookId: book.id, currency: book.baseCurrency, from, to, rows,
        totals: { openingDebit: f2(totals.od), openingCredit: f2(totals.oc), debit: f2(totals.d), credit: f2(totals.c), closingDebit: f2(totals.cd), closingCredit: f2(totals.cc) },
        balanced: totals.d.eq(totals.c) && totals.cd.eq(totals.cc),
      };
    });
  }

  /** Account statement with running balance (a group includes all its sub-accounts). */
  ledger(ctx: RequestContext, ability: AppAbility, q: { bookId?: string | undefined; accountId: string; from?: string | undefined; to?: string | undefined; limit: number; costCenterId?: string | undefined } & BranchParam) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, q.bookId);
      const branchIds = await this.scope(ctx, ability, book, q.branchId);
      const [acc] = await tx.select().from(accounts).where(and(eq(accounts.id, q.accountId), eq(accounts.bookId, book.id)));
      if (!acc) throw new NotFoundException('Account not found');
      const to = q.to ?? localToday(book.timeZone);
      const from = q.from ?? fiscalYearRange(fiscalYearStart(to, book.fiscalYearStartMonth), book.fiscalYearStartMonth).from;
      const sign = DEBIT_NORMAL.includes(acc.type) ? 1 : -1;
      const filt = sql`${BranchesService.filter('l', branchIds)}
        and (${q.costCenterId ?? null}::uuid is null or l.cost_center_id = ${q.costCenterId ?? null}::uuid)`;

      const [open] = (await tx.execute<{ net: string }>(sql`
        select coalesce(sum(l.debit - l.credit), 0) as net
          from accounting.journal_lines l join accounting.journals j on j.id = l.journal_id
          join accounting.accounts a on a.id = l.account_id
         where j.book_id = ${book.id} and j.status in ('posted', 'reversed') and a.path like ${acc.path + '%'}
           and j.date < ${from}::date and ${filt}`)).rows;

      const lines = await tx.execute<{
        journal_id: string; number: string; date: string; journal_type: string; memo: string; reference: string | null;
        account_code: string; account_name: string; description: string | null; debit: string; credit: string; status: string;
      }>(sql`
        select j.id as journal_id, j.number, to_char(j.date, 'YYYY-MM-DD') as date, j.journal_type, j.memo, j.reference, j.status,
               a.code as account_code, a.name as account_name, l.description, l.debit, l.credit
          from accounting.journal_lines l join accounting.journals j on j.id = l.journal_id
          join accounting.accounts a on a.id = l.account_id
         where j.book_id = ${book.id} and j.status in ('posted', 'reversed') and a.path like ${acc.path + '%'}
           and j.date between ${from}::date and ${to}::date and ${filt}
         order by j.date, j.number, l.line_no
         limit ${q.limit + 1}`);

      let running = new Decimal(open?.net ?? 0);
      const opening = running;
      let dr = ZERO;
      let cr = ZERO;
      const entries = lines.rows.slice(0, q.limit).map((r) => {
        running = running.plus(r.debit).minus(r.credit);
        dr = dr.plus(r.debit);
        cr = cr.plus(r.credit);
        return {
          journalId: r.journal_id, number: r.number, date: r.date, journalType: r.journal_type, memo: r.memo, reference: r.reference,
          status: r.status, accountCode: r.account_code, accountName: r.account_name, description: r.description,
          debit: f2(new Decimal(r.debit)), credit: f2(new Decimal(r.credit)), balance: f2(running.times(sign)),
        };
      });
      return {
        account: { id: acc.id, code: acc.code, name: acc.name, type: acc.type, isGroup: acc.isGroup },
        currency: book.baseCurrency, from, to,
        openingBalance: f2(opening.times(sign)),
        totalDebit: f2(dr), totalCredit: f2(cr),
        closingBalance: f2(running.times(sign)),
        entries,
        truncated: lines.rows.length > q.limit,
      };
    });
  }

  /** Numbers for the home screen. */
  /**
   * Receipt & Payment statement for the chosen cash/bank accounts. Opening and closing balances
   * per money account; receipts and payments by the other side's account, grouped by its parent.
   */
  receiptsPayments(ctx: RequestContext, ability: AppAbility, q: ReceiptsPaymentsQuery): Promise<ReceiptsPaymentsResult> {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, q.bookId);
      const branchIds = await this.scope(ctx, ability, book, q.branchId);
      const all = await tx.select().from(accounts).where(eq(accounts.bookId, book.id)).orderBy(asc(accounts.code));
      const byId = new Map(all.map((a) => [a.id, a]));
      const picked = new Set(q.accountIds ?? []);
      const moneyAccs = all.filter((a) => !a.isGroup && (a.subtype === 'cash' || a.subtype === 'bank')
        && (q.mode === 'all' || a.subtype === q.mode) && (!picked.size || picked.has(a.id)));
      if (picked.size && moneyAccs.length !== picked.size) throw new BadRequestException('accountIds must be cash or bank accounts of this book');
      const money = new Set(moneyAccs.map((a) => a.id));
      const ids = [...money];
      if (q.costCenterId) {
        const [cc] = await tx.select({ id: costCenters.id }).from(costCenters).where(and(eq(costCenters.id, q.costCenterId), eq(costCenters.bookId, book.id)));
        if (!cc) throw new BadRequestException('costCenterId is not a cost centre of this book');
      }
      const idList = sql.join(ids.map((id) => sql`${id}::uuid`), sql`, `);
      // a cost centre narrows the money-account lines only; the other side of each entry is taken whole
      const ccOn = (alias: string) => sql`${q.costCenterId ? sql`and ${sql.raw(alias)}.cost_center_id = ${q.costCenterId}::uuid` : sql``} and ${BranchesService.filter(alias, branchIds)}`;

      const bal = ids.length
        ? (await tx.execute<{ account_id: string; opening: string; movement: string }>(sql`
            select l.account_id,
                   coalesce(sum(case when j.date < ${q.from}::date then l.debit - l.credit end), 0) as opening,
                   coalesce(sum(case when j.date >= ${q.from}::date then l.debit - l.credit end), 0) as movement
              from accounting.journal_lines l join accounting.journals j on j.id = l.journal_id
             where j.book_id = ${book.id} and j.status in ('posted', 'reversed') and j.date <= ${q.to}::date
               and l.account_id in (${idList}) ${ccOn('l')}
             group by l.account_id`)).rows
        : [];
      const balOf = new Map(bal.map((b) => [b.account_id, b]));

      // every line of every journal in the period that touches a money account
      const lines = ids.length
        ? (await tx.execute<{ journal_id: string; account_id: string; debit: string; credit: string }>(sql`
            select l.journal_id, l.account_id, sum(l.debit) as debit, sum(l.credit) as credit
              from accounting.journal_lines l join accounting.journals j on j.id = l.journal_id
             where j.book_id = ${book.id} and j.status in ('posted', 'reversed') and j.date between ${q.from}::date and ${q.to}::date
               and exists (select 1 from accounting.journal_lines m where m.journal_id = j.id
                            and m.account_id in (${idList}) ${ccOn('m')})
               and (l.account_id not in (${idList}) ${q.costCenterId ? sql`or l.cost_center_id = ${q.costCenterId}::uuid` : sql`or true`})
               and ${BranchesService.filter('l', branchIds)}
             group by l.journal_id, l.account_id`)).rows
        : [];
      const rpLines = lines.map((l) => ({ journalId: l.journal_id, accountId: l.account_id, debit: l.debit, credit: l.credit }));
      const { receipts, payments } = allocateCashMovements(rpLines, money);

      const group = (m: Map<string, Decimal>): RpGroup[] => {
        const groups = new Map<string, RpGroup & { sum: Decimal }>();
        for (const [id, amt] of m) {
          if (amt.isZero()) continue;
          const a = byId.get(id)!;
          const p = a.parentId ? byId.get(a.parentId) : undefined;
          const key = p?.id ?? '';
          const g = groups.get(key) ?? { id: p?.id ?? null, code: p?.code ?? '', name: p?.name ?? 'Other accounts', total: '0', sum: ZERO, accounts: [] };
          g.sum = g.sum.plus(amt);
          g.accounts.push({ id: a.id, code: a.code, name: a.name, amount: f2(amt) });
          groups.set(key, g);
        }
        return [...groups.values()]
          .sort((x, y) => x.code.localeCompare(y.code))
          .map(({ sum, ...g }) => ({ ...g, total: f2(sum), accounts: g.accounts.sort((x, y) => x.code.localeCompare(y.code)) }));
      };
      const sum = (m: Map<string, Decimal>) => [...m.values()].reduce((s, v) => s.plus(v), ZERO);
      const moneyAccounts = moneyAccs.map((a) => {
        const b = balOf.get(a.id);
        const opening = new Decimal(b?.opening ?? 0);
        return { id: a.id, code: a.code, name: a.name, subtype: a.subtype!, opening: f2(opening), closing: f2(opening.plus(b?.movement ?? 0)) };
      });
      const openingTotal = moneyAccounts.reduce((s, a) => s.plus(a.opening), ZERO);
      const closingTotal = moneyAccounts.reduce((s, a) => s.plus(a.closing), ZERO);
      return {
        from: q.from,
        to: q.to,
        moneyAccounts,
        openingTotal: f2(openingTotal),
        closingTotal: f2(closingTotal),
        receipts: group(receipts),
        payments: group(payments),
        receiptsTotal: f2(sum(receipts)),
        paymentsTotal: f2(sum(payments)),
        grandTotal: f2(openingTotal.plus(sum(receipts))),
        split: moneyAccs.map((acc) => {
          // this account alone is "money"; the other chosen accounts become ordinary counter-accounts
          const r = allocateCashMovements(rpLines, new Set([acc.id]));
          return { moneyAccountId: acc.id, receipts: group(r.receipts), payments: group(r.payments), receiptsTotal: f2(sum(r.receipts)), paymentsTotal: f2(sum(r.payments)) };
        }),
      };
    });
  }

  dashboard(ctx: RequestContext, ability: AppAbility, bookId?: string, branchId?: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, bookId);
      const branchIds = await this.scope(ctx, ability, book, branchId);
      const today = localToday(book.timeZone);
      const accs = await this.accountInfo(tx, book.id);
      const all = await this.balances(tx, book.id, null, today, { branchIds });
      const closing = (pred: (a: AccountInfo) => boolean, credit = false) =>
        f2(accs.filter((a) => !a.isGroup && pred(a)).reduce((s, a) => {
          const b = all.get(a.id);
          const v = b ? b.opening.plus(b.debit).minus(b.credit) : ZERO;
          return s.plus(credit ? v.neg() : v);
        }, ZERO));

      // income vs expense for the last six calendar months (including this one)
      const [ty, tm] = today.split('-').map(Number) as [number, number];
      const months = [];
      const spent = new Map<string, Decimal>(); // expense per account across the six months
      const isMoney = (a: AccountInfo) => a.subtype === 'cash' || a.subtype === 'bank';
      for (let i = 5; i >= 0; i--) {
        const idx = ty * 12 + (tm - 1) - i;
        const [y, m] = [Math.floor(idx / 12), (idx % 12) + 1];
        const from = `${y}-${String(m).padStart(2, '0')}-01`;
        const to = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
        const b = await this.balances(tx, book.id, from, to, { branchIds });
        const net = (type: string, credit: boolean) =>
          accs.filter((a) => !a.isGroup && a.type === type).reduce((sum, a) => {
            const x = b.get(a.id);
            const v = x ? x.debit.minus(x.credit) : ZERO;
            return sum.plus(credit ? v.neg() : v);
          }, ZERO);
        for (const a of accs) {
          if (a.isGroup || a.type !== 'expense') continue;
          const x = b.get(a.id);
          if (x) spent.set(a.id, (spent.get(a.id) ?? ZERO).plus(x.debit.minus(x.credit)));
        }
        // cash & bank on the last day of the month (today for the current one)
        const end = to < today ? to : today;
        const upTo = await this.balances(tx, book.id, null, end, { branchIds });
        const cash = accs.filter((a) => !a.isGroup && isMoney(a)).reduce((sum, a) => {
          const x = upTo.get(a.id);
          return x ? sum.plus(x.opening.plus(x.debit).minus(x.credit)) : sum;
        }, ZERO);
        const label = new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en', { month: 'short', year: 'numeric', timeZone: 'UTC' });
        months.push({ month: label, from, to, income: f2(net('income', true)), expense: f2(net('expense', false)), cash: f2(cash) });
      }
      return {
        currency: book.baseCurrency,
        asOf: today,
        cashAndBank: closing((a) => a.subtype === 'cash' || a.subtype === 'bank'),
        receivables: closing((a) => a.subtype === 'receivable'),
        payables: closing((a) => a.subtype === 'payable', true),
        months,
        /** The biggest expense accounts over the same six months, largest first. */
        topExpenses: accs
          .filter((a) => spent.has(a.id) && spent.get(a.id)!.gt(0))
          .map((a) => ({ accountId: a.id, code: a.code, name: a.name, amount: f2(spent.get(a.id)!) }))
          .sort((x, y) => Number(y.amount) - Number(x.amount)),
      };
    });
  }
}

/** CSV of the receipt & payment statement, laid out like the chosen view. */
export function receiptsPaymentsToCsv(r: ReceiptsPaymentsResult, view: RpView = 'merged'): string {
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const title = `Receipts & Payments ${r.from} to ${r.to}`;
  const out: string[][] = [];
  if (view === 'split') {
    const t = rpSplitTable(r);
    const cols = t.columns.map((c) => c.id);
    const line = (code: string, name: string, vals: Record<string, string>, total: string) => out.push([code, name, ...cols.map((id) => vals[id] ?? ''), total]);
    out.push([title], ['Code', 'Particulars', ...t.columns.map((c) => `${c.code} ${c.name}`), 'Total']);
    line('', 'Opening balance', t.opening, t.openingTotal);
    out.push(['', 'RECEIPTS']);
    t.receipts.forEach((x) => line(x.code, x.name, x.amounts, x.total));
    line('', 'Total receipts', t.receiptsTotals, t.receiptsTotal);
    out.push(['', 'PAYMENTS']);
    t.payments.forEach((x) => line(x.code, x.name, x.amounts, x.total));
    line('', 'Total payments', t.paymentsTotals, t.paymentsTotal);
    line('', 'Closing balance', t.closing, t.closingTotal);
  } else if (view === 'continuous') {
    out.push([title], ['Section', 'Code', 'Account', 'Amount', 'Balance']);
    const label = { opening: 'Opening balance', receipt: 'Receipt', payment: 'Payment', closing: 'Closing balance' } as const;
    rpContinuous(r).forEach((x) => out.push([label[x.kind], x.code, x.name, x.amount, x.balance ?? '']));
    out.push(['Total receipts', '', '', r.receiptsTotal, ''], ['Total payments', '', '', r.paymentsTotal, '']);
  } else {
    out.push([title, 'Amount'], [], ['RECEIPTS', '']);
    r.moneyAccounts.forEach((a) => out.push([`Opening balance: ${a.code} ${a.name}`, a.opening]));
    const side = (groups: RpGroup[]) => groups.forEach((g) => {
      out.push([`${g.code} ${g.name}`, g.total]);
      g.accounts.forEach((a) => out.push([`  ${a.code} ${a.name}`, a.amount]));
    });
    side(r.receipts);
    out.push(['Total', r.grandTotal], [], ['PAYMENTS', '']);
    side(r.payments);
    r.moneyAccounts.forEach((a) => out.push([`Closing balance: ${a.code} ${a.name}`, a.closing]));
    out.push(['Total', r.grandTotal]);
  }
  return out.map((row) => row.map(esc).join(',')).join('\n') + '\n';
}

export interface SelectorParams {
  types?: string[] | undefined; subtypes?: string[] | undefined; excludeSubtypes?: string[] | undefined;
  accountIds?: string[] | undefined; codeFrom?: string | undefined; codeTo?: string | undefined;
}
function selectorOf(q: SelectorParams): AccountSelector | null {
  const sel: AccountSelector = {};
  if (q.types?.length) sel.types = q.types as AccountSelector['types'];
  if (q.subtypes?.length) sel.subtypes = q.subtypes as AccountSelector['subtypes'];
  if (q.excludeSubtypes?.length) sel.excludeSubtypes = q.excludeSubtypes as AccountSelector['excludeSubtypes'];
  if (q.accountIds?.length) sel.accountIds = q.accountIds;
  if (q.codeFrom) sel.codeFrom = q.codeFrom;
  if (q.codeTo) sel.codeTo = q.codeTo;
  return Object.keys(sel).length ? sel : null;
}

function defaultLabel(r: { from: string | null; to: string }) {
  return r.from ? `${r.from} to ${r.to}` : `As at ${r.to}`;
}

/** CSV for spreadsheets. Indentation shows the hierarchy. */
export function reportToCsv(r: ReportResult): string {
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = [[r.title, ...r.columns.map((c) => c.label)].map(esc).join(',')];
  for (const row of r.rows) {
    lines.push([`${'  '.repeat(row.level)}${row.accountCode ? `${row.accountCode} ` : ''}${row.label}`, ...r.columns.map((c) => row.values[c.key] ?? '')].map(esc).join(','));
  }
  return lines.join('\n') + '\n';
}
