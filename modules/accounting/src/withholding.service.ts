import { ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { Decimal } from 'decimal.js';
import { DATABASE, type Db, newId, type RequestContext, type Tx } from '@erp/platform';
import {
  type SaveWithholdingAccountsInput, type UpdateWithholdingCodeInput, UpdateWithholdingCodeInput as UpdateSchema, type WithholdingBase,
  type WithholdingCodeInfo, type WithholdingCodeInput, WithholdingCodeInput as CodeSchema, type WithholdingKind,
} from '@erp/accounting-contracts';
import { type Book, BooksService } from './books.service.js';
import { accounts, withholdingAccounts, withholdingCodes } from './db/schema.js';

type Row = typeof withholdingCodes.$inferSelect;

/**
 * Starting codes (Bangladesh): every tenant checks them against the current Finance Act and NBR orders,
 * and changes, adds or retires codes. VDS with a value base is never more than the VAT on the line.
 */
const STARTER: { code: string; name: string; kind: WithholdingKind; rate: string; base: WithholdingBase; section: string | null; description: string }[] = [
  { code: 'VDS-ALL', name: 'VDS - all of the VAT', kind: 'vds', rate: '100', base: 'vat', section: 'VAT Act 2012 s.49', description: 'The whole VAT on the bill is deducted and paid by the buyer' },
  { code: 'VDS10', name: 'VDS 10% of value', kind: 'vds', rate: '10', base: 'net', section: 'VAT Act 2012 s.49', description: 'Not more than the VAT charged' },
  { code: 'VDS7.5', name: 'VDS 7.5% of value', kind: 'vds', rate: '7.5', base: 'net', section: 'VAT Act 2012 s.49', description: 'Not more than the VAT charged' },
  { code: 'VDS5', name: 'VDS 5% of value', kind: 'vds', rate: '5', base: 'net', section: 'VAT Act 2012 s.49', description: 'Not more than the VAT charged' },
  { code: 'VDS2', name: 'VDS 2% of value', kind: 'vds', rate: '2', base: 'net', section: 'VAT Act 2012 s.49', description: 'Not more than the VAT charged' },
  { code: 'TDS-SUP', name: 'TDS - supply of goods / contract', kind: 'tds', rate: '5', base: 'net', section: 'ITA 2023 s.89', description: 'The rate depends on the amount paid in the year: check the current slab' },
  { code: 'TDS-SVC', name: 'TDS - services / consultancy', kind: 'tds', rate: '10', base: 'net', section: 'ITA 2023 s.90', description: 'Professional, technical and other services' },
  { code: 'TDS-RENT', name: 'TDS - house / office rent', kind: 'tds', rate: '5', base: 'net', section: 'ITA 2023 s.109', description: '' },
  { code: 'TDS-TRANS', name: 'TDS - transport / carriage', kind: 'tds', rate: '3', base: 'net', section: 'ITA 2023 s.90', description: '' },
];

/** Where withheld amounts are owed when nothing is set: an existing TDS/VDS payable account, else created. */
const DEFAULT_ACCOUNT = { codes: ['2130', '2131', '2135'], name: 'TDS / VDS Payable', parent: '2100' };

const dto = ({ tenantId: _t, ...w }: Row) => ({ ...w, rate: new Decimal(w.rate).toString() });

/** VDS and TDS codes (tenant-wide) and the accounts they are owed on in every book. */
@Injectable()
export class WithholdingService {
  constructor(@Inject(DATABASE) private readonly db: Db, private readonly books: BooksService) {}

  list(ctx: RequestContext) {
    return this.db.withTenant(ctx, async (tx) => (await this.ensure(tx, ctx)).map(dto));
  }

  async codes(ctx: RequestContext): Promise<WithholdingCodeInfo[]> {
    return (await this.list(ctx)).map((w) => ({ id: w.id, code: w.code, name: w.name, kind: w.kind, rate: w.rate, base: w.base, section: w.section, isActive: w.isActive }));
  }

  create(ctx: RequestContext, input: WithholdingCodeInput) {
    const v = CodeSchema.parse(input);
    return this.db.withTenant(ctx, async (tx) => {
      await this.ensure(tx, ctx);
      const [dup] = await tx.select({ id: withholdingCodes.id }).from(withholdingCodes).where(sql`lower(${withholdingCodes.code}) = lower(${v.code})`);
      if (dup) throw new ConflictException(`Withholding code ${v.code} already exists`);
      const id = newId();
      await tx.insert(withholdingCodes).values({ id, tenantId: ctx.tenantId, code: v.code.toUpperCase(), name: v.name, kind: v.kind, rate: v.rate, base: v.base, section: v.section, description: v.description, sort: v.sort, isActive: true });
      return dto(await this.load(tx, id));
    });
  }

  update(ctx: RequestContext, id: string, input: UpdateWithholdingCodeInput) {
    const v = UpdateSchema.parse(input);
    return this.db.withTenant(ctx, async (tx) => {
      const w = await this.load(tx, id);
      if (w.kind === 'tds' && v.base === 'vat') throw new UnprocessableEntityException('Income tax is withheld from the value, not from the VAT');
      const set = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined));
      await tx.update(withholdingCodes).set({ ...set, updatedAt: new Date() }).where(eq(withholdingCodes.id, id));
      return dto(await this.load(tx, id));
    });
  }

  private async load(tx: Tx, id: string): Promise<Row> {
    const [w] = await tx.select().from(withholdingCodes).where(eq(withholdingCodes.id, id));
    if (!w) throw new NotFoundException('Withholding code not found');
    return w;
  }

  private async ensure(tx: Tx, ctx: RequestContext): Promise<Row[]> {
    const order = [asc(withholdingCodes.kind), asc(withholdingCodes.sort), asc(withholdingCodes.code)];
    const rows = await tx.select().from(withholdingCodes).orderBy(...order);
    if (rows.length) return rows;
    await tx.insert(withholdingCodes).values(STARTER.map((c, i) => ({ id: newId(), tenantId: ctx.tenantId, ...c, sort: (i + 1) * 10, isActive: true }))).onConflictDoNothing();
    return tx.select().from(withholdingCodes).orderBy(...order);
  }

  /* ------------------------------------------------------------------ accounts per book */

  accounts(ctx: RequestContext, bookId?: string | null) {
    return this.db.withTenant(ctx, async (tx) => this.gridOf(tx, ctx, await this.books.resolve(tx, bookId)));
  }

  private async gridOf(tx: Tx, ctx: RequestContext, book: Book) {
    await this.ensure(tx, ctx);
    const rows = await tx.select().from(withholdingAccounts).where(eq(withholdingAccounts.bookId, book.id));
    return { bookId: book.id, cells: rows.map((r) => ({ codeId: r.codeId, kind: r.kind, accountId: r.accountId })) };
  }

  saveAccounts(ctx: RequestContext, input: SaveWithholdingAccountsInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, input.bookId);
      const ids = [...new Set(input.cells.map((c) => c.accountId).filter((x): x is string => !!x))];
      const accs = ids.length ? await tx.select().from(accounts).where(and(eq(accounts.bookId, book.id), inArray(accounts.id, ids))) : [];
      const byId = new Map(accs.map((a) => [a.id, a]));
      for (const c of input.cells) {
        const at = and(eq(withholdingAccounts.bookId, book.id), eq(withholdingAccounts.kind, c.kind), c.codeId ? eq(withholdingAccounts.codeId, c.codeId) : isNull(withholdingAccounts.codeId));
        await tx.delete(withholdingAccounts).where(at);
        if (!c.accountId) continue;
        const a = byId.get(c.accountId);
        if (!a) throw new UnprocessableEntityException('An account is not in this book');
        if (a.isGroup) throw new UnprocessableEntityException(`${a.code} ${a.name} is a group; pick an account under it`);
        if (!a.isActive) throw new UnprocessableEntityException(`${a.code} ${a.name} is inactive`);
        if (a.type !== 'liability') throw new UnprocessableEntityException(`Withheld tax is owed to the government: choose a liability account (${a.code} ${a.name} is ${a.type})`);
        await tx.insert(withholdingAccounts).values({ tenantId: ctx.tenantId, bookId: book.id, codeId: c.codeId, kind: c.kind, accountId: c.accountId });
      }
      return this.gridOf(tx, ctx, book);
    });
  }

  /** The code's account: its own, else the book's default for the kind (found or created, and saved, the first time). */
  async accountFor(tx: Tx, ctx: RequestContext, book: Book, code: string | null, kind: WithholdingKind): Promise<string> {
    const codeRow = code ? (await tx.select().from(withholdingCodes).where(sql`lower(${withholdingCodes.code}) = lower(${code})`))[0] : undefined;
    const rows = await tx.select().from(withholdingAccounts).where(and(eq(withholdingAccounts.bookId, book.id), eq(withholdingAccounts.kind, kind)));
    const hit = (codeRow && rows.find((r) => r.codeId === codeRow.id)) || rows.find((r) => !r.codeId);
    if (hit) return hit.accountId;
    const all = await tx.select({ id: accounts.id, code: accounts.code, name: accounts.name, isGroup: accounts.isGroup, isActive: accounts.isActive })
      .from(accounts).where(eq(accounts.bookId, book.id)).orderBy(asc(accounts.code));
    const usable = all.filter((a) => !a.isGroup && a.isActive);
    let id = DEFAULT_ACCOUNT.codes.map((c) => usable.find((a) => a.code === c)).find(Boolean)?.id
      ?? usable.find((a) => a.name.toLowerCase() === DEFAULT_ACCOUNT.name.toLowerCase())?.id;
    if (!id) {
      const taken = new Set(all.map((a) => a.code));
      id = newId();
      await tx.insert(accounts).values({
        id, tenantId: ctx.tenantId, bookId: book.id, code: DEFAULT_ACCOUNT.codes.find((c) => !taken.has(c)) ?? `2130-${newId().slice(-3)}`, name: DEFAULT_ACCOUNT.name,
        type: 'liability', subtype: 'tax_payable', parentId: all.find((a) => a.code === DEFAULT_ACCOUNT.parent && a.isGroup)?.id ?? null,
        isGroup: false, isActive: true, allowManualEntries: true, path: '', depth: 0,
      });
    }
    await tx.insert(withholdingAccounts).values({ tenantId: ctx.tenantId, bookId: book.id, codeId: null, kind, accountId: id }).onConflictDoNothing();
    return id;
  }
}
