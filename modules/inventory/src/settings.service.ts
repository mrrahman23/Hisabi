import { Inject, Injectable } from '@nestjs/common';
import { DATABASE, type Db, newId, type RequestContext, type Tx } from '@erp/platform';
import { BUSINESS_PROFILES, type BusinessType, type SettingsInput, type TransferReceipt } from '@erp/inventory-contracts';
import { settings, units } from './db/schema.js';

export interface InventorySettings { businessType: BusinessType; transferReceipt: TransferReceipt }
const DEFAULTS: InventorySettings = { businessType: 'trading', transferReceipt: 'between_branches' };

/** Business type (pharmacy, restaurant, bar…) and how transfers behave. One row per tenant. */
@Injectable()
export class SettingsService {
  constructor(@Inject(DATABASE) private readonly db: Db) {}

  async read(tx: Tx, _ctx: RequestContext): Promise<InventorySettings> {
    const [row] = await tx.select().from(settings);
    return row ? { businessType: row.businessType, transferReceipt: row.transferReceipt } : DEFAULTS;
  }

  get(ctx: RequestContext) {
    return this.db.withTenant(ctx, async (tx) => this.present(await this.read(tx, ctx)));
  }

  /** Choosing a business type adds its units (peg, strip, plate…) if they are missing. */
  update(ctx: RequestContext, input: SettingsInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const next = { ...(await this.read(tx, ctx)), ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) } as InventorySettings;
      await tx.insert(settings).values({ tenantId: ctx.tenantId, ...next, updatedAt: new Date() })
        .onConflictDoUpdate({ target: settings.tenantId, set: { ...next, updatedAt: new Date() } });
      const added = input.businessType ? await this.addProfileUnits(tx, ctx, input.businessType) : 0;
      return { ...this.present(next), unitsAdded: added };
    });
  }

  private async addProfileUnits(tx: Tx, ctx: RequestContext, type: BusinessType) {
    const have = new Set((await tx.select({ code: units.code }).from(units)).map((u) => u.code.toLowerCase()));
    const add = BUSINESS_PROFILES[type].units.filter((u) => !have.has(u.code));
    if (add.length) await tx.insert(units).values(add.map((u) => ({ id: newId(), tenantId: ctx.tenantId, ...u, isActive: true })));
    return add.length;
  }

  private present(s: InventorySettings) {
    const p = BUSINESS_PROFILES[s.businessType];
    return { ...s, itemDefaults: p.itemDefaults, hint: p.hint };
  }
}
