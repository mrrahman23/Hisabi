import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, count, eq, sql } from 'drizzle-orm';
import { Decimal } from 'decimal.js';
import type { AppAbility } from '@erp/authz';
import { DATABASE, type Db, newId, type RequestContext, type Tx } from '@erp/platform';
import { type CreateAccountInput, type CreateCostCenterInput, DEBIT_NORMAL, type UpdateAccountInput } from '@erp/accounting-contracts';
import { BooksService } from './books.service.js';
import { BranchesService } from './branches.service.js';
import { accounts, costCenters, journalLines } from './db/schema.js';

type AccountRow = typeof accounts.$inferSelect;

export function accountDto(a: AccountRow) {
  const { tenantId: _t, ...rest } = a;
  return rest;
}

@Injectable()
export class AccountsService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    private readonly books: BooksService,
    private readonly branches: BranchesService,
  ) {}

  /**
   * Flat list ordered by code (the client builds the tree from parentId).
   * With `balancesAsOf`, each account carries its closing balance in its natural sign
   * (assets/expenses debit-positive, others credit-positive), groups rolled up.
   */
  list(ctx: RequestContext, ability: AppAbility, opts: { bookId?: string; branchId?: string; includeInactive?: boolean; balancesAsOf?: string }) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, opts.bookId);
      const branchIds = await this.branches.scope(ctx, ability, 'accounting.account:read', book, opts.branchId);
      const conds = [eq(accounts.bookId, book.id)];
      if (!opts.includeInactive) conds.push(eq(accounts.isActive, true));
      const rows = await tx.select().from(accounts).where(and(...conds)).orderBy(asc(accounts.code));
      if (!opts.balancesAsOf) return rows.map((a) => ({ ...accountDto(a), balance: null as string | null }));

      const bal = await tx.execute<{ account_id: string; net: string }>(sql`
        select l.account_id, sum(l.debit - l.credit) as net
          from accounting.journal_lines l join accounting.journals j on j.id = l.journal_id
         where j.book_id = ${book.id} and j.status in ('posted', 'reversed') and j.date <= ${opts.balancesAsOf}
           and ${BranchesService.filter('l', branchIds)}
         group by l.account_id`);
      const net = new Map(bal.rows.map((r) => [r.account_id, new Decimal(r.net)]));
      return rows.map((a) => {
        let total = new Decimal(0);
        for (const b of rows) if (b.path.startsWith(a.path)) total = total.plus(net.get(b.id) ?? 0);
        const natural = DEBIT_NORMAL.includes(a.type) ? total : total.neg();
        return { ...accountDto(a), balance: natural.toFixed(2) };
      });
    });
  }

  get(ctx: RequestContext, id: string) {
    return this.db.withTenant(ctx, async (tx) => accountDto(await this.load(tx, id)));
  }

  create(ctx: RequestContext, input: CreateAccountInput, bookId?: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, bookId);
      if (input.parentId) await this.load(tx, input.parentId);
      const id = newId();
      await tx.insert(accounts).values({
        id,
        tenantId: ctx.tenantId,
        bookId: book.id,
        code: input.code,
        name: input.name,
        nameLocal: input.nameLocal ?? null,
        type: input.type,
        subtype: input.subtype ?? null,
        parentId: input.parentId ?? null,
        isGroup: input.isGroup,
        isActive: true,
        allowManualEntries: input.allowManualEntries,
        balanceSetting: input.balanceSetting,
        balanceLimit: input.balanceLimit,
        path: '',
        depth: 0,
      });
      return accountDto(await this.load(tx, id));
    });
  }

  update(ctx: RequestContext, id: string, input: UpdateAccountInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const before = await this.load(tx, id);
      if (input.isActive === false && before.isGroup) {
        const [active] = await tx
          .select({ n: count() })
          .from(accounts)
          .where(and(eq(accounts.parentId, id), eq(accounts.isActive, true)));
        if (active && active.n > 0) throw new ConflictException('Deactivate the sub-accounts first');
      }
      const patch: Partial<typeof accounts.$inferInsert> = { updatedAt: new Date() };
      for (const k of ['code', 'name', 'nameLocal', 'subtype', 'parentId', 'isActive', 'allowManualEntries', 'balanceSetting', 'balanceLimit'] as const) {
        if (input[k] !== undefined) (patch as Record<string, unknown>)[k] = input[k];
      }
      await tx.update(accounts).set(patch).where(eq(accounts.id, id));
      return accountDto(await this.load(tx, id));
    });
  }

  /** Only unused accounts without sub-accounts can be deleted; otherwise deactivate them. */
  remove(ctx: RequestContext, id: string) {
    return this.db.withTenant(ctx, async (tx) => {
      await this.load(tx, id);
      const [used] = await tx.select({ n: count() }).from(journalLines).where(eq(journalLines.accountId, id));
      if (used && used.n > 0) throw new ConflictException('This account has entries; deactivate it instead');
      const [kids] = await tx.select({ n: count() }).from(accounts).where(eq(accounts.parentId, id));
      if (kids && kids.n > 0) throw new ConflictException('This account has sub-accounts');
      await tx.delete(accounts).where(eq(accounts.id, id));
    });
  }

  async load(tx: Tx, id: string): Promise<AccountRow> {
    const [a] = await tx.select().from(accounts).where(eq(accounts.id, id));
    if (!a) throw new NotFoundException('Account not found');
    return a;
  }

  /* ---------- cost centers ---------- */

  listCostCenters(ctx: RequestContext, bookId?: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, bookId);
      const rows = await tx.select().from(costCenters).where(eq(costCenters.bookId, book.id)).orderBy(asc(costCenters.code));
      return rows.map(({ tenantId: _t, ...c }) => c);
    });
  }

  createCostCenter(ctx: RequestContext, input: CreateCostCenterInput, bookId?: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const book = await this.books.resolve(tx, bookId);
      if (input.parentId) {
        const [p] = await tx.select().from(costCenters).where(eq(costCenters.id, input.parentId));
        if (!p || p.bookId !== book.id) throw new BadRequestException('Parent cost center not found');
      }
      const row = { id: newId(), tenantId: ctx.tenantId, bookId: book.id, code: input.code, name: input.name, parentId: input.parentId ?? null, isActive: true };
      await tx.insert(costCenters).values(row);
      const { tenantId: _t, ...dto } = row;
      return dto;
    });
  }

  updateCostCenter(ctx: RequestContext, id: string, input: { name?: string | undefined; isActive?: boolean | undefined }) {
    return this.db.withTenant(ctx, async (tx) => {
      const patch: Partial<typeof costCenters.$inferInsert> = {};
      if (input.name !== undefined) patch.name = input.name;
      if (input.isActive !== undefined) patch.isActive = input.isActive;
      const [row] = await tx.update(costCenters).set(patch).where(eq(costCenters.id, id)).returning();
      if (!row) throw new NotFoundException('Cost center not found');
      const { tenantId: _t, ...dto } = row;
      return dto;
    });
  }
}
