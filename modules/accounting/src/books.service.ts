import { ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { DATABASE, type Db, newId, type RequestContext, type Tx } from '@erp/platform';
import { type BookSettings, resolveSettings, type SetupInput, type UpdateBookSettingsInput, UpdateBookSettingsInput as SettingsSchema } from '@erp/accounting-contracts';
import { STANDARD_COA, STANDARD_DEFAULTS } from './coa-template.js';
import { accounts, books, costCenters, fiscalPeriods } from './db/schema.js';
import { fiscalMonths, fiscalYearLabel, fiscalYearStart, localToday } from './engine/periods.js';

export type Book = typeof books.$inferSelect;

@Injectable()
export class BooksService {
  constructor(@Inject(DATABASE) private readonly db: Db) {}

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

  list(ctx: RequestContext) {
    return this.db.withTenant(ctx, async (tx) => {
      const rows = await tx.select().from(books).orderBy(asc(books.createdAt));
      return rows.map(({ tenantId: _t, ...b }) => ({ ...b, settings: resolveSettings(b.settings), today: localToday(b.timeZone) }));
    });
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

      const bookId = newId();
      await tx.insert(books).values({
        id: bookId,
        tenantId: ctx.tenantId,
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

