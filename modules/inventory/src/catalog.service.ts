import { ConflictException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { and, asc, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import { Decimal } from 'decimal.js';
import { DATABASE, type Db, newId, type RequestContext, type Tx } from '@erp/platform';
import {
  type ConversionInput,
  type CreateUnitInput,
  type ExtraBarcode,
  type ItemInput,
  type PlanQuery,
  type RecipeInput,
  type UpdateItemInput,
  type UpdateRecipeInput,
  type UpdateUnitInput,
  type VariantsInput,
} from '@erp/inventory-contracts';
import { accountGroups, categories, itemBarcodes, itemUnits, items, lots, recipeComponents, recipes, units } from './db/schema.js';
import { CategoryTree } from './classification.service.js';
import { ConversionError, fmt, toBase, unitFactors, type UnitInfo } from './engine/units.js';

export type Unit = typeof units.$inferSelect;
export type Item = typeof items.$inferSelect;
const strip = <T extends { tenantId: string }>({ tenantId: _t, ...r }: T) => r;

/** What a product's variants share with it: set on the product, copied to every size/colour. */
const SHARED = ['categoryId', 'accountGroupId', 'description', 'hasExpiry', 'shelfLifeDays', 'stockMode', 'genericName', 'vatCode', 'makeIfShort', 'purchaseUnitId', 'salesUnitId', 'weight'] as const;
/** "Red / M" from a variant's values, in the product's option order. */
export function variantLabel(values: Record<string, string> | null, options?: { name: string }[] | null) {
  if (!values) return null;
  const keys = options?.map((o) => o.name).filter((k) => k in values) ?? Object.keys(values);
  return keys.map((k) => values[k]).join(' / ');
}

/** Units an item can be counted in, with base units per one. Loaded once per transaction call. */
export class UnitBook {
  constructor(readonly units: Map<string, Unit>, private readonly factors: Map<string, Map<string, Decimal>>) {}

  factor(item: Item, unitId: string): Decimal {
    const f = this.factors.get(item.id)?.get(unitId);
    if (!f) {
      const u = this.units.get(unitId)?.code ?? 'that unit';
      const base = this.units.get(item.baseUnitId)?.code ?? 'its stock unit';
      throw new UnprocessableEntityException(`${item.name} can't be counted in ${u}: add a conversion from ${u} to ${base} on the item`);
    }
    return f;
  }

  code(unitId: string) { return this.units.get(unitId)?.code ?? '?'; }

  list(item: Item) {
    const f = this.factors.get(item.id) ?? new Map<string, Decimal>();
    return [...f.entries()]
      .map(([unitId, factor]) => ({ unitId, code: this.code(unitId), name: this.units.get(unitId)?.name ?? '', factor: fmt(factor), isBase: unitId === item.baseUnitId }))
      .filter((u) => this.units.get(u.unitId)?.isActive || u.isBase)
      .sort((a, b) => Number(b.isBase) - Number(a.isBase) || Number(a.factor) - Number(b.factor));
  }
}

@Injectable()
export class CatalogService {
  constructor(@Inject(DATABASE) private readonly db: Db) {}

  /* ------------------------------ units ------------------------------ */

  listUnits(ctx: RequestContext) {
    return this.db.withTenant(ctx, async (tx) => (await tx.select().from(units).orderBy(asc(units.category), asc(units.ratio), asc(units.code))).map(strip));
  }

  createUnit(ctx: RequestContext, input: CreateUnitInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const row = { id: newId(), tenantId: ctx.tenantId, code: input.code, name: input.name, category: input.category, ratio: input.category === 'pack' ? null : input.ratio ?? null, decimals: input.decimals, isActive: true };
      await tx.insert(units).values(row).catch(dup(`A unit with code ${input.code} already exists`));
      return strip(row);
    });
  }

  updateUnit(ctx: RequestContext, id: string, input: UpdateUnitInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const [row] = await tx.update(units).set(input).where(eq(units.id, id)).returning();
      if (!row) throw new NotFoundException('Unit not found');
      return strip(row);
    });
  }

  /* ------------------------------ items ------------------------------ */

  /** Unit factors for the given items (or all), in one go. */
  async unitBook(tx: Tx, itemRows: Item[]): Promise<UnitBook> {
    const allUnits = await tx.select().from(units);
    const unitMap = new Map(allUnits.map((u) => [u.id, u]));
    const ids = itemRows.map((i) => i.id);
    const convs = ids.length ? await tx.select().from(itemUnits).where(inArray(itemUnits.itemId, ids)).orderBy(asc(itemUnits.sort)) : [];
    const factors = new Map<string, Map<string, Decimal>>();
    for (const it of itemRows) {
      const base = unitMap.get(it.baseUnitId)!;
      const mine = convs.filter((c) => c.itemId === it.id).map((c) => ({ unitId: c.unitId, perQty: c.perQty, perUnitId: c.perUnitId }));
      try {
        factors.set(it.id, unitFactors(info(base), mine, allUnits.map(info)));
      } catch {
        factors.set(it.id, new Map([[base.id, new Decimal(1)]])); // stored conversions were checked on save
      }
    }
    return new UnitBook(unitMap, factors);
  }

  listItems(ctx: RequestContext, q: { search?: string | undefined; includeInactive?: boolean | undefined; categoryId?: string | undefined; accountGroupId?: string | undefined; parentId?: string | undefined; products?: 'include' | 'exclude' | 'only' | undefined }) {
    return this.db.withTenant(ctx, async (tx) => {
      const where = [];
      if (!q.includeInactive) where.push(eq(items.isActive, true));
      if (q.categoryId) where.push(inArray(items.categoryId, new CategoryTree(await tx.select().from(categories)).descendants(q.categoryId)));
      if (q.accountGroupId) where.push(q.accountGroupId === 'none' ? sql`${items.accountGroupId} is null` : eq(items.accountGroupId, q.accountGroupId));
      if (q.search) {
        const s = `%${q.search.toLowerCase()}%`;
        where.push(sql`(lower(${items.name}) like ${s} or lower(${items.code}) like ${s} or lower(coalesce(${items.genericName}, '')) like ${s} or ${items.barcode} = ${q.search}
          or ${items.id} in (select item_id from inventory.item_barcodes where barcode = ${q.search}))`);
      }
      if (q.parentId) where.push(eq(items.parentId, q.parentId));
      if (q.products === 'exclude') where.push(sql`${items.variantOptions} is null`);
      if (q.products === 'only') where.push(sql`${items.variantOptions} is not null`);
      const rows = await tx.select().from(items).where(where.length ? and(...where) : undefined).orderBy(asc(items.name));
      return this.present(tx, rows);
    });
  }

  getItem(ctx: RequestContext, id: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const [row] = await tx.select().from(items).where(eq(items.id, id));
      if (!row) throw new NotFoundException('Item not found');
      return (await this.present(tx, [row]))[0]!;
    });
  }

  private async present(tx: Tx, rows: Item[]) {
    const book = await this.unitBook(tx, rows);
    const ids = rows.map((r) => r.id);
    const convs = ids.length ? await tx.select().from(itemUnits).where(inArray(itemUnits.itemId, ids)).orderBy(asc(itemUnits.sort)) : [];
    const stock = ids.length
      ? await tx
          .select({ itemId: lots.itemId, qty: sql<string>`sum(${lots.qtyLeft})`, value: sql<string>`sum(${lots.qtyLeft} * ${lots.unitCost})` })
          .from(lots)
          .where(and(inArray(lots.itemId, ids), gt(lots.qtyLeft, '0'), eq(lots.inTransit, false)))
          .groupBy(lots.itemId)
      : [];
    const onHand = new Map(stock.map((s) => [s.itemId, s]));
    // a product's stock is its variants' stock
    const productIds = rows.filter((r) => r.variantOptions).map((r) => r.id);
    const variantCount = new Map<string, number>();
    if (productIds.length) {
      const pv = await tx
        .select({ itemId: items.parentId, qty: sql<string>`coalesce(sum(${lots.qtyLeft}), 0)`, value: sql<string>`coalesce(sum(${lots.qtyLeft} * ${lots.unitCost}), 0)`, n: sql<number>`count(distinct ${items.id})::int` })
        .from(items).leftJoin(lots, and(eq(lots.itemId, items.id), gt(lots.qtyLeft, '0'), eq(lots.inTransit, false)))
        .where(inArray(items.parentId, productIds)).groupBy(items.parentId);
      for (const v of pv) onHand.set(v.itemId!, { itemId: v.itemId!, qty: v.qty, value: v.value });
      for (const v of pv) variantCount.set(v.itemId!, v.n);
    }
    const parentIds = [...new Set(rows.map((r) => r.parentId).filter((x): x is string => !!x))];
    const parents = new Map((parentIds.length ? await tx.select({ id: items.id, name: items.name, code: items.code, variantOptions: items.variantOptions }).from(items).where(inArray(items.id, parentIds)) : []).map((p) => [p.id, p]));
    const extra = ids.length ? await tx.select().from(itemBarcodes).where(inArray(itemBarcodes.itemId, ids)).orderBy(asc(itemBarcodes.createdAt)) : [];
    const tree = new CategoryTree(await tx.select().from(categories));
    const groups = new Map((await tx.select().from(accountGroups)).map((g) => [g.id, g]));
    return rows.map((r) => {
      const s = onHand.get(r.id);
      const parent = r.parentId ? parents.get(r.parentId) : undefined;
      return {
        ...strip(r),
        hasVariants: !!r.variantOptions,
        variantCount: r.variantOptions ? variantCount.get(r.id) ?? 0 : 0,
        parentName: parent?.name ?? null,
        variantLabel: variantLabel(r.variantValues, parent?.variantOptions),
        extraBarcodes: extra.filter((b) => b.itemId === r.id).map((b) => ({ barcode: b.barcode, unitId: b.unitId, qty: b.qty === null ? null : new Decimal(b.qty).toString() })),
        effectiveVatCode: r.vatCode ?? (r.categoryId ? tree.inherited(r.categoryId, 'vatCode') ?? null : null),
        category: tree.path(r.categoryId),
        accountGroupName: r.accountGroupId ? groups.get(r.accountGroupId)?.name ?? null : null,
        baseUnitCode: book.code(r.baseUnitId),
        units: book.list(r),
        conversions: convs.filter((c) => c.itemId === r.id).map((c) => ({ unitId: c.unitId, qty: new Decimal(c.perQty).toString(), perUnitId: c.perUnitId })),
        onHand: s ? new Decimal(s.qty).toString() : '0',
        avgCost: s && new Decimal(s.qty).gt(0) ? new Decimal(s.value).div(s.qty).toDecimalPlaces(4).toString() : null,
      };
    });
  }

  /** Check conversions resolve, then store them as entered with their base factors. */
  private async saveConversions(tx: Tx, tenantId: string, itemId: string, baseUnitId: string, conversions: ConversionInput[]) {
    const allUnits = await tx.select().from(units);
    const base = allUnits.find((u) => u.id === baseUnitId);
    if (!base) throw new UnprocessableEntityException('Unknown stock unit');
    let factors: Map<string, Decimal>;
    try {
      factors = unitFactors(info(base), conversions.map((c) => ({ unitId: c.unitId, perQty: c.qty, perUnitId: c.perUnitId })), allUnits.map(info));
    } catch (e) {
      if (e instanceof ConversionError) throw new UnprocessableEntityException(e.message);
      throw e;
    }
    const seen = new Set<string>();
    for (const c of conversions) {
      if (seen.has(c.unitId)) throw new UnprocessableEntityException('Each unit can be converted only once');
      seen.add(c.unitId);
    }
    await tx.delete(itemUnits).where(eq(itemUnits.itemId, itemId));
    if (conversions.length) {
      await tx.insert(itemUnits).values(conversions.map((c, i) => ({
        tenantId, itemId, unitId: c.unitId, perQty: c.qty, perUnitId: c.perUnitId, factor: factors.get(c.unitId)!.toFixed(12), sort: i,
      })));
    }
    return factors;
  }

  createItem(ctx: RequestContext, input: ItemInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const [base] = await tx.select().from(units).where(eq(units.id, input.baseUnitId));
      if (!base) throw new UnprocessableEntityException('Unknown stock unit');
      if (input.tracking === 'serial' && base.category !== 'count' && base.category !== 'pack') {
        throw new UnprocessableEntityException('Serial-numbered items are counted one by one: use pcs (or another count unit) as the stock unit');
      }
      const stocked = input.stockMode === 'stocked';
      if (!stocked && (input.tracking !== 'none' || input.hasExpiry)) {
        throw new UnprocessableEntityException('Batches, serial numbers and expiry belong to items kept in stock; an item made when sold uses those of its components');
      }
      if (input.variantOptions && input.extraBarcodes.length) throw new UnprocessableEntityException('A product with variants has no barcodes of its own: each size or colour has its own');
      const accountGroupId = await this.checkClassification(tx, input.categoryId, input.accountGroupId);
      const id = newId();
      await tx.insert(items).values({
        id, tenantId: ctx.tenantId, code: input.code, name: input.name, categoryId: input.categoryId ?? null, accountGroupId, description: input.description,
        barcode: input.variantOptions ? null : input.barcode,
        stockMode: input.stockMode, genericName: input.genericName,
        baseUnitId: input.baseUnitId, tracking: input.tracking, hasExpiry: input.hasExpiry, shelfLifeDays: input.shelfLifeDays ?? null,
        reorderLevel: input.reorderLevel ?? null, purchaseUnitId: input.purchaseUnitId ?? null, salesUnitId: input.salesUnitId ?? null,
        salePrice: input.salePrice ?? null, vatCode: input.vatCode, makeIfShort: input.makeIfShort, weight: input.weight ?? null, variantOptions: input.variantOptions ?? null, isActive: true,
      }).catch(dup(`An item with code ${input.code} (or that barcode) already exists`));
      const factors = await this.saveConversions(tx, ctx.tenantId, id, input.baseUnitId, input.conversions);
      checkDefaultUnits(factors, input.purchaseUnitId, input.salesUnitId);
      await this.saveBarcodes(tx, ctx.tenantId, id, input.extraBarcodes, factors);
      const [row] = await tx.select().from(items).where(eq(items.id, id));
      return (await this.present(tx, [row!]))[0]!;
    });
  }

  updateItem(ctx: RequestContext, id: string, input: UpdateItemInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const [cur] = await tx.select().from(items).where(eq(items.id, id));
      if (!cur) throw new NotFoundException('Item not found');
      const { conversions, extraBarcodes, variantOptions, ...rest } = input;
      if (cur.parentId) {
        const shared = SHARED.filter((k) => rest[k] !== undefined && rest[k] !== cur[k]);
        if (shared.length || conversions) throw new UnprocessableEntityException('Sizes and colours share these with their product: change them on the product');
      }
      if (variantOptions) {
        if (!cur.variantOptions) throw new UnprocessableEntityException('Only a product with variants has options; make a new product to sell this in sizes or colours');
        await this.checkOptionChange(tx, cur, variantOptions);
      }
      if (cur.variantOptions && (rest.barcode || extraBarcodes?.length)) throw new UnprocessableEntityException('A product with variants has no barcodes of its own: each size or colour has its own');
      if (rest.makeIfShort && (rest.stockMode ?? cur.stockMode) !== 'stocked') throw new UnprocessableEntityException('Only items kept in stock can be made when short');
      if (rest.categoryId !== undefined || rest.accountGroupId !== undefined) {
        await this.checkClassification(tx, rest.categoryId ?? null, rest.accountGroupId === undefined ? cur.accountGroupId : rest.accountGroupId);
      }
      const hasExpiry = rest.hasExpiry ?? cur.hasExpiry;
      if (!hasExpiry && (rest.shelfLifeDays ?? null)) throw new UnprocessableEntityException('Shelf life only applies to items with an expiry date');
      // a product's stock is its variants'
      const family = cur.variantOptions ? [id, ...(await tx.select({ id: items.id }).from(items).where(eq(items.parentId, id))).map((v) => v.id)] : [id];
      if (rest.stockMode && rest.stockMode !== cur.stockMode) {
        const [st] = await tx.select({ n: sql<string>`coalesce(sum(${lots.qtyLeft}), 0)` }).from(lots).where(inArray(lots.itemId, family));
        if (rest.stockMode !== 'stocked' && new Decimal(st!.n).gt(0)) throw new UnprocessableEntityException(`${cur.name} still has stock; issue or adjust it out before it can stop being kept in stock`);
        if (rest.stockMode !== 'stocked' && (cur.tracking !== 'none' || hasExpiry)) throw new UnprocessableEntityException('Turn off batches, serials and expiry first: an item made when sold uses those of its components');
      }
      const makeIfShort = (rest.stockMode ?? cur.stockMode) === 'stocked' ? rest.makeIfShort : false;
      await tx.update(items).set({ ...rest, ...(makeIfShort === undefined ? {} : { makeIfShort }), ...(variantOptions ? { variantOptions } : {}), ...(hasExpiry ? {} : { shelfLifeDays: null }), updatedAt: new Date() }).where(eq(items.id, id))
        .catch(dup('Another item already has that barcode'));
      if (conversions) await this.saveConversions(tx, ctx.tenantId, id, cur.baseUnitId, conversions);
      // the product's shared fields go to every size and colour
      if (cur.variantOptions && family.length > 1) {
        const [prod] = await tx.select().from(items).where(eq(items.id, id));
        const shared = Object.fromEntries(SHARED.map((k) => [k, prod![k]]));
        await tx.update(items).set({ ...shared, updatedAt: new Date() }).where(eq(items.parentId, id));
        if (conversions) for (const v of family.slice(1)) await this.saveConversions(tx, ctx.tenantId, v, cur.baseUnitId, conversions);
      }
      const [row] = await tx.select().from(items).where(eq(items.id, id));
      if (extraBarcodes) {
        const book = await this.unitBook(tx, [row!]);
        await this.saveBarcodes(tx, ctx.tenantId, id, extraBarcodes, new Map(book.list(row!).map((u) => [u.unitId, new Decimal(u.factor)])));
      }
      const out = (await this.present(tx, [row!]))[0]!;
      const avail = new Set(out.units.map((u) => u.unitId));
      for (const u of [row!.purchaseUnitId, row!.salesUnitId]) {
        if (u && !avail.has(u)) throw new UnprocessableEntityException('The default purchase or sales unit no longer converts to the stock unit');
      }
      return out;
    });
  }

  /** Options can gain values and be renamed in order; values a variant uses can't go. */
  private async checkOptionChange(tx: Tx, product: Item, next: { name: string; values: string[] }[]) {
    const prev = product.variantOptions!;
    if (next.length !== prev.length || next.some((o, i) => o.name !== prev[i]!.name)) {
      throw new UnprocessableEntityException('Options can gain values, but not be added, removed or renamed once the product exists');
    }
    const used = await tx.select({ values: items.variantValues }).from(items).where(eq(items.parentId, product.id));
    for (const o of next) {
      for (const u of used) {
        const v = u.values?.[o.name];
        if (v && !o.values.includes(v)) throw new UnprocessableEntityException(`${o.name} ${v} is used by a variant; deactivate that variant instead of removing the value`);
      }
    }
  }

  /** Add sizes/colours to a product. Each takes the product's shared fields, units and price. */
  createVariants(ctx: RequestContext, productId: string, input: VariantsInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const [p] = await tx.select().from(items).where(eq(items.id, productId)).for('update');
      if (!p) throw new NotFoundException('Item not found');
      const options = p.variantOptions;
      if (!options) throw new UnprocessableEntityException(`${p.name} has no options (size, colour...); give it options first`);
      const existing = await tx.select({ values: items.variantValues }).from(items).where(eq(items.parentId, productId));
      const key = (v: Record<string, string>) => options.map((o) => v[o.name]).join('\u0001').toLowerCase();
      const seen = new Set(existing.map((e) => key(e.values ?? {})));
      const convs = await tx.select().from(itemUnits).where(eq(itemUnits.itemId, productId)).orderBy(asc(itemUnits.sort));
      const ids: string[] = [];
      for (const [i, v] of input.variants.entries()) {
        const values: Record<string, string> = {};
        for (const o of options) {
          const given = Object.entries(v.values).find(([k]) => k.toLowerCase() === o.name.toLowerCase())?.[1];
          const match = given ? o.values.find((x) => x.toLowerCase() === given.toLowerCase()) : undefined;
          if (!match) throw new UnprocessableEntityException(`Variant ${i + 1}: choose a ${o.name} (${o.values.join(', ')})`);
          values[o.name] = match;
        }
        if (Object.keys(v.values).length !== options.length) throw new UnprocessableEntityException(`Variant ${i + 1}: ${p.name} has the options ${options.map((o) => o.name).join(', ')} only`);
        const k = key(values);
        if (seen.has(k)) throw new ConflictException(`${p.name} ${variantLabel(values, options)} already exists`);
        seen.add(k);
        const label = variantLabel(values, options)!;
        const code = v.code ?? `${p.code}-${options.map((o) => values[o.name]!.replace(/[^A-Za-z0-9]+/g, '')).join('-')}`.toUpperCase().slice(0, 30);
        const id = newId();
        await tx.insert(items).values({
          ...p, id, code, name: `${p.name} - ${label}`, barcode: v.barcode ?? null, parentId: productId, variantOptions: null, variantValues: values,
          salePrice: v.salePrice ?? p.salePrice, reorderLevel: null, createdAt: new Date(), updatedAt: new Date(),
        }).catch(dup(`Variant ${i + 1}: an item with code ${code} (or that barcode) already exists`));
        if (convs.length) await tx.insert(itemUnits).values(convs.map((c) => ({ ...c, itemId: id })));
        ids.push(id);
      }
      const rows = await tx.select().from(items).where(inArray(items.id, ids));
      return this.present(tx, rows);
    });
  }

  private async saveBarcodes(tx: Tx, tenantId: string, itemId: string, list: ExtraBarcode[], factors: Map<string, Decimal>) {
    for (const b of list) if (b.unitId && !factors.has(b.unitId)) throw new UnprocessableEntityException(`Barcode ${b.barcode}: its unit doesn't convert to the item's stock unit`);
    await tx.delete(itemBarcodes).where(eq(itemBarcodes.itemId, itemId));
    if (list.length) {
      await tx.insert(itemBarcodes).values(list.map((b) => ({ tenantId, itemId, barcode: b.barcode, unitId: b.unitId ?? null, qty: b.qty ?? null })))
        .catch(dup('One of those barcodes already belongs to another item'));
    }
  }

  /**
   * An item from a scan or a typed code: its own barcode, an extra barcode (with the quantity that
   * scan means), or its item code.
   */
  async findByCode(tx: Tx, code: string): Promise<{ item: Item; unitId: string | null; qty: string | null } | null> {
    const [own] = await tx.select().from(items).where(eq(items.barcode, code));
    if (own) return { item: own, unitId: null, qty: null };
    const [extra] = await tx.select({ item: items, unitId: itemBarcodes.unitId, qty: itemBarcodes.qty }).from(itemBarcodes).innerJoin(items, eq(items.id, itemBarcodes.itemId)).where(eq(itemBarcodes.barcode, code));
    if (extra) return { item: extra.item, unitId: extra.unitId, qty: extra.qty === null ? null : new Decimal(extra.qty).toString() };
    const [byCode] = await tx.select().from(items).where(sql`lower(${items.code}) = ${code.toLowerCase()}`);
    return byCode ? { item: byCode, unitId: null, qty: null } : null;
  }

  /**
   * Check the category and account group exist; an item given no account group (undefined, not null)
   * takes its category's (or the nearest parent's).
   */
  private async checkClassification(tx: Tx, categoryId: string | null | undefined, accountGroupId: string | null | undefined): Promise<string | null> {
    let group = accountGroupId;
    if (categoryId) {
      const tree = new CategoryTree(await tx.select().from(categories));
      const c = tree.byId.get(categoryId);
      if (!c) throw new UnprocessableEntityException('Unknown category');
      if (!c.isActive) throw new UnprocessableEntityException(`The category ${c.name} is no longer in use`);
      if (group === undefined) group = tree.inherited(categoryId, 'accountGroupId');
    }
    if (group) {
      const [g] = await tx.select().from(accountGroups).where(eq(accountGroups.id, group));
      if (!g) throw new UnprocessableEntityException('Unknown account group');
      if (!g.isActive) throw new UnprocessableEntityException(`The account group ${g.name} is no longer in use`);
    }
    return group ?? null;
  }

  /* ------------------------------ recipes ------------------------------ */

  /** The active recipe of an item made when sold (the newest, if there are several). */
  async saleRecipe(tx: Tx, itemId: string) {
    const [r] = await tx.select().from(recipes).where(and(eq(recipes.outputItemId, itemId), eq(recipes.isActive, true))).orderBy(desc(recipes.updatedAt)).limit(1);
    if (!r) return null;
    const comps = await tx.select().from(recipeComponents).where(eq(recipeComponents.recipeId, r.id)).orderBy(asc(recipeComponents.lineNo));
    return { ...r, components: comps };
  }

  listRecipes(ctx: RequestContext) {
    return this.db.withTenant(ctx, async (tx) => {
      const rows = await tx.select().from(recipes).orderBy(asc(recipes.name));
      const comps = rows.length ? await tx.select().from(recipeComponents).where(inArray(recipeComponents.recipeId, rows.map((r) => r.id))).orderBy(asc(recipeComponents.lineNo)) : [];
      return rows.map((r) => ({ ...strip(r), components: comps.filter((c) => c.recipeId === r.id).map(strip) }));
    });
  }

  getRecipe(ctx: RequestContext, id: string) {
    return this.db.withTenant(ctx, async (tx) => this.loadRecipe(tx, id));
  }

  private async loadRecipe(tx: Tx, id: string) {
    const [r] = await tx.select().from(recipes).where(eq(recipes.id, id));
    if (!r) throw new NotFoundException('Recipe not found');
    const comps = await tx.select().from(recipeComponents).where(eq(recipeComponents.recipeId, id)).orderBy(asc(recipeComponents.lineNo));
    return { ...strip(r), components: comps.map(strip) };
  }

  private async checkRecipe(tx: Tx, input: Omit<RecipeInput, 'code'>) {
    const ids = [input.outputItemId, ...input.components.map((c) => c.itemId)];
    const rows = await tx.select().from(items).where(inArray(items.id, ids));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const book = await this.unitBook(tx, rows);
    const out = byId.get(input.outputItemId);
    if (!out) throw new UnprocessableEntityException('Unknown finished item');
    if (out.stockMode === 'service') throw new UnprocessableEntityException(`${out.name} is a service and can't be made from a recipe`);
    book.factor(out, input.outputUnitId);
    for (const c of input.components) {
      const it = byId.get(c.itemId);
      if (!it) throw new UnprocessableEntityException('Unknown component item');
      if (it.id === out.id) throw new UnprocessableEntityException(`${it.name} can't be a component of itself`);
      if (it.stockMode === 'service') throw new UnprocessableEntityException(`${it.name} is a service, not a stock item`);
      book.factor(it, c.unitId);
    }
  }

  private async writeComponents(tx: Tx, tenantId: string, recipeId: string, comps: RecipeInput['components']) {
    await tx.delete(recipeComponents).where(eq(recipeComponents.recipeId, recipeId));
    await tx.insert(recipeComponents).values(comps.map((c, i) => ({ id: newId(), tenantId, recipeId, lineNo: i + 1, itemId: c.itemId, qty: c.qty, unitId: c.unitId, notes: c.notes })));
  }

  createRecipe(ctx: RequestContext, input: RecipeInput) {
    return this.db.withTenant(ctx, async (tx) => {
      await this.checkRecipe(tx, input);
      const id = newId();
      await tx.insert(recipes).values({ id, tenantId: ctx.tenantId, code: input.code, name: input.name, outputItemId: input.outputItemId, outputQty: input.outputQty, outputUnitId: input.outputUnitId, notes: input.notes, isActive: true })
        .catch(dup(`A recipe with code ${input.code} already exists`));
      await this.writeComponents(tx, ctx.tenantId, id, input.components);
      return this.loadRecipe(tx, id);
    });
  }

  updateRecipe(ctx: RequestContext, id: string, input: UpdateRecipeInput) {
    return this.db.withTenant(ctx, async (tx) => {
      await this.checkRecipe(tx, input);
      const [row] = await tx.update(recipes).set({ name: input.name, outputItemId: input.outputItemId, outputQty: input.outputQty, outputUnitId: input.outputUnitId, notes: input.notes, ...(input.isActive === undefined ? {} : { isActive: input.isActive }), updatedAt: new Date() })
        .where(eq(recipes.id, id)).returning();
      if (!row) throw new NotFoundException('Recipe not found');
      await this.writeComponents(tx, ctx.tenantId, id, input.components);
      return this.loadRecipe(tx, id);
    });
  }

  /** The recipe scaled to a quantity of output, with what each component costs and whether the store has enough. */
  plan(ctx: RequestContext, recipeId: string, q: PlanQuery) {
    return this.db.withTenant(ctx, async (tx) => {
      const r = await this.loadRecipe(tx, recipeId);
      const ids = [r.outputItemId, ...r.components.map((c) => c.itemId)];
      const rows = await tx.select().from(items).where(inArray(items.id, ids));
      const byId = new Map(rows.map((x) => [x.id, x]));
      const book = await this.unitBook(tx, rows);
      const out = byId.get(r.outputItemId)!;
      const recipeBase = toBase(r.outputQty, book.factor(out, r.outputUnitId));
      const wantBase = toBase(q.qty, book.factor(out, q.unitId ?? r.outputUnitId));
      const scale = wantBase.div(recipeBase);
      const where = [inArray(lots.itemId, ids), gt(lots.qtyLeft, '0')];
      if (q.warehouseId) where.push(eq(lots.warehouseId, q.warehouseId));
      const stock = await tx.select({ itemId: lots.itemId, qty: sql<string>`sum(${lots.qtyLeft})`, value: sql<string>`sum(${lots.qtyLeft} * ${lots.unitCost})` })
        .from(lots).where(and(...where)).groupBy(lots.itemId);
      const have = new Map(stock.map((s) => [s.itemId, s]));
      let cost = new Decimal(0);
      const components = r.components.map((c) => {
        const it = byId.get(c.itemId)!;
        const f = book.factor(it, c.unitId);
        const qty = new Decimal(c.qty).times(scale).toDecimalPlaces(6, Decimal.ROUND_HALF_UP);
        const baseQty = toBase(qty, f);
        const s = have.get(c.itemId);
        const avail = new Decimal(s?.qty ?? 0);
        const avg = s && avail.gt(0) ? new Decimal(s.value).div(avail) : new Decimal(0);
        const estCost = baseQty.times(avg).toDecimalPlaces(4);
        cost = cost.plus(estCost);
        return {
          itemId: c.itemId, itemCode: it.code, itemName: it.name, unitId: c.unitId, unitCode: book.code(c.unitId), qty: qty.toString(),
          baseQty: baseQty.toString(), baseUnitCode: book.code(it.baseUnitId), available: avail.toString(), short: baseQty.gt(avail), estimatedCost: estCost.toString(),
        };
      });
      return {
        recipeId: r.id, outputItemId: out.id, outputItemName: out.name, qty: q.qty, unitId: q.unitId ?? r.outputUnitId, unitCode: book.code(q.unitId ?? r.outputUnitId),
        scale: scale.toDecimalPlaces(6).toString(), components, estimatedCost: cost.toString(),
      };
    });
  }
}

const info = (u: Unit): UnitInfo => ({ id: u.id, code: u.code, category: u.category, ratio: u.ratio });

function checkDefaultUnits(factors: Map<string, Decimal>, ...ids: (string | null | undefined)[]) {
  for (const u of ids) if (u && !factors.has(u)) throw new UnprocessableEntityException('The default purchase or sales unit must convert to the stock unit; add a conversion for it');
}

/** Turn a unique-violation into a message for people. */
function dup(message: string) {
  return (err: unknown) => {
    let e: unknown = err;
    for (let i = 0; i < 4 && e && typeof e === 'object'; i++) {
      if ((e as { code?: string }).code === '23505') throw new ConflictException(message);
      e = (e as { cause?: unknown }).cause;
    }
    throw err;
  };
}
export { dup };
