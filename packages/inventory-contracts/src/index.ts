import { z } from 'zod';

/**
 * For an update (PATCH): every field optional and without its default, so only what is sent changes.
 * (zod keeps a field's default inside .partial(), which would reset fields the caller left out.)
 */
function patchOf<T extends z.ZodRawShape>(schema: z.ZodObject<T>): ReturnType<z.ZodObject<T>['partial']> {
  const shape: Record<string, z.ZodType> = {};
  for (const [k, v] of Object.entries(schema.shape)) shape[k] = (v instanceof z.ZodDefault ? (v.unwrap() as z.ZodType) : (v as z.ZodType)).optional();
  return z.object(shape) as unknown as ReturnType<z.ZodObject<T>['partial']>;
}
import type { RequestContext } from '@erp/platform';

/* ---------------------------------------------------------------------------------------------
 * Numbers travel as decimal strings to avoid floating-point errors; numbers are accepted on input.
 * Quantities have up to 6 decimals (0.000750 kg is 750 mg), money up to 4.
 * ------------------------------------------------------------------------------------------- */
const decimal = (re: RegExp, msg: string) =>
  z.union([z.string(), z.number()]).transform((v) => (typeof v === 'number' ? v.toString() : v.trim())).refine((v) => re.test(v), msg);

export const Qty = decimal(/^\d{1,14}(\.\d{1,6})?$/, 'Quantity must be a positive number with up to 6 decimals').refine((v) => Number(v) > 0, 'Quantity must be more than zero');
/** Zero allowed (a count that found nothing). */
export const QtyOrZero = decimal(/^\d{1,14}(\.\d{1,6})?$/, 'Quantity must be zero or a positive number with up to 6 decimals');
export const Money = decimal(/^\d{1,15}(\.\d{1,4})?$/, 'Amount must be a positive number with up to 4 decimals');
/** How many of one unit make another: up to 10 decimals, more than zero. */
export const Factor = decimal(/^\d{1,12}(\.\d{1,10})?$/, 'Use a positive number').refine((v) => Number(v) > 0, 'Must be more than zero');
export const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
export const Code = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,29}$/, 'Letters, digits, dot, dash or underscore (max 30)');
const optText = (max: number) => z.string().trim().max(max).nullish().transform((v) => (v ? v : null));

/* ----------------------------------------- units ----------------------------------------- */

/**
 * Units in the same family convert by their ratio to the family's reference unit (kg, l, pcs, m),
 * e.g. 1 g = 0.001 kg. "pack" units (bottle, box, bag) have no ratio: each item says what one holds.
 */
export const UNIT_CATEGORIES = ['mass', 'volume', 'count', 'length', 'pack'] as const;
export type UnitCategory = (typeof UNIT_CATEGORIES)[number];
export const UNIT_CATEGORY_LABELS: Record<UnitCategory, string> = {
  mass: 'Weight', volume: 'Volume', count: 'Count', length: 'Length', pack: 'Pack (bottle, box, bag…)',
};

export const STANDARD_UNITS: { code: string; name: string; category: UnitCategory; ratio: string | null; decimals: number }[] = [
  { code: 'kg', name: 'Kilogram', category: 'mass', ratio: '1', decimals: 3 },
  { code: 'g', name: 'Gram', category: 'mass', ratio: '0.001', decimals: 2 },
  { code: 'mg', name: 'Milligram', category: 'mass', ratio: '0.000001', decimals: 0 },
  { code: 'ton', name: 'Tonne', category: 'mass', ratio: '1000', decimals: 3 },
  { code: 'l', name: 'Litre', category: 'volume', ratio: '1', decimals: 3 },
  { code: 'ml', name: 'Millilitre', category: 'volume', ratio: '0.001', decimals: 0 },
  { code: 'pcs', name: 'Pieces', category: 'count', ratio: '1', decimals: 0 },
  { code: 'dozen', name: 'Dozen', category: 'count', ratio: '12', decimals: 2 },
  { code: 'm', name: 'Metre', category: 'length', ratio: '1', decimals: 2 },
  { code: 'cm', name: 'Centimetre', category: 'length', ratio: '0.01', decimals: 1 },
  { code: 'ft', name: 'Foot', category: 'length', ratio: '0.3048', decimals: 2 },
  { code: 'bottle', name: 'Bottle', category: 'pack', ratio: null, decimals: 0 },
  { code: 'box', name: 'Box', category: 'pack', ratio: null, decimals: 0 },
  { code: 'bag', name: 'Bag', category: 'pack', ratio: null, decimals: 0 },
  { code: 'carton', name: 'Carton', category: 'pack', ratio: null, decimals: 0 },
  { code: 'packet', name: 'Packet', category: 'pack', ratio: null, decimals: 0 },
  { code: 'can', name: 'Can', category: 'pack', ratio: null, decimals: 0 },
];

export const CreateUnitInput = z
  .object({
    code: Code,
    name: z.string().trim().min(1).max(60),
    category: z.enum(UNIT_CATEGORIES),
    ratio: Factor.nullish(),
    decimals: z.number().int().min(0).max(6).default(2),
  })
  .refine((u) => u.category === 'pack' || !!u.ratio, { path: ['ratio'], message: 'Say how many of the reference unit (kg, l, pcs, m) one of these is' });
export type CreateUnitInput = z.infer<typeof CreateUnitInput>;
export const UpdateUnitInput = z.object({ name: z.string().trim().min(1).max(60).optional(), decimals: z.number().int().min(0).max(6).optional(), isActive: z.boolean().optional() });
export type UpdateUnitInput = z.infer<typeof UpdateUnitInput>;

/* ----------------------------------------- stores ----------------------------------------- */

export const CreateWarehouseInput = z.object({ code: Code, name: z.string().trim().min(1).max(120), address: optText(300) });
export type CreateWarehouseInput = z.infer<typeof CreateWarehouseInput>;
export const UpdateWarehouseInput = z.object({ name: z.string().trim().min(1).max(120).optional(), address: optText(300).optional(), isActive: z.boolean().optional() });
export type UpdateWarehouseInput = z.infer<typeof UpdateWarehouseInput>;

/* ----------------------------------------- items ----------------------------------------- */

/** none: plain quantity. batch: every receipt has a batch (lot) number. serial: every piece has its own number. */
export const TRACKING = ['none', 'batch', 'serial'] as const;
export type Tracking = (typeof TRACKING)[number];
export const TRACKING_LABELS: Record<Tracking, string> = { none: 'Quantity only', batch: 'Batch / lot number', serial: 'Serial number' };

/** "1 {unit} = {qty} {perUnit}", e.g. 1 bottle = 750 ml, or 1 l = 0.92 kg. perUnit must already convert to the base unit. */
/**
 * stocked: kept in stock (raw material, trading goods, medicine, finished goods).
 * made_on_sale: has no stock of its own; when it goes out its recipe's components go out
 *   (a restaurant dish, a peg of whisky, a cocktail, a gift hamper).
 * service: never in stock (delivery, service charge); not used on stock documents.
 */
export const STOCK_MODES = ['stocked', 'made_on_sale', 'service'] as const;
export type StockMode = (typeof STOCK_MODES)[number];
export const STOCK_MODE_LABELS: Record<StockMode, string> = { stocked: 'Kept in stock', made_on_sale: 'Made when sold (uses its recipe)', service: 'Service (no stock)' };

/**
 * How a sale takes stock, per item or per store:
 * stock: from finished stock. recipe: the recipe's components go out (made as sold).
 * stock_then_recipe: finished stock first; what is short is made from the recipe.
 */
export const SALE_MODES = ['stock', 'recipe', 'stock_then_recipe'] as const;
export type SaleMode = (typeof SALE_MODES)[number];
export const SALE_MODE_LABELS: Record<SaleMode, string> = { stock: 'Sell from stock (made beforehand)', recipe: 'Make when sold (recipe)', stock_then_recipe: 'From stock, make the rest when short' };

/** A product's option, e.g. Size with S, M, L. */
export const VariantOption = z.object({
  name: z.string().trim().min(1).max(30),
  values: z.array(z.string().trim().min(1).max(30)).min(1).max(50)
    .refine((v) => new Set(v.map((x) => x.toLowerCase())).size === v.length, 'Each value once'),
});
export type VariantOption = z.infer<typeof VariantOption>;
const VariantOptions = z.array(VariantOption).min(1).max(3)
  .refine((o) => new Set(o.map((x) => x.name.toLowerCase())).size === o.length, 'Each option once');

/** A barcode besides the item's own: the maker's code, or a carton code that means 12 pieces. */
export const ExtraBarcode = z.object({
  barcode: z.string().trim().regex(/^\S{1,60}$/, 'A barcode has no spaces (max 60)'),
  unitId: z.string().uuid().nullish(),
  qty: Qty.nullish(),
});
export type ExtraBarcode = z.infer<typeof ExtraBarcode>;
const ExtraBarcodes = z.array(ExtraBarcode).max(30)
  .refine((b) => new Set(b.map((x) => x.barcode)).size === b.length, 'Each barcode once');

export const ConversionInput = z.object({ unitId: z.string().uuid(), qty: Factor, perUnitId: z.string().uuid() });
export type ConversionInput = z.infer<typeof ConversionInput>;

export const ItemInput = z
  .object({
    code: Code,
    name: z.string().trim().min(1).max(150),
    categoryId: z.string().uuid().nullish(),
    /** Where its money goes in the books; blank takes the category's, then the book's default accounts. */
    accountGroupId: z.string().uuid().nullish(),
    description: optText(500),
    barcode: optText(60),
    /** Stock is kept and valued in this unit. */
    baseUnitId: z.string().uuid(),
    tracking: z.enum(TRACKING).default('none'),
    hasExpiry: z.boolean().default(false),
    /** Fills the expiry of produced or received stock from its manufacturing date. */
    shelfLifeDays: z.number().int().min(1).max(36500).nullish(),
    reorderLevel: Qty.nullish(),
    purchaseUnitId: z.string().uuid().nullish(),
    salesUnitId: z.string().uuid().nullish(),
    conversions: z.array(ConversionInput).max(30).default([]),
    stockMode: z.enum(STOCK_MODES).default('stocked'),
    /** Pharmacy: the generic (molecule) name, searchable. */
    genericName: optText(150),
    /** Selling price for one sales unit (the register says whether prices include VAT). */
    salePrice: Money.nullish(),
    /** Blank: the category's. */
    vatCode: optText(20),
    makeIfShort: z.boolean().default(false),
    /** kg per base unit: freight and duty can be spread by weight. */
    weight: Qty.nullish(),
    extraBarcodes: ExtraBarcodes.default([]),
    /** Makes this a product with variants: it holds no stock, its sizes/colours do. */
    variantOptions: VariantOptions.nullish(),
  })
  .refine((i) => !i.makeIfShort || i.stockMode === 'stocked', { path: ['makeIfShort'], message: 'Only items kept in stock can be made when short' })
  .refine((i) => i.hasExpiry || !i.shelfLifeDays, { path: ['shelfLifeDays'], message: 'Shelf life only applies to items with an expiry date' });
export type ItemInput = z.infer<typeof ItemInput>;
export const UpdateItemInput = z.object({
  name: z.string().trim().min(1).max(150).optional(),
  categoryId: z.string().uuid().nullish(),
  accountGroupId: z.string().uuid().nullish(),
  description: optText(500).optional(),
  barcode: optText(60).optional(),
  hasExpiry: z.boolean().optional(),
  shelfLifeDays: z.number().int().min(1).max(36500).nullish(),
  reorderLevel: Qty.nullish(),
  purchaseUnitId: z.string().uuid().nullish(),
  salesUnitId: z.string().uuid().nullish(),
  conversions: z.array(ConversionInput).max(30).optional(),
  stockMode: z.enum(STOCK_MODES).optional(),
  genericName: optText(150).optional(),
  salePrice: Money.nullish(),
  vatCode: optText(20).optional(),
  makeIfShort: z.boolean().optional(),
  weight: Qty.nullish(),
  extraBarcodes: ExtraBarcodes.optional(),
  /** On a product: options may gain values (and new variants be added); values in use can't be removed. */
  variantOptions: VariantOptions.optional(),
  isActive: z.boolean().optional(),
});
export type UpdateItemInput = z.infer<typeof UpdateItemInput>;

/** Add a product's sizes/colours: one row per combination (values for every option). */
export const VariantsInput = z.object({
  variants: z.array(z.object({
    values: z.record(z.string(), z.string().trim().min(1).max(30)),
    /** Blank: product code + values, e.g. POLO-RED-M. */
    code: Code.nullish(),
    barcode: z.string().trim().regex(/^\S{1,60}$/, 'A barcode has no spaces (max 60)').nullish(),
    /** Blank: the product's price. */
    salePrice: Money.nullish(),
  })).min(1).max(500),
});
export type VariantsInput = z.infer<typeof VariantsInput>;

/** Stock checker: scan or type a barcode / code, or give the item id. */
export const StockCheckQuery = z.object({
  code: z.string().trim().min(1).max(60).optional(),
  itemId: z.string().uuid().optional(),
  /** The store the user stands in: listed first, with "here" totals. */
  warehouseId: z.string().uuid().optional(),
}).refine((q) => q.code || q.itemId, 'Give a barcode, code or item');
export type StockCheckQuery = z.infer<typeof StockCheckQuery>;

/* ----------------------------------------- categories and account groups ----------------------------------------- */

/**
 * Account group: where an item's money goes in the books. Accounting maps each group to accounts
 * (stock, cost of sales, sales, consumption, write-off...) per company book.
 * goods: kept in stock or made when sold. service: sales and expense only.
 */
export const ACCOUNT_GROUP_NATURES = ['goods', 'service'] as const;
export type AccountGroupNature = (typeof ACCOUNT_GROUP_NATURES)[number];
export const ACCOUNT_GROUP_NATURE_LABELS: Record<AccountGroupNature, string> = { goods: 'Goods (stock)', service: 'Services' };
export const AccountGroupInput = z.object({
  code: Code,
  name: z.string().trim().min(1).max(100),
  nature: z.enum(ACCOUNT_GROUP_NATURES).default('goods'),
  description: optText(300),
  sort: z.number().int().min(0).max(9999).default(0),
});
export type AccountGroupInput = z.infer<typeof AccountGroupInput>;
export const UpdateAccountGroupInput = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  nature: z.enum(ACCOUNT_GROUP_NATURES).optional(),
  description: optText(300).optional(),
  sort: z.number().int().min(0).max(9999).optional(),
  isActive: z.boolean().optional(),
});
export type UpdateAccountGroupInput = z.infer<typeof UpdateAccountGroupInput>;

/** Colours offered for categories on the sales screen. */
export const CATEGORY_COLORS = ['#2563eb', '#0891b2', '#059669', '#65a30d', '#ca8a04', '#ea580c', '#dc2626', '#db2777', '#9333ea', '#4f46e5', '#475569', '#78716c'] as const;
/** Category: a tree for finding and selling items. Blank defaults are taken from the parent. */
export const CategoryInput = z.object({
  name: z.string().trim().min(1).max(80),
  parentId: z.string().uuid().nullish(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #2563eb').nullish(),
  icon: optText(40),
  sort: z.number().int().min(0).max(9999).default(0),
  /** Defaults for new items in this category. */
  accountGroupId: z.string().uuid().nullish(),
  baseUnitId: z.string().uuid().nullish(),
  stockMode: z.enum(STOCK_MODES).nullish(),
  tracking: z.enum(TRACKING).nullish(),
  hasExpiry: z.boolean().nullish(),
  vatCode: optText(20),
  makeIfShort: z.boolean().nullish(),
});
export type CategoryInput = z.infer<typeof CategoryInput>;
export const UpdateCategoryInput = patchOf(CategoryInput).extend({ isActive: z.boolean().optional() });
export type UpdateCategoryInput = z.infer<typeof UpdateCategoryInput>;

/* ----------------------------------------- recipes ----------------------------------------- */

export const RecipeInput = z.object({
  code: Code,
  name: z.string().trim().min(1).max(150),
  outputItemId: z.string().uuid(),
  /** The recipe makes this much of the output item. */
  outputQty: Qty,
  outputUnitId: z.string().uuid(),
  notes: optText(500),
  components: z.array(z.object({ itemId: z.string().uuid(), qty: Qty, unitId: z.string().uuid(), notes: optText(200) })).min(1).max(200),
});
export type RecipeInput = z.infer<typeof RecipeInput>;
export const UpdateRecipeInput = RecipeInput.omit({ code: true }).extend({ isActive: z.boolean().optional() });
export type UpdateRecipeInput = z.infer<typeof UpdateRecipeInput>;

/* ----------------------------------------- documents ----------------------------------------- */

/** cost: a cost adjustment made by a supplier bill (price difference, freight, duty); never entered by hand. */
export const DOC_TYPES = ['opening', 'receipt', 'issue', 'transfer', 'adjustment', 'production', 'cost'] as const;
/** What can be entered as a stock document. */
export const ENTERED_DOC_TYPES = ['opening', 'receipt', 'issue', 'transfer', 'adjustment', 'production'] as const;
export type EnteredDocType = (typeof ENTERED_DOC_TYPES)[number];
export type DocType = (typeof DOC_TYPES)[number];
export const DOC_TYPE_LABELS: Record<DocType, string> = {
  opening: 'Opening stock', receipt: 'Stock in', issue: 'Stock out', transfer: 'Transfer', adjustment: 'Adjustment', production: 'Production', cost: 'Cost adjustment',
};
export const DOC_PREFIX: Record<DocType, string> = { opening: 'OB', receipt: 'GRN', issue: 'GIN', transfer: 'TRF', adjustment: 'ADJ', production: 'PRD', cost: 'CA' };

/**
 * Why stock moved. Issues: sale, consumption, damage, return (to the supplier), other; only damage
 * (and adjustments) may take expired stock. Receipts: customer_return (goods back from a sale, at
 * their cost of sale); a receipt without a purpose is a purchase.
 */
export const ISSUE_PURPOSES = ['sale', 'consumption', 'damage', 'return', 'other', 'customer_return'] as const;
export type IssuePurpose = (typeof ISSUE_PURPOSES)[number];
export const ISSUE_PURPOSE_LABELS: Record<IssuePurpose, string> = {
  sale: 'Sale', consumption: 'Consumption / use', damage: 'Damage / expired', return: 'Return to supplier', other: 'Other', customer_return: 'Customer return',
};
/** What a stock-out can be for (customer_return belongs to receipts). */
export const STOCK_OUT_PURPOSES = ISSUE_PURPOSES.filter((p) => p !== 'customer_return');

/** in_transit: a transfer that left its store and waits to be received at the other one. */
export const DOC_STATUSES = ['draft', 'in_transit', 'posted', 'cancelled'] as const;
export type DocStatus = (typeof DOC_STATUSES)[number];

export const DocLineInput = z.object({
  /** Needed for adjustments and production; other types have one direction. */
  direction: z.enum(['in', 'out']).optional(),
  itemId: z.string().uuid(),
  unitId: z.string().uuid(),
  qty: Qty,
  /** Cost per entered unit, for stock coming in. Stock going out is costed from the lots it uses. */
  rate: Money.nullish(),
  /** Selling price per entered unit (stock out, for reference). */
  price: Money.nullish(),
  batchNo: optText(60),
  expiryDate: IsoDate.nullish(),
  mfgDate: IsoDate.nullish(),
  /** In: the new serial numbers. Out: the serial numbers leaving. */
  serials: z.array(z.string().trim().min(1).max(80)).max(10000).default([]),
  /** Out: take from this lot only. */
  lotId: z.string().uuid().nullish(),
  notes: optText(300),
});
export type DocLineInput = z.infer<typeof DocLineInput>;

export const DocumentInput = z.object({
  docType: z.enum(ENTERED_DOC_TYPES),
  date: IsoDate,
  warehouseId: z.string().uuid(),
  toWarehouseId: z.string().uuid().nullish(),
  purpose: z.enum(ISSUE_PURPOSES).nullish(),
  /** The customer (sale) or supplier (receipt, return) from Customers & suppliers; its name is used unless partyName is given. */
  partyId: z.string().uuid().nullish(),
  partyName: optText(150),
  reference: optText(100),
  notes: optText(500),
  recipeId: z.string().uuid().nullish(),
  /** Production: labour, power and other cost added to the finished goods. */
  extraCost: Money.nullish(),
  /** Transfer: the stock request it fills. */
  requestId: z.string().uuid().nullish(),
  lines: z.array(DocLineInput).min(1).max(500),
  post: z.boolean().default(true),
});
export type DocumentInput = z.infer<typeof DocumentInput>;
export const UpdateDocumentInput = DocumentInput.omit({ docType: true });
export type UpdateDocumentInput = z.infer<typeof UpdateDocumentInput>;
export const CancelDocumentInput = z.object({ reason: z.string().trim().min(1).max(300) });
export type CancelDocumentInput = z.infer<typeof CancelDocumentInput>;

/** Receiving a transfer in transit: how much of each line arrived (in the line's unit). Missing lines arrived in full. */
export const ReceiveTransferInput = z.object({
  lines: z.array(z.object({
    lineId: z.string().uuid(),
    qty: QtyOrZero,
    /** Serial-numbered items: the serial numbers that did not arrive. */
    missingSerials: z.array(z.string().trim().min(1).max(80)).max(10000).default([]),
  })).max(500).default([]),
  /** When it arrived (default today; not before the transfer date). */
  date: IsoDate.nullish(),
  note: optText(300),
});
export type ReceiveTransferInput = z.infer<typeof ReceiveTransferInput>;

/** The direction of a line: fixed by the document type, or chosen per line. */
export function lineDirection(docType: DocType, line: { direction?: 'in' | 'out' | undefined }): 'in' | 'out' {
  if (docType === 'opening' || docType === 'receipt') return 'in';
  if (docType === 'issue' || docType === 'transfer') return 'out';
  return line.direction ?? 'out';
}

/* ----------------------------------------- settings ----------------------------------------- */

export const BUSINESS_TYPES = ['trading', 'pharmacy', 'restaurant', 'bar', 'manufacturing'] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];
export const BUSINESS_TYPE_LABELS: Record<BusinessType, string> = {
  trading: 'Shop / trading / distribution', pharmacy: 'Pharmacy / medical', restaurant: 'Restaurant / café / bakery', bar: 'Bar / liquor', manufacturing: 'Factory / manufacturing',
};
/** What each business type adds on setup: extra units and sensible defaults for new items. */
export const BUSINESS_PROFILES: Record<BusinessType, { units: typeof STANDARD_UNITS; itemDefaults: { tracking: Tracking; hasExpiry: boolean }; hint: string }> = {
  trading: { units: [], itemDefaults: { tracking: 'none', hasExpiry: false }, hint: 'Buy and sell goods; serial numbers for electronics, batches where needed.' },
  pharmacy: {
    units: [
      { code: 'strip', name: 'Strip', category: 'pack', ratio: null, decimals: 0 },
      { code: 'vial', name: 'Vial', category: 'pack', ratio: null, decimals: 0 },
      { code: 'amp', name: 'Ampoule', category: 'pack', ratio: null, decimals: 0 },
      { code: 'tube', name: 'Tube', category: 'pack', ratio: null, decimals: 0 },
      { code: 'sachet', name: 'Sachet', category: 'pack', ratio: null, decimals: 0 },
    ],
    itemDefaults: { tracking: 'batch', hasExpiry: true },
    hint: 'Every medicine with batch and expiry; first-expiry-first-out; expired stock only goes out as damage or return.',
  },
  restaurant: {
    units: [
      { code: 'plate', name: 'Plate', category: 'pack', ratio: null, decimals: 0 },
      { code: 'portion', name: 'Portion', category: 'pack', ratio: null, decimals: 0 },
      { code: 'cup', name: 'Cup', category: 'pack', ratio: null, decimals: 0 },
      { code: 'tbsp', name: 'Tablespoon', category: 'volume', ratio: '0.015', decimals: 0 },
      { code: 'tsp', name: 'Teaspoon', category: 'volume', ratio: '0.005', decimals: 0 },
    ],
    itemDefaults: { tracking: 'none', hasExpiry: false },
    hint: 'Ingredients in the store and kitchen; dishes are made when sold from their recipe; daily kitchen count.',
  },
  bar: {
    units: [
      { code: 'peg', name: 'Peg (30 ml)', category: 'volume', ratio: '0.03', decimals: 0 },
      { code: 'lpeg', name: 'Large peg (60 ml)', category: 'volume', ratio: '0.06', decimals: 0 },
      { code: 'case', name: 'Case', category: 'pack', ratio: null, decimals: 0 },
      { code: 'pint', name: 'Pint (473 ml)', category: 'volume', ratio: '0.473', decimals: 0 },
    ],
    itemDefaults: { tracking: 'none', hasExpiry: false },
    hint: 'Stock in cases and bottles, sold by bottle or peg; daily stock register (count) turns into sales.',
  },
  manufacturing: {
    units: [
      { code: 'roll', name: 'Roll', category: 'pack', ratio: null, decimals: 0 },
      { code: 'sheet', name: 'Sheet', category: 'pack', ratio: null, decimals: 0 },
      { code: 'drum', name: 'Drum', category: 'pack', ratio: null, decimals: 0 },
    ],
    itemDefaults: { tracking: 'batch', hasExpiry: false },
    hint: 'Raw material store issues to the factory; production from recipes; finished goods store sends to depots.',
  },
};

export const TRANSFER_RECEIPT = ['never', 'between_branches', 'always'] as const;
export type TransferReceipt = (typeof TRANSFER_RECEIPT)[number];
export const TRANSFER_RECEIPT_LABELS: Record<TransferReceipt, string> = {
  never: 'Stock arrives at once', between_branches: 'Transfers to another branch must be received', always: 'Every transfer must be received',
};
export const SettingsInput = z.object({ businessType: z.enum(BUSINESS_TYPES).optional(), transferReceipt: z.enum(TRANSFER_RECEIPT).optional() });
export type SettingsInput = z.infer<typeof SettingsInput>;

/* ----------------------------------------- per-store settings ----------------------------------------- */

/** Reorder level / quantity in the item's stock unit; shelf or rack where it is kept. */
export const StoreItemInput = z.object({
  itemId: z.string().uuid(),
  reorderLevel: QtyOrZero.nullish(),
  reorderQty: Qty.nullish(),
  maxQty: Qty.nullish(),
  binLocation: optText(40),
  /** How this store sells the item; blank: as the item says. */
  saleMode: z.enum(SALE_MODES).nullish(),
});
export const StoreItemsInput = z.object({ items: z.array(StoreItemInput).min(1).max(2000) });
export type StoreItemsInput = z.infer<typeof StoreItemsInput>;

/* ----------------------------------------- stock requests ----------------------------------------- */

export const REQUEST_STATUSES = ['draft', 'open', 'closed', 'rejected', 'cancelled'] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];
export const RequestInput = z.object({
  date: IsoDate,
  neededBy: IsoDate.nullish(),
  /** The store asking for stock. */
  warehouseId: z.string().uuid(),
  /** The store asked to send it. */
  fromWarehouseId: z.string().uuid(),
  notes: optText(500),
  lines: z.array(z.object({ itemId: z.string().uuid(), unitId: z.string().uuid(), qty: Qty, notes: optText(200) })).min(1).max(500),
  /** Send it now (open) rather than keep a draft. */
  submit: z.boolean().default(true),
});
export type RequestInput = z.infer<typeof RequestInput>;
export const RequestDecisionInput = z.object({ note: optText(300) });
export type RequestDecisionInput = z.infer<typeof RequestDecisionInput>;

/* ----------------------------------------- stock counts ----------------------------------------- */

export const SHORTAGE_AS = ['loss', 'consumption', 'sale'] as const;
export type ShortageAs = (typeof SHORTAGE_AS)[number];
export const SHORTAGE_AS_LABELS: Record<ShortageAs, string> = {
  loss: 'Loss / shrinkage (adjustment)', consumption: 'Used (kitchen, workshop)', sale: 'Sold (daily register)',
};
export const CountInput = z.object({
  date: IsoDate,
  warehouseId: z.string().uuid(),
  shortageAs: z.enum(SHORTAGE_AS).default('loss'),
  notes: optText(500),
  lines: z
    .array(z.object({
      itemId: z.string().uuid(),
      /** What was counted, in any of the item's units: 3 case + 5 bottle + 200 ml. Empty = counted nothing. */
      entries: z.array(z.object({ unitId: z.string().uuid(), qty: QtyOrZero })).max(6).default([]),
      notes: optText(200),
    }))
    .min(1)
    .max(3000),
  post: z.boolean().default(false),
});
export type CountInput = z.infer<typeof CountInput>;

/* ----------------------------------------- queries ----------------------------------------- */

const bool = z.enum(['true', 'false']).default('false').transform((v) => v === 'true');
const int = (d: number, max: number) => z.coerce.number().int().min(0).max(max).default(d);

export const DocListQuery = z.object({
  docType: z.enum(DOC_TYPES).optional(),
  status: z.enum(DOC_STATUSES).optional(),
  warehouseId: z.string().uuid().optional(),
  companyId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  partyId: z.string().uuid().optional(),
  from: IsoDate.optional(),
  to: IsoDate.optional(),
  search: z.string().trim().max(100).optional(),
  limit: int(50, 200),
  offset: int(0, 1_000_000),
});
export type DocListQuery = z.infer<typeof DocListQuery>;

export const StockQuery = z.object({
  warehouseId: z.string().uuid().optional(),
  companyId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  asOf: IsoDate.optional(),
  search: z.string().trim().max(100).optional(),
  /** This category and the ones under it. */
  categoryId: z.string().uuid().optional(),
  includeZero: bool,
});
export type StockQuery = z.infer<typeof StockQuery>;

export const ItemLedgerQuery = z.object({ itemId: z.string().uuid(), warehouseId: z.string().uuid().optional(), companyId: z.string().uuid().optional(), branchId: z.string().uuid().optional(), from: IsoDate.optional(), to: IsoDate.optional() });
export type ItemLedgerQuery = z.infer<typeof ItemLedgerQuery>;

export const LotsQuery = z.object({
  itemId: z.string().uuid().optional(),
  warehouseId: z.string().uuid().optional(),
  companyId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  /** Only lots with an expiry on or before today + N days (0 = already expired today). */
  expiringWithinDays: z.coerce.number().int().min(0).max(3650).optional(),
  search: z.string().trim().max(100).optional(),
  includeEmpty: bool,
});
export type LotsQuery = z.infer<typeof LotsQuery>;

export const RequestListQuery = z.object({
  status: z.enum(REQUEST_STATUSES).optional(),
  /** asking: requests my stores made; supplying: requests made to my stores. */
  side: z.enum(['asking', 'supplying']).optional(),
  warehouseId: z.string().uuid().optional(),
  companyId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  limit: int(50, 200),
  offset: int(0, 1_000_000),
});
export type RequestListQuery = z.infer<typeof RequestListQuery>;

export const CountListQuery = z.object({
  warehouseId: z.string().uuid().optional(),
  companyId: z.string().uuid().optional(),
  branchId: z.string().uuid().optional(),
  status: z.enum(['draft', 'posted', 'cancelled']).optional(),
  limit: int(50, 200),
  offset: int(0, 1_000_000),
});
export type CountListQuery = z.infer<typeof CountListQuery>;

/** Items at or below their reorder level in one store. */
export const ReorderQuery = z.object({ warehouseId: z.string().uuid(), all: bool });
export type ReorderQuery = z.infer<typeof ReorderQuery>;

export const PlanQuery = z.object({ qty: Qty, unitId: z.string().uuid().optional(), warehouseId: z.string().uuid().optional() });
export type PlanQuery = z.infer<typeof PlanQuery>;

/* ----------------------------------------- events ----------------------------------------- */

export const InventoryTopics = {
  DocumentPosted: 'inventory.document.posted.v1',
  DocumentCancelled: 'inventory.document.cancelled.v1',
  TransferReceived: 'inventory.transfer.received.v1',
} as const;

/**
 * The value that moved, per account group and store: what Accounting needs to book stock.
 * groupId is the group of the item whose stock moved; lineGroupId the group of the item on the
 * document line (differs for an item made when sold: the dish's group decides cost of sales,
 * its ingredients' groups the stock accounts).
 */
export interface StockValueLineV1 {
  groupId: string | null;
  groupName: string | null;
  lineGroupId: string | null;
  lineGroupName: string | null;
  warehouseId: string;
  branchId: string | null;
  companyId: string | null;
  /** Positive: came in; negative: went out. Base currency. */
  value: string;
}

/** Values in base currency; enough for Accounting to book stock and cost of sales. */
export interface DocumentPostedV1 {
  documentId: string;
  number: string;
  docType: DocType;
  purpose: IssuePurpose | null;
  date: string;
  warehouseId: string;
  valueIn: string;
  valueOut: string;
  extraCost: string;
  /** Transfers: where it goes; inTransit means it is not there yet (see TransferReceivedV1). */
  toWarehouseId?: string | null;
  inTransit?: boolean;
  branchId?: string | null;
  companyId?: string | null;
  toBranchId?: string | null;
  toCompanyId?: string | null;
  partyId?: string | null;
  partyName?: string | null;
  reference?: string | null;
  userId?: string;
  lines?: StockValueLineV1[];
  /**
   * Cost adjustments: the part of the change that went to cost of sales (the stock had gone), per group,
   * at the receiving branch. `lines` hold the revaluation of stock still on hand.
   */
  expensed?: StockValueLineV1[];
}

/** A transfer in transit arrived: valueIn reached the store, transitLoss went missing on the way. */
export interface TransferReceivedV1 {
  documentId: string;
  number: string;
  date: string;
  warehouseId: string;
  toWarehouseId: string;
  valueIn: string;
  transitLoss: string;
  userId?: string;
  /** At the receiving store: what arrived (+) and what went missing on the way (-). */
  lines?: StockValueLineV1[];
}

export interface DocumentCancelledV1 {
  documentId: string;
  number: string | null;
  docType: DocType;
  /** The day it was cancelled. */
  date?: string;
  userId?: string;
}

/* ----------------------------------------- what other modules may ask inventory ----------------------------------------- */

/** One sellable item as a till needs it: price, VAT, barcodes, units, variants and stock in its store. */
export interface PosCatalogItem {
  id: string; code: string; name: string; categoryId: string | null; accountGroupId: string | null; stockMode: StockMode; tracking: Tracking; hasExpiry: boolean;
  /** Price for one sales unit (null: asked at the till). */
  salePrice: string | null;
  /** The item's VAT code, else its category's. */
  vatCode: string | null;
  barcode: string | null;
  /** Extra barcodes: unitId/qty say how much one scan is (blank: one sales unit). */
  barcodes: { barcode: string; unitId: string | null; qty: string | null }[];
  baseUnitId: string; baseUnitCode: string; salesUnitId: string | null;
  units: { unitId: string; code: string; factor: string }[];
  /** A product with sizes/colours (not sold itself) and its options. */
  hasVariants: boolean; variantOptions: VariantOption[] | null;
  parentId: string | null; variantValues: Record<string, string> | null; variantLabel: string | null;
  /** Base units usable in the store now (unexpired); null for items that are not kept in stock. */
  onHand: string | null;
  /** How a sale here takes stock. */
  saleMode: SaleMode;
}
export interface PosCatalog {
  warehouseId: string;
  categories: { id: string; parentId: string | null; name: string; color: string | null; icon: string | null; sort: number }[];
  items: PosCatalogItem[];
  /** When the catalog was read (a till keeps it offline). */
  at: string;
}
/** An item as a sale needs it when it is recorded. */
export interface SaleItemInfo {
  id: string; code: string; name: string; accountGroupId: string | null; stockMode: StockMode; vatCode: string | null; baseUnitId: string;
  units: { unitId: string; code: string; factor: string }[]; hasVariants: boolean; isActive: boolean;
  tracking: Tracking; hasExpiry: boolean; purchaseUnitId: string | null; baseUnitCode: string;
  /** kg per base unit, if known. */
  weight: string | null;
}
export interface StoreInfo { id: string; code: string; name: string; kind: string; branchId: string | null; companyId: string | null; isActive: boolean }
/** Stock out for a sale (or back in for a customer return), posted at once. */
export interface PosStockInput {
  warehouseId: string;
  date: string;
  partyId?: string | null;
  partyName?: string | null;
  reference: string;
  notes?: string | null;
  lines: { itemId: string; unitId: string; qty: string; price?: string | null; serials?: string[] }[];
}

/** Goods received from a supplier against a purchase order: stock in, posted at once. */
export interface PurchaseReceiptInput {
  warehouseId: string;
  date: string;
  partyId: string;
  partyName?: string | null;
  reference: string;
  notes?: string | null;
  lines: { itemId: string; unitId: string; qty: string; rate: string; batchNo?: string | null; expiryDate?: string | null; mfgDate?: string | null; serials?: string[] }[];
}
/** A posted stock document and its lines, in the order given. */
export interface PostedStock {
  documentId: string;
  number: string;
  /** Value that moved (in: received; out: at stock cost). */
  value: string;
  lines: { lineId: string; itemId: string; unitId: string; qty: string; baseQty: string; amount: string }[];
}
/** Goods back to the supplier: stock out (purpose return) at what it cost. */
export interface SupplierReturnInput {
  warehouseId: string;
  date: string;
  partyId: string;
  partyName?: string | null;
  reference: string;
  notes?: string | null;
  lines: { itemId: string; unitId: string; qty: string; batchNo?: string | null; serials?: string[] }[];
}
/** Change what receipt lines cost (+ more, - less): a bill at another price, freight, duty. */
export interface CostAdjustmentInput {
  date: string;
  partyId?: string | null;
  partyName?: string | null;
  reference: string;
  notes?: string | null;
  lines: { receiptLineId: string; amount: string }[];
}
export interface CostAdjusted {
  documentId: string;
  number: string;
  /** Revaluation of stock still on hand, and the part booked to cost of sales. */
  onHand: string;
  expensed: string;
  lines: { receiptLineId: string; amount: string; onHand: string; expensed: string }[];
}

export interface InventoryApi {
  /** A store (location holding stock), or null. */
  store(ctx: RequestContext, id: string): Promise<StoreInfo | null>;
  /** Everything a till sells, with stock in the store. */
  catalog(ctx: RequestContext, warehouseId: string): Promise<PosCatalog>;
  /** Items by id (missing ids are left out). */
  items(ctx: RequestContext, ids: string[]): Promise<SaleItemInfo[]>;
  /** Stock out for a sale. Items that are services are left out; null when nothing moves stock. Throws (422) when stock is short. */
  postSale(ctx: RequestContext, input: PosStockInput): Promise<{ documentId: string; number: string } | null>;
  /**
   * Goods back from a customer, at what they cost when sold on `saleDocumentId` (else today's average).
   * Items not kept in stock (dishes, services) are left out; null when nothing goes back.
   */
  postCustomerReturn(ctx: RequestContext, input: PosStockInput & { saleDocumentId?: string | null }): Promise<{ documentId: string; number: string } | null>;
  /** Goods from a supplier, at the given rates (per entered unit, before VAT). Throws (422) on bad batches, serials or expiry. */
  postPurchaseReceipt(ctx: RequestContext, input: PurchaseReceiptInput): Promise<PostedStock>;
  /** Goods back to the supplier. Throws (422) when stock is short. */
  postSupplierReturn(ctx: RequestContext, input: SupplierReturnInput): Promise<PostedStock>;
  /** Revalue what came in on receipt lines; null when every amount is zero. */
  adjustCost(ctx: RequestContext, input: CostAdjustmentInput): Promise<CostAdjusted | null>;
  /** Cancel a stock document this module made (when the rest of its work failed). */
  cancelDocument(ctx: RequestContext, documentId: string, reason: string): Promise<void>;
}
export const INVENTORY_API = Symbol('INVENTORY_API');
