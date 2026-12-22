import { ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { Decimal } from 'decimal.js';
import { DATABASE, type Db, newId, type RequestContext, type Tx } from '@erp/platform';
import { type SaveTaxAccountsInput, type TaxCodeInfo, type TaxCodeInput, TaxCodeInput as TaxSchema, type TaxKind, type TaxRole, type UpdateTaxCodeInput, UpdateTaxCodeInput as UpdateSchema, type WithholdingCodeInfo } from '@erp/accounting-contracts';
import { type Book, BooksService } from './books.service.js';
import { accounts, taxAccounts, taxCodes } from './db/schema.js';
import { WithholdingService } from './withholding.service.js';

type TaxRow = typeof taxCodes.$inferSelect;

/** Bangladesh VAT (VAT & SD Act 2012) as a starting point; every tenant can change, add or retire codes. */
const STARTER_CODES: { code: string; name: string; kind: TaxKind; rate: string; description: string }[] = [
  { code: 'STD15', name: 'Standard 15%', kind: 'standard', rate: '15', description: 'Most goods and services' },
  { code: 'RED10', name: 'Reduced 10%', kind: 'reduced', rate: '10', description: 'e.g. some restaurants and services' },
  { code: 'RED7.5', name: 'Reduced 7.5%', kind: 'reduced', rate: '7.5', description: 'e.g. some services and trading' },
  { code: 'RED5', name: 'Reduced 5%', kind: 'reduced', rate: '5', description: 'e.g. some manufactured goods and services' },
  { code: 'ZERO', name: 'Zero-rated', kind: 'zero', rate: '0', description: 'Exports and deemed exports: VAT at 0%, input VAT can be claimed' },
  { code: 'EXEMPT', name: 'Exempt', kind: 'exempt', rate: '0', description: 'First Schedule goods and services (e.g. medicines, basic food)' },
  { code: 'NOVAT', name: 'Outside VAT', kind: 'out_of_scope', rate: '0', description: 'Not a supply: transfers, deposits, salaries' },
];

const ROLE_DEFAULTS: Record<TaxRole, { subtype: string; preferred: string[] }> = {
  output: { subtype: 'tax_payable', preferred: ['2120'] },
  input: { subtype: 'tax_receivable', preferred: ['1160'] },
};

const dto = ({ tenantId: _t, ...t }: TaxRow) => ({ ...t, rate: new Decimal(t.rate).toString() });

/** VAT codes (tenant-wide) and the accounts each code posts to in every book. */
@Injectable()
export class TaxService {
  constructor(@Inject(DATABASE) private readonly db: Db, private readonly books: BooksService, private readonly withholding: WithholdingService) {}

  list(ctx: RequestContext) {
    return this.db.withTenant(ctx, async (tx) => (await this.ensureCodes(tx, ctx)).map(dto));
  }

  /** TAX_API */
  async codes(ctx: RequestContext): Promise<TaxCodeInfo[]> {
    return (await this.list(ctx)).map((t) => ({ id: t.id, code: t.code, name: t.name, kind: t.kind, rate: t.rate, isActive: t.isActive }));
  }

  /** TAX_API */
  withholdingCodes(ctx: RequestContext): Promise<WithholdingCodeInfo[]> {
    return this.withholding.codes(ctx);
  }

  create(ctx: RequestContext, input: TaxCodeInput) {
    const v = TaxSchema.parse(input);
    return this.db.withTenant(ctx, async (tx) => {
      await this.ensureCodes(tx, ctx);
      const [dup] = await tx.select({ id: taxCodes.id }).from(taxCodes).where(sql`lower(${taxCodes.code}) = lower(${v.code})`);
      if (dup) throw new ConflictException(`VAT code ${v.code} already exists`);
      const id = newId();
      await tx.insert(taxCodes).values({ id, tenantId: ctx.tenantId, code: v.code.toUpperCase(), name: v.name, kind: v.kind, rate: v.rate, description: v.description, sort: v.sort, isActive: true });
      return dto(await this.load(tx, id));
    });
  }

  update(ctx: RequestContext, id: string, input: UpdateTaxCodeInput) {
    const v = UpdateSchema.parse(input);
    return this.db.withTenant(ctx, async (tx) => {
      const t = await this.load(tx, id);
      const kind = v.kind ?? t.kind;
      const rate = v.rate ?? t.rate;
      if (['zero', 'exempt', 'out_of_scope'].includes(kind) && Number(rate) !== 0) throw new UnprocessableEntityException('Zero-rated, exempt and outside-VAT codes have a rate of 0');
      const set = Object.fromEntries(Object.entries(v).filter(([, x]) => x !== undefined));
      await tx.update(taxCodes).set({ ...set, updatedAt: new Date() }).where(eq(taxCodes.id, id));
      return dto(await this.load(tx, id));
    });
  }

  private async load(tx: Tx, id: string): Promise<TaxRow> {
    const [t] = await tx.select().from(taxCodes).where(eq(taxCodes.id, id));
    if (!t) throw new NotFoundException('VAT code not found');
    return t;
  }

  private async ensureCodes(tx: Tx, ctx: RequestContext): Promise<TaxRow[]> {
    const order = [asc(taxCodes.sort), asc(taxCodes.code)];
    const rows = await tx.select().from(taxCodes).orderBy(...order);
    if (rows.length) return rows;
    await tx.insert(taxCodes).values(STARTER_CODES.map((c, i) => ({ id: newId(), tenantId: ctx.tenantId, ...c, sort: (i + 1) * 10, isActive: true }))).onConflictDoNothing();
    return tx.select().from(taxCodes).orderBy(...order);
  }

  /* ------------------------------------------------------------------ accounts per book */

  accounts(ctx: RequestContext, bookId?: string | null) {
    return this.db.withTenant(ctx, async (tx) => this.gridOf(tx, ctx, await this.books.resolve(tx, bookId)));
  }

  private async gridOf(tx: Tx, ctx: RequestContext, book: Book) {
    await this.ensureCodes(tx, ctx);
    const rows = await tx.select().from(taxAccounts).where(eq(taxAccounts.bookId, book.id));
    return { bookId: book.id, cells: rows.map((r) => ({ taxCodeId: r.taxCodeId, role: r.role, accountId: r.accountId })) };
  }

  saveAccounts(ctx: RequestContext, input: SaveTaxAccountsInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, input.bookId);
      const ids = [...new Set(input.cells.map((c) => c.accountId).filter((x): x is string => !!x))];
      const accs = ids.length ? await tx.select().from(accounts).where(and(eq(accounts.bookId, book.id), inArray(accounts.id, ids))) : [];
      const byId = new Map(accs.map((a) => [a.id, a]));
      for (const c of input.cells) {
        const at = and(eq(taxAccounts.bookId, book.id), eq(taxAccounts.role, c.role), c.taxCodeId ? eq(taxAccounts.taxCodeId, c.taxCodeId) : isNull(taxAccounts.taxCodeId));
        await tx.delete(taxAccounts).where(at);
        if (!c.accountId) continue;
        const a = byId.get(c.accountId);
        if (!a) throw new UnprocessableEntityException('An account is not in this book');
        if (a.isGroup) throw new UnprocessableEntityException(`${a.code} ${a.name} is a group; pick an account under it`);
        if (!a.isActive) throw new UnprocessableEntityException(`${a.code} ${a.name} is inactive`);
        const want = c.role === 'output' ? 'liability' : 'asset';
        if (a.type !== want) throw new UnprocessableEntityException(`${c.role === 'output' ? 'Output' : 'Input'} VAT goes to ${want === 'liability' ? 'a liability' : 'an asset'} account; ${a.code} ${a.name} is ${a.type}`);
        await tx.insert(taxAccounts).values({ tenantId: ctx.tenantId, bookId: book.id, taxCodeId: c.taxCodeId, role: c.role, accountId: c.accountId });
      }
      return this.gridOf(tx, ctx, book);
    });
  }

  fillAccounts(ctx: RequestContext, bookId?: string | null) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, bookId);
      for (const role of ['output', 'input'] as const) await this.accountFor(tx, ctx, book, null, role);
      return this.gridOf(tx, ctx, book);
    });
  }

  /** The code's account for output or input VAT: the code's own, else the book default (found and saved the first time). */
  async accountFor(tx: Tx, ctx: RequestContext, book: Book, taxCodeId: string | null, role: TaxRole): Promise<string> {
    const rows = await tx.select().from(taxAccounts).where(and(eq(taxAccounts.bookId, book.id), eq(taxAccounts.role, role)));
    const hit = (taxCodeId && rows.find((r) => r.taxCodeId === taxCodeId)) || rows.find((r) => !r.taxCodeId);
    if (hit) return hit.accountId;
    const def = ROLE_DEFAULTS[role];
    const usable = await tx.select().from(accounts)
      .where(and(eq(accounts.bookId, book.id), eq(accounts.subtype, def.subtype), eq(accounts.isGroup, false), eq(accounts.isActive, true))).orderBy(asc(accounts.code));
    const found = def.preferred.map((c) => usable.find((a) => a.code === c)).find(Boolean) ?? usable[0];
    if (!found) throw new UnprocessableEntityException(`No ${role === 'output' ? 'output VAT (tax payable)' : 'input VAT (tax receivable)'} account in this book; add one and set it under VAT codes`);
    await tx.insert(taxAccounts).values({ tenantId: ctx.tenantId, bookId: book.id, taxCodeId: null, role, accountId: found.id }).onConflictDoNothing();
    return found.id;
  }
}
