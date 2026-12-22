import { ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { AppAbility } from '@erp/authz';
import { DATABASE, type Db, newId, type RequestContext, type Tx } from '@erp/platform';
import { ORG_API, type OrgApi } from '@erp/org-contracts';
import { type BookSettings, resolveSettings, type SetupInput, type UpdateBookSettingsInput, UpdateBookSettingsInput as SettingsSchema } from '@erp/accounting-contracts';
import { STANDARD_COA, STANDARD_DEFAULTS } from './coa-template.js';
import { BranchesService } from './branches.service.js';
import { accounts, books, costCenters, fiscalPeriods, journals as journalsTable } from './db/schema.js';
import { fiscalMonths, fiscalYearLabel, fiscalYearStart, localToday } from './engine/periods.js';

export type Book = typeof books.$inferSelect;

@Injectable()
export class BooksService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(ORG_API) private readonly org: OrgApi,
    private readonly branches: BranchesService,
  ) {}

  /** The requested book, or the tenant's default one. */
  async resolve(tx: Tx, bookId?: string | null): Promise<Book> {
    const [book] = bookId
      ? await tx.select().from(books).where(eq(books.id, bookId))
      : await tx.select().from(books).where(eq(books.isDefault, true));
    if (!book) {
      throw new NotFoundException(bookId ? 'Book not found' : 'Accounting is not set up yet. Run setup first (POST /v1/accounting/setup).');
    }
    return book;
  }

  /** The books of the companies the user can see, each with its company and branches. */
  list(ctx: RequestContext, ability: AppAbility) {
    return this.db.withTenant(ctx, async (tx) => {
      await this.sync(tx, ctx);
      const rows = await tx.select().from(books).orderBy(asc(books.createdAt));
      const companies = new Map((await this.org.companies(ctx)).map((c) => [c.id, c]));
      const out = [];
      for (const { tenantId: _t, ...b } of rows) {
        // a closed company's book stays in the database but out of the way
        if (!b.isDefault && b.companyId && companies.get(b.companyId)?.isActive === false) continue;
        const allowed = await this.branches.allowed(ctx, ability, 'accounting.book:read', b as Book);
        if (allowed && !allowed.length) continue;
        const branches = (await this.branches.of(ctx, b as Book)).filter((x) => !allowed || allowed.includes(x.id));
        out.push({
          ...b, settings: resolveSettings(b.settings), today: localToday(b.timeZone),
          companyName: b.companyId ? companies.get(b.companyId)?.name ?? null : null,
          /** Branches of the company this user may see; `allBranches` when that is every one. */
          branches: branches.map((x) => ({ id: x.id, code: x.code, name: x.name, isActive: x.isActive })),
          allBranches: !allowed,
        });
      }
      return out;
    });
  }

  /**
   * Keep books in step with the organization: the first book belongs to the first company, every other
   * active company gets a book of its own (a copy of the first book's chart and settings), and entries
   * from before branches belong to their company's head office.
   */
  async sync(tx: Tx, ctx: RequestContext): Promise<void> {
    const all = await tx.select().from(books).orderBy(asc(books.createdAt));
    const main = all.find((b) => b.isDefault) ?? all[0];
    if (!main) return; // not set up
    const companies = await this.org.companies(ctx);
    if (!companies.length) return;
    if (!main.companyId) {
      await tx.update(books).set({ companyId: companies[0]!.id }).where(eq(books.id, main.id));
      main.companyId = companies[0]!.id;
    }
    const have = new Set(all.map((b) => b.companyId));
    for (const c of companies.filter((x) => x.isActive && !have.has(x.id))) await this.copyBook(tx, ctx, main, c.id, c.name);
    // entries made before branches: head office of their company
    const branches = await this.org.branches(ctx);
    for (const b of await tx.select().from(books)) {
      const ho = branches.find((x) => x.companyId === b.companyId);
      if (!ho) continue;
      await tx.update(journalsTable).set({ branchId: ho.id }).where(and(eq(journalsTable.bookId, b.id), isNull(journalsTable.branchId)));
    }
    await tx.execute(sql`
      update accounting.journal_lines l set branch_id = j.branch_id
        from accounting.journals j
       where j.id = l.journal_id and l.branch_id is null and j.branch_id is not null`);
  }

  /** A new company's book: the same chart (codes and groups), settings and this fiscal year. */
  private async copyBook(tx: Tx, ctx: RequestContext, from: Book, companyId: string, name: string): Promise<void> {
    const bookId = newId();
    await tx.insert(books).values({
      id: bookId, tenantId: ctx.tenantId, companyId, name, baseCurrency: from.baseCurrency,
      fiscalYearStartMonth: from.fiscalYearStartMonth, timeZone: from.timeZone, isDefault: false,
    });
    const src = await tx.select().from(accounts).where(eq(accounts.bookId, from.id)).orderBy(asc(accounts.depth), asc(accounts.code));
    const ids = new Map<string, string>();
    for (const a of src) {
      const id = newId();
      ids.set(a.id, id);
      await tx.insert(accounts).values({
        id, tenantId: ctx.tenantId, bookId, code: a.code, name: a.name, nameLocal: a.nameLocal, type: a.type, subtype: a.subtype,
        parentId: a.parentId ? ids.get(a.parentId) ?? null : null, isGroup: a.isGroup, isActive: a.isActive, allowManualEntries: a.allowManualEntries,
        balanceSetting: a.balanceSetting, balanceLimit: a.balanceLimit, currency: a.currency, path: '', depth: 0,
      });
    }
    const settings = resolveSettings(from.settings);
    const defaults = Object.fromEntries(Object.entries(settings.defaults).map(([k, v]) => [k, v ? ids.get(v) ?? null : null]));
    await tx.update(books).set({ settings: { ...settings, defaults, company: { ...settings.company, name: '' } } as unknown as Record<string, unknown> }).where(eq(books.id, bookId));
    await insertFiscalYear(tx, ctx.tenantId, bookId, fiscalYearStart(localToday(from.timeZone), from.fiscalYearStartMonth), from.fiscalYearStartMonth);
    await tx.insert(costCenters).values({ id: newId(), tenantId: ctx.tenantId, bookId, code: 'HQ', name: 'Head Office', isActive: true });
  }

  /** The account that balances entries between branches; created under current assets the first time. */
  async interBranchAccount(tx: Tx, ctx: RequestContext, book: Book): Promise<string> {
    const settings = resolveSettings(book.settings);
    const set = settings.defaults.interBranchAccountId;
    if (set) {
      const [a] = await tx.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.id, set), eq(accounts.bookId, book.id), eq(accounts.isActive, true)));
      if (a) return a.id;
    }
    let [acc] = await tx.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.bookId, book.id), eq(accounts.subtype, 'inter_branch'), eq(accounts.isActive, true), eq(accounts.isGroup, false)));
    if (!acc) {
      const taken = new Set((await tx.select({ code: accounts.code }).from(accounts).where(eq(accounts.bookId, book.id))).map((a) => a.code));
      const code = ['1180', '1190', '1185', '1199'].find((c) => !taken.has(c)) ?? `IB-${newId().slice(-4)}`;
      const [parent] = await tx.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.bookId, book.id), eq(accounts.code, '1100'), eq(accounts.isGroup, true)));
      acc = { id: newId() };
      await tx.insert(accounts).values({
        id: acc.id, tenantId: ctx.tenantId, bookId: book.id, code, name: 'Inter-branch Current Account', type: 'asset', subtype: 'inter_branch',
        parentId: parent?.id ?? null, isGroup: false, isActive: true, allowManualEntries: true, path: '', depth: 0,
      });
    }
    const next = { ...settings, defaults: { ...settings.defaults, interBranchAccountId: acc.id } };
    await tx.update(books).set({ settings: next as unknown as Record<string, unknown> }).where(eq(books.id, book.id));
    book.settings = next as unknown as Record<string, unknown>;
    return acc.id;
  }

  /** The book's settings with defaults filled in. */
  async settings(tx: Tx, book: Book): Promise<BookSettings> {
    return resolveSettings(book.settings);
  }

  getSettings(ctx: RequestContext, bookId?: string) {
    return this.db.withTenant(ctx, async (tx) => resolveSettings((await this.resolve(tx, bookId)).settings));
  }

  /** Replace the settings. Default accounts must be active posting accounts of the right kind. */
  updateSettings(ctx: RequestContext, input: UpdateBookSettingsInput, bookId?: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.resolve(tx, bookId);
      const next = SettingsSchema.parse(input);
      const d = next.defaults;
      const wanted: [keyof typeof d, string, (a: typeof accounts.$inferSelect) => boolean][] = [
        ['cashAccountId', 'a cash account', (a) => a.subtype === 'cash'],
        ['bankAccountId', 'a bank account', (a) => a.subtype === 'bank'],
        ['discountReceivedAccountId', 'an income account', (a) => a.type === 'income'],
        ['discountAllowedAccountId', 'an expense account', (a) => a.type === 'expense'],
      ];
      const ids = wanted.map(([k]) => d[k]).filter((x): x is string => !!x);
      const found = ids.length ? await tx.select().from(accounts).where(and(eq(accounts.bookId, book.id), inArray(accounts.id, ids))) : [];
      const byId = new Map(found.map((a) => [a.id, a]));
      const problems = wanted.flatMap(([k, what, ok]) => {
        const id = d[k];
        if (!id) return [];
        const a = byId.get(id);
        return !a || a.isGroup || !a.isActive || !ok(a) ? [`defaults.${String(k)}: must be ${what} (active, not a group) in this book`] : [];
      });
      if (problems.length) throw new UnprocessableEntityException({ message: 'Invalid settings', issues: problems });
      await tx.update(books).set({ settings: next as unknown as Record<string, unknown> }).where(eq(books.id, book.id));
      return resolveSettings(next);
    });
  }

  /** First-time setup: default book, chart of accounts, current fiscal year's periods, a head-office cost center. */
  setup(ctx: RequestContext, input: SetupInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const [existing] = await tx.select({ id: books.id }).from(books).where(eq(books.isDefault, true));
      if (existing) throw new ConflictException('Accounting is already set up for this organization');
      const companyId = (await this.org.companies(ctx))[0]?.id ?? (await this.org.ensureDefault(ctx, { companyName: input.bookName })).companyId;

      const bookId = newId();
      await tx.insert(books).values({
        id: bookId,
        tenantId: ctx.tenantId,
        companyId,
        name: input.bookName,
        baseCurrency: input.baseCurrency,
        fiscalYearStartMonth: input.fiscalYearStartMonth,
        timeZone: input.timeZone,
        isDefault: true,
      });

      const ids = new Map<string, string>();
      if (input.chartTemplate === 'standard') {
        for (const a of STANDARD_COA) {
          const id = newId();
          ids.set(a.code, id);
          await tx.insert(accounts).values({
            id,
            tenantId: ctx.tenantId,
            bookId,
            code: a.code,
            name: a.name,
            type: a.type,
            subtype: a.subtype ?? null,
            parentId: a.parent ? ids.get(a.parent)! : null,
            isGroup: !!a.group,
            isActive: true,
            allowManualEntries: true,
            path: '', // set by trigger
            depth: 0,
          });
        }
      }

      if (input.chartTemplate === 'standard') {
        const defaults = Object.fromEntries(Object.entries(STANDARD_DEFAULTS).map(([k, code]) => [k, ids.get(code) ?? null]));
        await tx.update(books).set({ settings: { defaults } }).where(eq(books.id, bookId));
      }

      const startYear = fiscalYearStart(localToday(input.timeZone), input.fiscalYearStartMonth);
      await insertFiscalYear(tx, ctx.tenantId, bookId, startYear, input.fiscalYearStartMonth);
      await tx.insert(costCenters).values({ id: newId(), tenantId: ctx.tenantId, bookId, code: 'HQ', name: 'Head Office', isActive: true });

      await this.sync(tx, ctx); // books for the other companies
      return { bookId, accounts: ids.size, fiscalYear: fiscalYearLabel(startYear, input.fiscalYearStartMonth) };
    });
  }
}

export async function insertFiscalYear(tx: Tx, tenantId: string, bookId: string, startYear: number, startMonth: number) {
  const label = fiscalYearLabel(startYear, startMonth);
  await tx.insert(fiscalPeriods).values(
    fiscalMonths(startYear, startMonth).map((m) => ({
      id: newId(),
      tenantId,
      bookId,
      name: m.name,
      fiscalYear: label,
      startDate: m.from,
      endDate: m.to,
      status: 'open' as const,
    })),
  );
  return label;
}

