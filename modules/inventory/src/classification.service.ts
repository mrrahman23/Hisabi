import { ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { asc, eq, sql } from 'drizzle-orm';
import { DATABASE, type Db, newId, type RequestContext, type Tx } from '@erp/platform';
import type { AccountGroupInput, CategoryInput, UpdateAccountGroupInput, UpdateCategoryInput } from '@erp/inventory-contracts';
import { dup } from './catalog.service.js';
import { accountGroups, categories, items } from './db/schema.js';

type Category = typeof categories.$inferSelect;
const strip = <T extends { tenantId: string }>({ tenantId: _t, ...r }: T) => r;
const MAX_DEPTH = 6;

/** The category tree in memory: paths, descendants and inherited defaults. */
export class CategoryTree {
  readonly byId: Map<string, Category>;
  constructor(readonly rows: Category[]) {
    this.byId = new Map(rows.map((r) => [r.id, r]));
  }

  /** Root first. */
  chain(id: string | null | undefined): Category[] {
    const out: Category[] = [];
    let cur = id ? this.byId.get(id) : undefined;
    while (cur && out.length < 20) {
      out.unshift(cur);
      cur = cur.parentId ? this.byId.get(cur.parentId) : undefined;
    }
    return out;
  }

  path(id: string | null | undefined): string | null {
    const c = this.chain(id);
    return c.length ? c.map((x) => x.name).join(' › ') : null;
  }

  /** The category and everything under it. */
  descendants(id: string): string[] {
    const out = [id];
    for (let i = 0; i < out.length; i++) for (const r of this.rows) if (r.parentId === out[i]) out.push(r.id);
    return out;
  }

  /** A default set on the category or, failing that, the nearest parent. */
  inherited<K extends 'accountGroupId' | 'baseUnitId' | 'stockMode' | 'tracking' | 'hasExpiry' | 'vatCode' | 'makeIfShort' | 'color' | 'icon'>(id: string | null | undefined, key: K): Category[K] | null {
    const c = this.chain(id);
    for (let i = c.length - 1; i >= 0; i--) if (c[i]![key] !== null && c[i]![key] !== undefined) return c[i]![key];
    return null;
  }
}

/** Item categories (a tree, for finding and selling) and account groups (flat, for the books). */
@Injectable()
export class ClassificationService {
  constructor(@Inject(DATABASE) private readonly db: Db) {}

  async tree(tx: Tx): Promise<CategoryTree> {
    return new CategoryTree(await tx.select().from(categories).orderBy(asc(categories.sort), asc(categories.name)));
  }

  /* ------------------------------ account groups ------------------------------ */

  listGroups(ctx: RequestContext) {
    return this.db.withTenant(ctx, async (tx) => {
      const rows = await tx.select().from(accountGroups).orderBy(asc(accountGroups.sort), asc(accountGroups.name));
      const counts = await tx.select({ id: items.accountGroupId, n: sql<number>`count(*)::int` }).from(items).groupBy(items.accountGroupId);
      const n = new Map(counts.map((c) => [c.id, c.n]));
      return rows.map((r) => ({ ...strip(r), itemCount: n.get(r.id) ?? 0 }));
    });
  }

  createGroup(ctx: RequestContext, input: AccountGroupInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const row = { id: newId(), tenantId: ctx.tenantId, code: input.code, name: input.name, nature: input.nature, description: input.description, sort: input.sort, isActive: true };
      await tx.insert(accountGroups).values(row).catch(dup(`An account group with code ${input.code} already exists`));
      return { ...strip(row), itemCount: 0 };
    });
  }

  updateGroup(ctx: RequestContext, id: string, input: UpdateAccountGroupInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const [row] = await tx.update(accountGroups).set(input).where(eq(accountGroups.id, id)).returning();
      if (!row) throw new NotFoundException('Account group not found');
      return strip(row);
    });
  }

  /* ------------------------------ categories ------------------------------ */

  /** Every category with its path, depth, item count (its own) and the defaults it ends up with. */
  listCategories(ctx: RequestContext) {
    return this.db.withTenant(ctx, async (tx) => {
      const t = await this.tree(tx);
      const counts = await tx.select({ id: items.categoryId, n: sql<number>`count(*)::int` }).from(items).groupBy(items.categoryId);
      const n = new Map(counts.map((c) => [c.id, c.n]));
      return t.rows.map((r) => ({
        ...strip(r),
        path: t.path(r.id)!,
        depth: t.chain(r.id).length - 1,
        itemCount: n.get(r.id) ?? 0,
        effective: {
          accountGroupId: t.inherited(r.id, 'accountGroupId'),
          baseUnitId: t.inherited(r.id, 'baseUnitId'),
          stockMode: t.inherited(r.id, 'stockMode'),
          tracking: t.inherited(r.id, 'tracking'),
          hasExpiry: t.inherited(r.id, 'hasExpiry'),
          vatCode: t.inherited(r.id, 'vatCode'),
          makeIfShort: t.inherited(r.id, 'makeIfShort'),
          color: t.inherited(r.id, 'color'),
          icon: t.inherited(r.id, 'icon'),
        },
      }));
    });
  }

  createCategory(ctx: RequestContext, input: CategoryInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const t = await this.tree(tx);
      if (input.parentId) this.checkParent(t, null, input.parentId);
      const id = newId();
      await tx.insert(categories).values({
        id, tenantId: ctx.tenantId, parentId: input.parentId ?? null, name: input.name, color: input.color ?? null, icon: input.icon, sort: input.sort,
        accountGroupId: input.accountGroupId ?? null, baseUnitId: input.baseUnitId ?? null, stockMode: input.stockMode ?? null, tracking: input.tracking ?? null,
        hasExpiry: input.hasExpiry ?? null, vatCode: input.vatCode, makeIfShort: input.makeIfShort ?? null, isActive: true,
      }).catch(dup(`There is already a category called ${input.name} here`));
      const [row] = await tx.select().from(categories).where(eq(categories.id, id));
      return strip(row!);
    });
  }

  updateCategory(ctx: RequestContext, id: string, input: UpdateCategoryInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const t = await this.tree(tx);
      if (!t.byId.has(id)) throw new NotFoundException('Category not found');
      if (input.parentId) this.checkParent(t, id, input.parentId);
      if (input.isActive === false && t.rows.some((r) => r.parentId === id && r.isActive)) {
        throw new ConflictException('Deactivate or move the categories under it first');
      }
      const [row] = await tx.update(categories).set({ ...input, updatedAt: new Date() }).where(eq(categories.id, id)).returning()
        .catch(dup(`There is already a category called ${input.name ?? 'that'} here`));
      return strip(row!);
    });
  }

  /** Only an empty category with nothing under it can be deleted; others are deactivated. */
  deleteCategory(ctx: RequestContext, id: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const t = await this.tree(tx);
      if (!t.byId.has(id)) throw new NotFoundException('Category not found');
      if (t.rows.some((r) => r.parentId === id)) throw new ConflictException('It has categories under it; move or delete them first');
      const [used] = await tx.select({ n: sql<number>`count(*)::int` }).from(items).where(eq(items.categoryId, id));
      if (used!.n > 0) throw new ConflictException(`${used!.n} item(s) are in this category; move them or deactivate the category instead`);
      await tx.delete(categories).where(eq(categories.id, id));
    });
  }

  private checkParent(t: CategoryTree, self: string | null, parentId: string) {
    if (!t.byId.has(parentId)) throw new UnprocessableEntityException('Unknown parent category');
    const chain = t.chain(parentId);
    if (self && chain.some((c) => c.id === self)) throw new UnprocessableEntityException('A category cannot be put under itself or one of its own sub-categories');
    const below = self ? Math.max(...t.descendants(self).map((d) => t.chain(d).length - t.chain(self).length)) : 0;
    if (chain.length + 1 + below > MAX_DEPTH) throw new UnprocessableEntityException(`Categories can be at most ${MAX_DEPTH} levels deep`);
  }
}
