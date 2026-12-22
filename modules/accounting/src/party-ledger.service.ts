import { Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { Decimal } from 'decimal.js';
import type { AppAbility } from '@erp/authz';
import { DATABASE, type Db, newId, type RequestContext, type Tx } from '@erp/platform';
import {
  AGEING_BUCKETS, type AgeingBucket, type JournalType, type PartyBalancesQuery, type PartySide, type PartyStatementQuery, type SavePartyAccountsInput,
} from '@erp/accounting-contracts';
import { PARTIES_API, type PartiesApi, type PartyInfo } from '@erp/parties-contracts';
import { type Book, BooksService } from './books.service.js';
import { BranchesService } from './branches.service.js';
import { accounts, partyAccounts } from './db/schema.js';
import { fiscalYearRange, fiscalYearStart, localToday } from './engine/periods.js';
import type { LineData } from './journals.service.js';

const ZERO = new Decimal(0);
const f2 = (d: Decimal) => d.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
const DAY = 86_400_000;
const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / DAY);
const addDays = (iso: string, n: number) => new Date(Date.parse(iso) + n * DAY).toISOString().slice(0, 10);

/** Where a kind's default control account is found, or how it is made the first time it is needed. */
const SIDE = {
  customer: { subtype: 'receivable', type: 'asset' as const, preferred: ['1130', '1131', '1135'], create: { codes: ['1131', '1132', '1136'], name: 'Trade Receivables', parent: ['1130', '1100'] }, label: 'customer' },
  supplier: { subtype: 'payable', type: 'liability' as const, preferred: ['2110', '2111', '2115'], create: { codes: ['2111', '2112', '2116'], name: 'Trade Payables', parent: ['2110', '2100'] }, label: 'supplier' },
};

/** Which kind of party an entry of this type usually deals with. */
const SIDE_OF: Partial<Record<JournalType, PartySide>> = { sales: 'customer', receipt: 'customer', purchase: 'supplier', payment: 'supplier' };

/**
 * Customers and suppliers in the books. Each party group has a control account per book (Trade Debtors,
 * Medicine Suppliers…); journal lines on it name the party. Balances, statements and ageing are read
 * from those lines, so there is one ledger account per group instead of one per customer.
 */
@Injectable()
export class PartyLedgerService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(PARTIES_API) private readonly parties: PartiesApi,
    private readonly books: BooksService,
    private readonly branches: BranchesService,
  ) {}

  /* ------------------------------------------------------------------ lines */

  /**
   * Fill in the control account of lines that name only a party, and check party lines:
   * the party exists (and, for manual entries, is active), its line is on a receivable or payable account,
   * and a manual line on a control account says whose it is.
   */
  async prepareLines(tx: Tx, ctx: RequestContext, book: Book, lines: LineData[], opts: { manual: boolean; journalType: JournalType }): Promise<LineData[]> {
    const partyIds = [...new Set(lines.map((l) => l.partyId).filter((x): x is string => !!x))];
    const controls = await tx.select().from(partyAccounts).where(eq(partyAccounts.bookId, book.id));
    if (!partyIds.length && !controls.length) return lines;
    const parties = new Map((await this.parties.get(ctx, partyIds)).map((p) => [p.id, p]));
    const problems: string[] = [];
    const out: LineData[] = [];
    for (const [i, l] of lines.entries()) {
      const party = l.partyId ? parties.get(l.partyId) : undefined;
      if (l.partyId && !party) { problems.push(`line ${i + 1}: customer/supplier not found`); out.push(l); continue; }
      if (party && opts.manual && !party.isActive) problems.push(`line ${i + 1}: ${party.name} is inactive`);
      let accountId = l.accountId;
      if (!accountId && party) {
        const side = this.sideFor(party, opts.journalType, new Decimal(l.debit || 0).gt(0));
        accountId = await this.controlAccount(tx, ctx, book, side, side === 'customer' ? party.customerGroupId : party.supplierGroupId, controls);
      }
      out.push({ ...l, accountId });
    }
    const accIds = [...new Set(out.map((l) => l.accountId).filter(Boolean))];
    const accs = accIds.length ? await tx.select().from(accounts).where(and(eq(accounts.bookId, book.id), inArray(accounts.id, accIds))) : [];
    const byId = new Map(accs.map((a) => [a.id, a]));
    const control = new Map(controls.map((c) => [c.accountId, c.kind]));
    out.forEach((l, i) => {
      const a = byId.get(l.accountId);
      if (!a) return; // reported by the journal checks
      if (l.partyId && parties.has(l.partyId) && !control.has(a.id) && a.subtype !== 'receivable' && a.subtype !== 'payable') {
        problems.push(`line ${i + 1}: ${a.code} ${a.name} is not a customer or supplier account; leave the account empty to use the party's control account`);
      }
      if (!l.partyId && opts.manual && control.has(a.id)) {
        problems.push(`line ${i + 1}: ${a.code} ${a.name} is a ${control.get(a.id)} control account; choose the ${control.get(a.id)}`);
      }
    });
    if (problems.length) throw new UnprocessableEntityException({ message: 'Invalid journal lines', issues: problems });
    return out;
  }

  private sideFor(p: PartyInfo, journalType: JournalType, debit: boolean): PartySide {
    if (p.isCustomer && !p.isSupplier) return 'customer';
    if (p.isSupplier && !p.isCustomer) return 'supplier';
    // both: the entry type says which; otherwise a debit is a sale, a credit a purchase
    return SIDE_OF[journalType] ?? (debit ? 'customer' : 'supplier');
  }

  /** The group's account, else the book's default for the kind, else the standard account (found or made). */
  async controlAccount(tx: Tx, ctx: RequestContext, book: Book, side: PartySide, groupId: string | null, rows?: (typeof partyAccounts.$inferSelect)[]): Promise<string> {
    const cells = rows ?? (await tx.select().from(partyAccounts).where(eq(partyAccounts.bookId, book.id)));
    const hit = (groupId && cells.find((c) => c.kind === side && c.partyGroupId === groupId)) || cells.find((c) => c.kind === side && !c.partyGroupId);
    if (hit) return hit.accountId;
    const id = await this.ensureDefault(tx, ctx, book, side);
    cells.push({ tenantId: ctx.tenantId, bookId: book.id, kind: side, partyGroupId: null, accountId: id, updatedAt: new Date() });
    return id;
  }

  private async ensureDefault(tx: Tx, ctx: RequestContext, book: Book, side: PartySide): Promise<string> {
    const def = SIDE[side];
    const all = await tx.select({ id: accounts.id, code: accounts.code, name: accounts.name, isGroup: accounts.isGroup, isActive: accounts.isActive, subtype: accounts.subtype })
      .from(accounts).where(eq(accounts.bookId, book.id)).orderBy(asc(accounts.code));
    const usable = all.filter((a) => !a.isGroup && a.isActive && a.subtype === def.subtype);
    let found = def.preferred.map((c) => usable.find((a) => a.code === c)).find(Boolean) ?? usable[0];
    if (!found) {
      const taken = new Set(all.map((a) => a.code));
      const code = def.create.codes.find((c) => !taken.has(c)) ?? `${def.create.codes[0]}-${newId().slice(-3)}`;
      const parent = def.create.parent.map((c) => all.find((a) => a.code === c && a.isGroup)).find(Boolean);
      found = { id: newId(), code, name: def.create.name, isGroup: false, isActive: true, subtype: def.subtype };
      await tx.insert(accounts).values({
        id: found.id, tenantId: ctx.tenantId, bookId: book.id, code, name: def.create.name, type: def.type, subtype: def.subtype,
        parentId: parent?.id ?? null, isGroup: false, isActive: true, allowManualEntries: true, path: '', depth: 0,
      });
    }
    await tx.insert(partyAccounts).values({ tenantId: ctx.tenantId, bookId: book.id, kind: side, partyGroupId: null, accountId: found.id }).onConflictDoNothing();
    return found.id;
  }

  /* ------------------------------------------------------------------ setup grid */

  partyAccounts(ctx: RequestContext, bookId?: string | null) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, bookId);
      return this.gridOf(tx, ctx, book);
    });
  }

  private async gridOf(tx: Tx, ctx: RequestContext, book: Book) {
    const rows = await tx.select().from(partyAccounts).where(eq(partyAccounts.bookId, book.id));
    return { bookId: book.id, groups: await this.parties.groups(ctx), cells: rows.map((r) => ({ kind: r.kind, groupId: r.partyGroupId, accountId: r.accountId })) };
  }

  savePartyAccounts(ctx: RequestContext, input: SavePartyAccountsInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, input.bookId);
      const groups = new Map((await this.parties.groups(ctx)).map((g) => [g.id, g]));
      const ids = [...new Set(input.cells.map((c) => c.accountId).filter((x): x is string => !!x))];
      const accs = ids.length ? await tx.select().from(accounts).where(and(eq(accounts.bookId, book.id), inArray(accounts.id, ids))) : [];
      const byId = new Map(accs.map((a) => [a.id, a]));
      for (const c of input.cells) {
        if (c.groupId) {
          const g = groups.get(c.groupId);
          if (!g) throw new UnprocessableEntityException('A group no longer exists');
          if (g.kind !== c.kind) throw new UnprocessableEntityException(`${g.name} is a ${g.kind} group`);
        }
        const at = and(eq(partyAccounts.bookId, book.id), eq(partyAccounts.kind, c.kind), c.groupId ? eq(partyAccounts.partyGroupId, c.groupId) : isNull(partyAccounts.partyGroupId));
        await tx.delete(partyAccounts).where(at);
        if (!c.accountId) continue;
        const a = byId.get(c.accountId);
        if (!a) throw new UnprocessableEntityException('An account is not in this book');
        if (a.isGroup) throw new UnprocessableEntityException(`${a.code} ${a.name} is a group; pick an account under it`);
        if (!a.isActive) throw new UnprocessableEntityException(`${a.code} ${a.name} is inactive`);
        if (a.subtype !== SIDE[c.kind].subtype) {
          throw new UnprocessableEntityException(`${a.code} ${a.name} is not a ${SIDE[c.kind].subtype} account; ${c.kind} balances belong on a ${SIDE[c.kind].subtype} account`);
        }
        await tx.insert(partyAccounts).values({ tenantId: ctx.tenantId, bookId: book.id, kind: c.kind, partyGroupId: c.groupId, accountId: c.accountId });
      }
      return this.gridOf(tx, ctx, book);
    });
  }

  fillPartyAccounts(ctx: RequestContext, bookId?: string | null) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, bookId);
      const have = new Set((await tx.select().from(partyAccounts).where(and(eq(partyAccounts.bookId, book.id), isNull(partyAccounts.partyGroupId)))).map((r) => r.kind));
      for (const side of ['customer', 'supplier'] as const) if (!have.has(side)) await this.ensureDefault(tx, ctx, book, side);
      return this.gridOf(tx, ctx, book);
    });
  }

  /* ------------------------------------------------------------------ reports */

  /**
   * What each customer owes (or each supplier is owed) on a date, aged by how long past due.
   * Payments settle the oldest invoices first, so what is left is the most recent ones.
   */
  balances(ctx: RequestContext, ability: AppAbility, q: PartyBalancesQuery) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, q.bookId);
      const branchIds = await this.branches.scope(ctx, ability, 'accounting.report:read', book, q.branchId);
      const asOf = q.asOf ?? localToday(book.timeZone);
      const customer = q.kind === 'customer';
      // customers sit on asset accounts, suppliers on liability accounts (a party can be both)
      const type = customer ? 'asset' : 'liability';
      const base = sql`j.book_id = ${book.id} and j.status in ('posted', 'reversed') and l.party_id is not null
        and j.date <= ${asOf}::date and a.type = ${type} and ${BranchesService.filter('l', branchIds)}`;
      const sums = await tx.execute<{ party_id: string; dr: string; cr: string; last_date: string }>(sql`
        select l.party_id, sum(l.debit) as dr, sum(l.credit) as cr, to_char(max(j.date), 'YYYY-MM-DD') as last_date
          from accounting.journal_lines l join accounting.journals j on j.id = l.journal_id join accounting.accounts a on a.id = l.account_id
         where ${base} group by l.party_id`);
      const ups = await tx.execute<{ party_id: string; date: string; amount: string }>(sql`
        select l.party_id, to_char(j.date, 'YYYY-MM-DD') as date, sum(${customer ? sql`l.debit` : sql`l.credit`}) as amount
          from accounting.journal_lines l join accounting.journals j on j.id = l.journal_id join accounting.accounts a on a.id = l.account_id
         where ${base} and ${customer ? sql`l.debit` : sql`l.credit`} > 0
         group by l.party_id, j.date order by l.party_id, j.date desc`);
      const increases = new Map<string, { date: string; amount: Decimal }[]>();
      for (const r of ups.rows) increases.set(r.party_id, [...(increases.get(r.party_id) ?? []), { date: r.date, amount: new Decimal(r.amount) }]);

      const groups = new Map((await this.parties.groups(ctx)).map((g) => [g.id, g]));
      const bySum = new Map(sums.rows.map((r) => [r.party_id, r]));
      const parties = q.partyId ? await this.parties.get(ctx, [q.partyId]) : q.all ? await this.parties.list(ctx, { kind: q.kind }) : await this.parties.get(ctx, [...bySum.keys()]);
      const term = q.search?.toLowerCase();
      const totals = { balance: ZERO, ...Object.fromEntries(AGEING_BUCKETS.map((b) => [b, ZERO])) } as Record<'balance' | AgeingBucket, Decimal>;
      const rows = parties
        .filter((p) => {
          const groupId = customer ? p.customerGroupId : p.supplierGroupId;
          if (q.groupId && groupId !== q.groupId) return false;
          if (term && !p.name.toLowerCase().includes(term) && !p.code.toLowerCase().includes(term)) return false;
          return q.all || q.partyId ? true : bySum.has(p.id);
        })
        .map((p) => {
          const s = bySum.get(p.id);
          const dr = new Decimal(s?.dr ?? 0);
          const cr = new Decimal(s?.cr ?? 0);
          const balance = customer ? dr.minus(cr) : cr.minus(dr);
          const buckets = Object.fromEntries(AGEING_BUCKETS.map((b) => [b, ZERO])) as Record<AgeingBucket, Decimal>;
          if (balance.gt(0)) {
            // what is still open is the most recent invoices; anything beyond them (opening balances) is the oldest
            let left = balance;
            const list = increases.get(p.id) ?? [];
            for (const inc of list) {
              if (left.lte(0)) break;
              const take = Decimal.min(left, inc.amount);
              buckets[bucketOf(days(addDays(inc.date, p.creditDays), asOf))] = buckets[bucketOf(days(addDays(inc.date, p.creditDays), asOf))].plus(take);
              left = left.minus(take);
            }
            if (left.gt(0)) buckets.d90plus = buckets.d90plus.plus(left);
          } else if (balance.lt(0)) {
            buckets.notDue = balance; // paid in advance
          }
          totals.balance = totals.balance.plus(balance);
          for (const b of AGEING_BUCKETS) totals[b] = totals[b].plus(buckets[b]);
          const groupId = customer ? p.customerGroupId : p.supplierGroupId;
          const limit = p.creditLimit ? new Decimal(p.creditLimit) : null;
          return {
            partyId: p.id, code: p.code, name: p.name, isActive: p.isActive,
            groupId, groupName: groupId ? groups.get(groupId)?.name ?? null : null,
            creditDays: p.creditDays, creditLimit: limit ? f2(limit) : null, overLimit: !!limit && customer && balance.gt(limit),
            debit: f2(dr), credit: f2(cr), balance: f2(balance),
            ageing: Object.fromEntries(AGEING_BUCKETS.map((b) => [b, f2(buckets[b])])) as Record<AgeingBucket, string>,
            lastDate: s?.last_date ?? null,
          };
        })
        .sort((a, b) => Number(b.balance) - Number(a.balance) || a.name.localeCompare(b.name));
      return {
        bookId: book.id, kind: q.kind, asOf, currency: book.baseCurrency, rows,
        totals: { balance: f2(totals.balance), ageing: Object.fromEntries(AGEING_BUCKETS.map((b) => [b, f2(totals[b])])) as Record<AgeingBucket, string> },
      };
    });
  }

  /** Every entry with a party, with running balance (customers: what they owe; suppliers: what is owed to them). */
  statement(ctx: RequestContext, ability: AppAbility, partyId: string, q: PartyStatementQuery) {
    return this.db.withTenant(ctx, async (tx) => {
      const [party] = await this.parties.get(ctx, [partyId]);
      if (!party) throw new NotFoundException('Customer/supplier not found');
      const book = await this.books.resolve(tx, q.bookId);
      const branchIds = await this.branches.scope(ctx, ability, 'accounting.report:read', book, q.branchId);
      const to = q.to ?? localToday(book.timeZone);
      const from = q.from ?? fiscalYearRange(fiscalYearStart(to, book.fiscalYearStartMonth), book.fiscalYearStartMonth).from;
      // a customer's balance is what they owe (debit); a supplier-only party's is what we owe them (credit)
      const sign = party.isCustomer ? 1 : -1;
      const base = sql`j.book_id = ${book.id} and j.status in ('posted', 'reversed') and l.party_id = ${partyId}::uuid and ${BranchesService.filter('l', branchIds)}`;
      const [open] = (await tx.execute<{ net: string }>(sql`
        select coalesce(sum(l.debit - l.credit), 0) as net
          from accounting.journal_lines l join accounting.journals j on j.id = l.journal_id
         where ${base} and j.date < ${from}::date`)).rows;
      const lines = await tx.execute<{
        journal_id: string; number: string; date: string; journal_type: string; memo: string; reference: string | null; status: string;
        account_code: string; account_name: string; description: string | null; debit: string; credit: string; branch_id: string | null;
      }>(sql`
        select j.id as journal_id, j.number, to_char(j.date, 'YYYY-MM-DD') as date, j.journal_type, j.memo, j.reference, j.status,
               a.code as account_code, a.name as account_name, l.description, l.debit, l.credit, l.branch_id
          from accounting.journal_lines l join accounting.journals j on j.id = l.journal_id join accounting.accounts a on a.id = l.account_id
         where ${base} and j.date between ${from}::date and ${to}::date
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
          journalId: r.journal_id, number: r.number, date: r.date, journalType: r.journal_type, memo: r.memo, reference: r.reference, status: r.status,
          accountCode: r.account_code, accountName: r.account_name, description: r.description, branchId: r.branch_id,
          debit: f2(new Decimal(r.debit)), credit: f2(new Decimal(r.credit)), balance: f2(running.times(sign)),
        };
      });
      return {
        party: { id: party.id, code: party.code, name: party.name, isCustomer: party.isCustomer, isSupplier: party.isSupplier, creditDays: party.creditDays, creditLimit: party.creditLimit },
        bookId: book.id, currency: book.baseCurrency, from, to, balanceSide: sign > 0 ? 'debit' : 'credit',
        openingBalance: f2(opening.times(sign)), totalDebit: f2(dr), totalCredit: f2(cr), closingBalance: f2(running.times(sign)),
        entries, truncated: lines.rows.length > q.limit,
      };
    });
  }
}

function bucketOf(overdue: number): AgeingBucket {
  if (overdue <= 0) return 'notDue';
  if (overdue <= 30) return 'd1_30';
  if (overdue <= 60) return 'd31_60';
  if (overdue <= 90) return 'd61_90';
  return 'd90plus';
}
