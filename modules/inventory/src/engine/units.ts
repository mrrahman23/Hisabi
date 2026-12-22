import { Decimal } from 'decimal.js';

/** What the conversion engine needs to know about a unit. */
export interface UnitInfo { id: string; code: string; category: string; ratio: string | null }
/** An item conversion as entered: 1 unit = perQty perUnit. */
export interface Conversion { unitId: string; perQty: string; perUnitId: string }

export class ConversionError extends Error {}

/**
 * Base units per one of each unit the item can be counted in.
 *
 * - The base unit's family converts by ratio (base kg: g = 0.001, ton = 1000).
 * - Each conversion links one more unit, in the order given, from a unit that already converts:
 *   "1 l = 0.92 kg" makes litres work; then "1 bottle = 750 ml" works because ml is a litre-family unit.
 * - Once any unit of a family converts, the rest of that family follows by ratio.
 */
export function unitFactors(baseUnit: UnitInfo, conversions: Conversion[], allUnits: UnitInfo[]): Map<string, Decimal> {
  const byId = new Map(allUnits.map((u) => [u.id, u]));
  const factors = new Map<string, Decimal>([[baseUnit.id, new Decimal(1)]]);
  const fillFamily = (anchor: UnitInfo, anchorFactor: Decimal) => {
    if (anchor.category === 'pack' || !anchor.ratio) return;
    for (const u of allUnits) {
      if (u.category === anchor.category && u.ratio && !factors.has(u.id)) factors.set(u.id, anchorFactor.times(u.ratio).div(anchor.ratio));
    }
  };
  fillFamily(baseUnit, new Decimal(1));

  for (const c of conversions) {
    const unit = byId.get(c.unitId);
    const per = byId.get(c.perUnitId);
    if (!unit || !per) throw new ConversionError('A conversion refers to an unknown unit');
    if (c.unitId === c.perUnitId) throw new ConversionError(`A conversion of ${unit.code} must be to another unit`);
    const perFactor = factors.get(per.id);
    if (!perFactor) {
      throw new ConversionError(`Can't use ${per.code} yet: first say how ${per.code} relates to ${baseUnit.code} (or list that conversion earlier)`);
    }
    const f = perFactor.times(c.perQty);
    if (f.lte(0)) throw new ConversionError(`1 ${unit.code} must be more than zero`);
    const known = factors.get(unit.id);
    if (known && !known.minus(f).abs().lte(known.times('1e-9'))) {
      throw new ConversionError(`${unit.code} already converts to ${baseUnit.code} (1 ${unit.code} = ${fmt(known)} ${baseUnit.code}); remove one of the two`);
    }
    factors.set(unit.id, f);
    if (unit.category !== 'pack' && unit.category !== baseUnit.category) fillFamily(unit, f);
  }
  return factors;
}

/** Quantity in base units, rounded to 6 decimals. */
export function toBase(qty: string | Decimal, factor: Decimal): Decimal {
  return new Decimal(qty).times(factor).toDecimalPlaces(6, Decimal.ROUND_HALF_UP);
}

export const fmt = (d: Decimal) => d.toDecimalPlaces(6).toString();
