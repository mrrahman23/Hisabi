import { ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { asc, eq, sql } from 'drizzle-orm';
import { type AppAbility, canOn } from '@erp/authz';
import { DATABASE, type Db, newId, type RequestContext, type Tx } from '@erp/platform';
import { STANDARD_UNITS } from '@erp/inventory-contracts';
import { type LocationInfo, ORG_API, type OrgApi } from '@erp/org-contracts';
import { units, warehouses } from './db/schema.js';

export type Store = typeof warehouses.$inferSelect;
export interface StoreFilter { warehouseId?: string | undefined; branchId?: string | undefined; companyId?: string | undefined }

/**
 * Stores are the organization's stock-holding locations (warehouses, showrooms, shops, kitchens…),
 * kept here as a copy with the same id so stock rows have foreign keys and reports can group by
 * branch and company. The copy is refreshed from ORG_API when stores are listed or a new id shows up.
 *
 * Access: a role given for a company, branch or location only reaches the stores inside it.
 */
@Injectable()
export class StoresService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(ORG_API) private readonly org: OrgApi,
  ) {}

  status(ctx: RequestContext) {
    return this.db.withTenant(ctx, async (tx) => {
      await this.sync(tx, ctx);
      const [u] = await tx.select({ n: sql<number>`count(*)::int` }).from(units);
      const [w] = await tx.select({ n: sql<number>`count(*)::int` }).from(warehouses).where(eq(warehouses.isActive, true));
      return { setUp: (u?.n ?? 0) > 0 && (w?.n ?? 0) > 0, units: u?.n ?? 0, warehouses: w?.n ?? 0 };
    });
  }

  /** Standard units, the first company and branch if the organization is empty, and a first store. Safe to repeat. */
  setup(ctx: RequestContext, input: { warehouseName: string; companyName?: string | undefined }) {
    return this.db.withTenant(ctx, async (tx) => {
      const have = new Set((await tx.select({ code: units.code }).from(units)).map((u) => u.code.toLowerCase()));
      const add = STANDARD_UNITS.filter((u) => !have.has(u.code));
      if (add.length) await tx.insert(units).values(add.map((u) => ({ id: newId(), tenantId: ctx.tenantId, ...u, isActive: true })));
      await this.sync(tx, ctx);
      const stores = await this.org.locations(ctx, { holdsStock: true });
      if (!stores.some((s) => s.isActive)) {
        const { branchId } = await this.org.ensureDefault(ctx, { companyName: input.companyName || 'My company' });
        await this.org.ensureLocation(ctx, { branchId, code: 'MAIN', name: input.warehouseName, kind: 'warehouse', holdsStock: true });
        await this.sync(tx, ctx);
      }
      return { unitsAdded: add.length };
    });
  }

  list(ctx: RequestContext) {
    return this.db.withTenant(ctx, async (tx) => {
      await this.sync(tx, ctx);
      const org = new Map((await this.org.locations(ctx)).map((l) => [l.id, l]));
      return (await tx.select().from(warehouses).orderBy(asc(warehouses.name))).map(({ tenantId: _t, syncedAt: _s, ...w }) => {
        const l = org.get(w.id);
        return { ...w, branchName: l?.branchName ?? null, companyName: l?.companyName ?? null };
      });
    });
  }

  /** Make the given store usable as the default for new documents. */
  setDefault(ctx: RequestContext, id: string) {
    return this.db.withTenant(ctx, async (tx) => {
      const [w] = await tx.select().from(warehouses).where(eq(warehouses.id, id));
      if (!w) throw new NotFoundException('Store not found');
      await tx.update(warehouses).set({ isDefault: false }).where(eq(warehouses.isDefault, true));
      await tx.update(warehouses).set({ isDefault: true }).where(eq(warehouses.id, id));
    });
  }

  /**
   * Refresh the copy from the organization. Stores that exist only here (made before the
   * organization module) are added to the organization under its first branch, keeping their id.
   */
  async sync(tx: Tx, ctx: RequestContext): Promise<void> {
    let all = await this.org.locations(ctx);
    const local = await tx.select().from(warehouses);
    const known = new Set(all.map((l) => l.id));
    const orphans = local.filter((w) => !known.has(w.id));
    if (orphans.length) {
      const { branchId } = await this.org.ensureDefault(ctx, { companyName: 'My company' });
      for (const w of orphans) await this.org.ensureLocation(ctx, { id: w.id, branchId, code: w.code, name: w.name, kind: 'warehouse', holdsStock: true, address: w.address });
      all = await this.org.locations(ctx);
    }
    const stock = all.filter((l) => l.holdsStock || local.some((w) => w.id === l.id));
    for (const l of stock) await this.upsert(tx, ctx, l);
    const [def] = await tx.select({ id: warehouses.id }).from(warehouses).where(sql`${warehouses.isDefault} and ${warehouses.isActive}`);
    if (!def) {
      const [first] = await tx.select({ id: warehouses.id }).from(warehouses).where(eq(warehouses.isActive, true)).orderBy(asc(warehouses.createdAt)).limit(1);
      if (first) {
        await tx.update(warehouses).set({ isDefault: false }).where(eq(warehouses.isDefault, true));
        await tx.update(warehouses).set({ isDefault: true }).where(eq(warehouses.id, first.id));
      }
    }
  }

  private async upsert(tx: Tx, ctx: RequestContext, l: LocationInfo) {
    const values = { code: l.code, name: l.name, address: l.address, kind: l.kind, branchId: l.branchId, companyId: l.companyId, isActive: l.isActive && l.holdsStock, syncedAt: new Date() };
    await tx.insert(warehouses).values({ id: l.id, tenantId: ctx.tenantId, isDefault: false, ...values })
      .onConflictDoUpdate({ target: warehouses.id, set: values });
  }

  /** The store, refreshing the copy once if it is new. */
  async get(tx: Tx, ctx: RequestContext, id: string): Promise<Store> {
    let [w] = await tx.select().from(warehouses).where(eq(warehouses.id, id));
    if (!w) {
      await this.sync(tx, ctx);
      [w] = await tx.select().from(warehouses).where(eq(warehouses.id, id));
    }
    if (!w) throw new UnprocessableEntityException('Store not found: add it as a location that holds stock under Organization');
    return w;
  }

  /** Can this user do `key` in this store? (company / branch / location scopes) */
  can(ability: AppAbility, key: string, w: Pick<Store, 'id' | 'branchId' | 'companyId'>): boolean {
    return canOn(ability, key, { location_id: w.id, branch_id: w.branchId, company_id: w.companyId });
  }

  assert(ability: AppAbility, key: string, w: Store): void {
    if (!this.can(ability, key, w)) throw new ForbiddenException(`You can't do this in ${w.name}`);
  }

  /**
   * Store ids a query may cover: null means every store (no restriction, no filter);
   * otherwise only these (possibly none).
   */
  async ids(tx: Tx, ability: AppAbility, key: string, f: StoreFilter = {}): Promise<string[] | null> {
    const all = await tx.select().from(warehouses);
    const allowed = all.filter((w) => this.can(ability, key, w));
    const picked = allowed.filter((w) => (!f.warehouseId || w.id === f.warehouseId) && (!f.branchId || w.branchId === f.branchId) && (!f.companyId || w.companyId === f.companyId));
    if (picked.length === all.length) return null;
    return picked.map((w) => w.id);
  }
}
