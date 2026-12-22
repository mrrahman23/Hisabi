import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { type AppAbility, canOn } from '@erp/authz';
import { DATABASE, type Db, newId, type RequestContext, type Tx } from '@erp/platform';
import { INVENTORY_API, type InventoryApi } from '@erp/inventory-contracts';
import { TAX_API, type TaxApi } from '@erp/accounting-contracts';
import type { RegisterInput, UpdateRegisterInput } from '@erp/sales-contracts';
import { registers, shifts } from './db/schema.js';

export type Register = typeof registers.$inferSelect;
const num = (v: string) => String(Number(v));
export const registerDto = ({ tenantId: _t, ...r }: Register) => ({ ...r, roundTo: num(r.roundTo), serviceChargePct: num(r.serviceChargePct), maxDiscountPct: num(r.maxDiscountPct) });

/** Where a register is, for scoped roles (a cashier for one shop or branch). */
export const placeOf = (r: Pick<Register, 'warehouseId' | 'branchId' | 'companyId'>) => ({ location_id: r.warehouseId, branch_id: r.branchId, company_id: r.companyId });

/** Registers (tills): which store they sell from, how they take money, what the receipt says. */
@Injectable()
export class RegistersService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(INVENTORY_API) private readonly inventory: InventoryApi,
    @Inject(TAX_API) private readonly tax: TaxApi,
  ) {}

  /** Every register, with whether this user may sell on it. */
  list(ctx: RequestContext, ability: AppAbility) {
    return this.db.withTenant(ctx, async (tx) => {
      const rows = await tx.select().from(registers).orderBy(asc(registers.code));
      const open = await tx.select({ registerId: shifts.registerId, id: shifts.id, number: shifts.number, openedBy: shifts.openedBy, openedAt: shifts.openedAt }).from(shifts).where(eq(shifts.status, 'open'));
      const stores = new Map<string, string>();
      for (const r of rows) if (!stores.has(r.warehouseId)) stores.set(r.warehouseId, (await this.inventory.store(ctx, r.warehouseId))?.name ?? '');
      return rows.map((r) => ({
        ...registerDto(r), warehouseName: stores.get(r.warehouseId) ?? '', canUse: r.isActive && canOn(ability, 'sales.pos:use', placeOf(r)),
        openShift: open.find((s) => s.registerId === r.id) ?? null,
      }));
    });
  }

  get(ctx: RequestContext, id: string) {
    return this.db.withTenant(ctx, async (tx) => registerDto(await this.load(tx, id)));
  }

  async load(tx: Tx, id: string): Promise<Register> {
    const [r] = await tx.select().from(registers).where(eq(registers.id, id));
    if (!r) throw new NotFoundException('Register not found');
    return r;
  }

  assertUse(ability: AppAbility, r: Register) {
    if (!r.isActive) throw new UnprocessableEntityException(`Register ${r.code} is not in use`);
    if (!canOn(ability, 'sales.pos:use', placeOf(r))) throw new ForbiddenException(`You can't sell on register ${r.code}`);
  }

  private async place(ctx: RequestContext, warehouseId: string) {
    const w = await this.inventory.store(ctx, warehouseId);
    if (!w) throw new UnprocessableEntityException('Store not found');
    if (!w.isActive) throw new UnprocessableEntityException(`${w.name} is not active`);
    return w;
  }

  async create(ctx: RequestContext, input: RegisterInput) {
    const w = await this.place(ctx, input.warehouseId);
    return this.db.withTenant(ctx, async (tx) => {
      const id = newId();
      await tx.insert(registers).values({
        id, tenantId: ctx.tenantId, code: input.code.toUpperCase(), name: input.name, warehouseId: w.id, branchId: w.branchId, companyId: w.companyId,
        pricesIncludeVat: input.pricesIncludeVat, cashAccountId: input.cashAccountId ?? null, paymentMethods: input.paymentMethods, cashReasons: input.cashReasons,
        roundTo: input.roundTo, serviceChargePct: input.serviceChargePct, maxDiscountPct: input.maxDiscountPct,
        receiptHeader: input.receiptHeader, receiptFooter: input.receiptFooter, categoryIds: input.categoryIds, isActive: true,
      }).catch((e: unknown) => {
        if (isUnique(e)) throw new ConflictException(`A register with code ${input.code} already exists`);
        throw e;
      });
      return registerDto(await this.load(tx, id));
    });
  }

  async update(ctx: RequestContext, id: string, input: UpdateRegisterInput) {
    const w = input.warehouseId ? await this.place(ctx, input.warehouseId) : null;
    return this.db.withTenant(ctx, async (tx) => {
      const cur = await this.load(tx, id);
      if (w && w.id !== cur.warehouseId) {
        const [open] = await tx.select({ n: shifts.number }).from(shifts).where(and(eq(shifts.registerId, id), eq(shifts.status, 'open')));
        if (open) throw new ConflictException(`Close shift ${open.n} before moving the register to another store`);
      }
      await tx.update(registers).set({
        ...input, ...(w ? { warehouseId: w.id, branchId: w.branchId, companyId: w.companyId } : {}), updatedAt: new Date(),
      }).where(eq(registers.id, id));
      return registerDto(await this.load(tx, id));
    });
  }

  /**
   * What a till keeps on the device to sell offline: the register, everything it sells with prices,
   * VAT rates and stock in its store, and the open shift.
   */
  async bootstrap(ctx: RequestContext, ability: AppAbility, id: string) {
    const r = await this.db.withTenant(ctx, async (tx) => this.load(tx, id));
    this.assertUse(ability, r);
    const [catalog, taxCodes, store] = await Promise.all([this.inventory.catalog(ctx, r.warehouseId), this.tax.codes(ctx), this.inventory.store(ctx, r.warehouseId)]);
    const openShift = await this.db.withTenant(ctx, async (tx) => (await tx.select().from(shifts).where(and(eq(shifts.registerId, id), eq(shifts.status, 'open'))))[0] ?? null);
    return {
      register: { ...registerDto(r), warehouseName: store?.name ?? '' },
      catalog,
      taxCodes: taxCodes.map((t) => ({ code: t.code, name: t.name, rate: t.rate, isActive: t.isActive })),
      openShift: openShift ? { id: openShift.id, number: openShift.number, openedBy: openShift.openedBy, openedAt: openShift.openedAt, openingFloat: num(openShift.openingFloat), businessDate: openShift.openDate } : null,
      serverTime: new Date().toISOString(),
    };
  }
}

export function isUnique(err: unknown): boolean {
  let e: unknown = err;
  for (let i = 0; i < 4 && e && typeof e === 'object'; i++) {
    if ((e as { code?: string }).code === '23505') return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}
