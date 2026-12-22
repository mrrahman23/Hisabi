// The Demo organization (dev only): "Shapla Mart", one clothing and grocery shop in Dhanmondi, small enough
// to learn the system on. The "Demo Owner" and "Demo Clerk" logins on the dev login page open it.
//   Shapla Retail Ltd, Dhanmondi outlet: shop floor and back store
//   clothing in sizes and colours, groceries with barcodes, household goods, a tailoring service priced at the till
//   suppliers and customers, opening stock, purchase orders (one billed, one waiting for its bill, one still to come),
//   two counters: the grocery counter's morning shift closed, the clothing counter open with today's sales
//
//   node --env-file=.env scripts/demo-shop.mjs     (API running; empties the Demo organization first)
//
// The automated checks (scripts/smoke.mjs) run in tenants of their own and never touch this one.
import { SignJWT } from 'jose';
import pg from 'pg';
import { priceSale } from '../packages/sales-contracts/dist/index.js';
import { ensureUsers, wipeTenants } from './lib/dev-tenant.mjs';

if (process.env.NODE_ENV === 'production') throw new Error('Demo data is dev-only');
const BASE = process.env.SMOKE_BASE_URL ?? `http://localhost:${process.env.PORT ?? 3000}`;
// fixed ids keep dev logins and bookmarks stable
const TENANT = '01930000-0000-7000-8000-00000000000a';
const OTHER = '01930000-0000-7000-8000-00000000000b';

const db = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
await db.connect();
await wipeTenants(db, [TENANT, OTHER]);
const users = await ensureUsers(db, [
  { subject: 'dev-owner', tenant: TENANT, email: 'arif.hossain@shaplamart.example', name: 'Arif Hossain', owner: true },
  { subject: 'dev-clerk', tenant: TENANT, email: 'mitu.akter@shaplamart.example', name: 'Mitu Akter' },
  // a second, empty organization: logging in there shows none of Shapla Mart (tenant isolation)
  { subject: 'dev-other-owner', tenant: OTHER, email: 'owner@other.example', name: 'Other Organization Owner', owner: true },
]);
await db.end();

const sign = (sub) => new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject(sub).setIssuer('erp-dev').setAudience('erp-api')
  .setIssuedAt().setExpirationTime('1h').sign(new TextEncoder().encode(process.env.DEV_JWT_SECRET));
const token = await sign('dev-owner');
let calls = 0;
async function call(method, path, body) {
  calls++;
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(BASE + path, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    if (res.status === 429 && attempt < 30) { await new Promise((r) => setTimeout(r, 5000)); continue; }
    const text = await res.text();
    if (res.status >= 300) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 500)}\n${body ? JSON.stringify(body).slice(0, 400) : ''}`);
    return text ? JSON.parse(text) : null;
  }
}
const get = (p) => call('GET', p);
const post = (p, b) => call('POST', p, b);
const step = (t) => console.log(t);
const addDays = (iso, n) => new Date(Date.parse(iso) + n * 86400000).toISOString().slice(0, 10);
/** EAN-13 with its check digit (prefix 894 = Bangladesh). */
const ean = (n) => { const d = `894${String(n).padStart(9, '0')}`; const s = [...d].reduce((t, c, i) => t + Number(c) * (i % 2 ? 3 : 1), 0); return d + ((10 - (s % 10)) % 10); };
let barcodeSeq = 1201000;

/* ------------------------------------------------------------------ organization */
step('Shapla Retail Ltd: Dhanmondi outlet with a shop floor and a back store');
const company = await post('/v1/org/companies', {
  code: 'SRL', name: 'Shapla Retail Ltd', legalName: 'Shapla Retail Limited', taxId: '003318842-0101',
  address: 'House 12, Road 27 (old), Dhanmondi, Dhaka 1209', phone: '+880 2 5815 2210', email: 'accounts@shaplamart.example',
});
const branch = await post('/v1/org/branches', { companyId: company.id, code: 'DHN', name: 'Dhanmondi outlet', address: 'House 12, Road 27 (old), Dhanmondi, Dhaka 1209', phone: '+880 1711 552210' });
const shop = (await post('/v1/org/locations', { branchId: branch.id, code: 'DHN-SF', name: 'Shop floor', kind: 'shop', address: null })).id;
const back = (await post('/v1/org/locations', { branchId: branch.id, code: 'DHN-BS', name: 'Back store', kind: 'warehouse', address: null })).id;

/* ------------------------------------------------------------------ accounting */
step('Books: chart of accounts, VAT codes, stock accounts');
await post('/v1/accounting/setup', { bookName: 'Shapla Retail Ltd', baseCurrency: 'BDT', fiscalYearStartMonth: 7, timeZone: 'Asia/Dhaka', chartTemplate: 'standard' });
const book = (await get('/v1/accounting/books')).find((b) => b.companyId === company.id) ?? (await get('/v1/accounting/books'))[0];
const today = book.today;
const settings = await get(`/v1/accounting/settings?bookId=${book.id}`);
await call('PUT', `/v1/accounting/settings?bookId=${book.id}`, { ...settings, company: { name: 'Shapla Retail Limited', address: 'House 12, Road 27 (old), Dhanmondi, Dhaka 1209', phone: '+880 2 5815 2210', email: 'accounts@shaplamart.example', taxId: '003318842-0101' } });
await get('/v1/accounting/tax-codes');
await post(`/v1/accounting/tax-codes/accounts/fill-defaults?bookId=${book.id}`);
await post(`/v1/accounting/item-accounts/fill-defaults?bookId=${book.id}`);
let acc = Object.fromEntries((await get(`/v1/accounting/accounts?bookId=${book.id}`)).map((a) => [a.code, a]));
await post(`/v1/accounting/accounts?bookId=${book.id}`, { code: '1123', name: 'bKash merchant wallet', type: 'asset', subtype: 'bank', parentId: acc['1121']?.parentId ?? null });
acc = Object.fromEntries((await get(`/v1/accounting/accounts?bookId=${book.id}`)).map((a) => [a.code, a]));

/* ------------------------------------------------------------------ customers & suppliers */
step('Suppliers and customers');
const groups = await get('/v1/parties/groups');   // every tenant starts with CUST and SUPP
const sg = groups.find((g) => g.code === 'SUPP');
const cg = groups.find((g) => g.code === 'CUST');
const P = {};
for (const [key, body] of Object.entries({
  knit: { name: 'Narayanganj Knit Wear Ltd', contactName: 'Shafiqul Islam', phone: '+880 1819 204411', city: 'Narayanganj', address: 'BSCIC, Fatullah, Narayanganj', taxId: '001844120-0301', creditDays: 30, vatCode: 'STD15' },
  apparel: { name: 'Dhaka Apparel Wholesale', contactName: 'Kamal Uddin', phone: '+880 1711 830095', city: 'Dhaka', address: 'Shop 41, Islampur Road, Old Dhaka', creditDays: 30, vatCode: 'STD15' },
  grocery: { name: 'Karwan Bazar Grocery Traders', contactName: 'Abdul Mannan', phone: '+880 1552 318870', city: 'Dhaka', address: '17 Kawran Bazar Kitchen Market, Dhaka', creditDays: 7 },
  household: { name: 'Chawkbazar Household Supplies', contactName: 'Jahangir Alam', phone: '+880 1913 441025', city: 'Dhaka', address: 'Chawkbazar, Old Dhaka', creditDays: 15, vatCode: 'STD15' },
})) P[key] = (await post('/v1/parties', { ...body, isSupplier: true, supplierGroupId: sg.id })).id;
for (const [key, body] of Object.entries({
  tutorial: { name: 'Dhanmondi Tutorial Home', contactName: 'Mr. Rezaul Karim', phone: '+880 1715 667712', city: 'Dhaka', address: 'Road 8/A, Dhanmondi', creditDays: 15, creditLimit: '50000' },
  nasrin: { name: 'Nasrin Sultana', phone: '+880 1819 552014', city: 'Dhaka', creditDays: 30, creditLimit: '15000' },
  rahim: { name: 'Rahim Uddin', phone: '+880 1670 223398', city: 'Dhaka' },
})) P[key] = (await post('/v1/parties', { ...body, isCustomer: true, customerGroupId: cg.id })).id;

/* ------------------------------------------------------------------ catalog */
step('Catalog: categories, clothing in sizes and colours, groceries, household goods');
await post('/v1/inventory/setup', {});
const U = Object.fromEntries((await get('/v1/inventory/units')).map((u) => [u.code, u.id]));
const C = {};
let sort = 0;
async function category(key, name, parent, extra = {}) {
  C[key] = (await post('/v1/inventory/categories', { name, parentId: parent ? C[parent] : null, sort: (sort += 10), ...extra })).id;
}
await category('clothing', 'Clothing', null, { color: '#7c3aed', icon: '👕', vatCode: 'STD15', baseUnitId: U.pcs });
await category('men', 'Men', 'clothing');
await category('women', 'Women', 'clothing', { color: '#db2777' });
await category('kids', 'Kids', 'clothing', { color: '#f59e0b' });
await category('grocery', 'Grocery', null, { color: '#16a34a', icon: '🛒', baseUnitId: U.pcs });
await category('staples', 'Rice, flour & lentils', 'grocery', { vatCode: 'EXEMPT' });
await category('oil', 'Oil & ghee', 'grocery', { vatCode: 'EXEMPT' });
await category('spices', 'Spices', 'grocery', { vatCode: 'STD15' });
await category('tea', 'Tea & coffee', 'grocery', { vatCode: 'STD15' });
await category('snacks', 'Snacks & biscuits', 'grocery', { vatCode: 'STD15' });
await category('drinks', 'Drinks', 'grocery', { vatCode: 'STD15', color: '#0891b2' });
await category('household', 'Household', null, { color: '#0d9488', icon: '🧴', vatCode: 'STD15', baseUnitId: U.pcs });
await category('cleaning', 'Cleaning', 'household');
await category('toiletries', 'Toiletries', 'household');
await category('services', 'Services', null, { color: '#475569', icon: '🧵', stockMode: 'service', baseUnitId: U.pcs, vatCode: 'STD15' });

const VAT = { men: 'STD15', women: 'STD15', kids: 'STD15', staples: 'EXEMPT', oil: 'EXEMPT', spices: 'STD15', tea: 'STD15', snacks: 'STD15', drinks: 'STD15', cleaning: 'STD15', toiletries: 'STD15', services: 'STD15' };
const I = {};   // code -> item (or, for a product, its sizes by label)
const COST = {};
async function item(code, cat, name, price, cost, extra = {}) {
  const r = await post('/v1/inventory/items', { code, name, categoryId: C[cat], baseUnitId: U.pcs, salePrice: price, vatCode: VAT[cat], ...extra });
  I[code] = r.id;
  COST[r.id] = cost;
  return r;
}
/** A product sold in sizes (and colours): one stock line per combination, each with its own barcode. */
async function product(code, cat, name, price, cost, options, priceOf = () => null) {
  const p = await post('/v1/inventory/items', { code, name, categoryId: C[cat], baseUnitId: U.pcs, salePrice: price, vatCode: VAT[cat], variantOptions: options });
  const combos = options.reduce((all, o) => all.flatMap((c) => o.values.map((v) => ({ ...c, [o.name]: v }))), [{}]);
  const made = await post(`/v1/inventory/items/${p.id}/variants`, { variants: combos.map((values) => ({ values, barcode: ean(barcodeSeq++), salePrice: priceOf(values) })) });
  I[code] = Object.fromEntries(made.map((v) => [v.variantLabel, v.id]));
  for (const v of made) COST[v.id] = cost;
  return made;
}
// clothing
await product('POLO', 'men', 'Pique polo shirt', 890, 520, [{ name: 'Size', values: ['S', 'M', 'L', 'XL'] }, { name: 'Colour', values: ['Navy', 'White', 'Maroon'] }], (v) => (v.Size === 'XL' ? 940 : null));
await product('TEE', 'men', 'Cotton crew-neck T-shirt', 450, 240, [{ name: 'Size', values: ['M', 'L', 'XL'] }, { name: 'Colour', values: ['Black', 'Grey'] }]);
await product('OXFORD', 'men', 'Oxford formal shirt', 1450, 860, [{ name: 'Collar', values: ['15', '15.5', '16', '16.5'] }, { name: 'Colour', values: ['Sky blue', 'White'] }]);
await product('JEANS', 'men', 'Slim-fit denim jeans', 1890, 1150, [{ name: 'Waist', values: ['30', '32', '34', '36'] }]);
await product('KURTI', 'women', 'Printed cotton kurti', 1250, 690, [{ name: 'Size', values: ['S', 'M', 'L'] }, { name: 'Colour', values: ['Teal', 'Mustard'] }]);
await item('SAREE-TNG', 'women', 'Tangail cotton saree', 2450, 1600, { barcode: ean(barcodeSeq++) });
await item('ORNA-GEO', 'women', 'Georgette orna (scarf)', 550, 300, { barcode: ean(barcodeSeq++) });
await product('PJ-KIDS', 'kids', "Kids' cotton pyjama set", 650, 380, [{ name: 'Age', values: ['2-3', '4-5', '6-7'] }]);
// groceries: packed goods with barcodes
const G = [
  ['RICE-MIN5', 'staples', 'Miniket rice, 5 kg bag', 420, 378, 40], ['RICE-CHI1', 'staples', 'Chinigura aromatic rice, 1 kg', 160, 138, 50],
  ['ATTA-2', 'staples', 'Whole wheat atta, 2 kg', 135, 116, 40], ['DAL-MAS1', 'staples', 'Red lentils (masoor dal), 1 kg', 120, 104, 50],
  ['SUGAR-1', 'staples', 'White sugar, 1 kg', 130, 118, 60],
  ['OIL-SOY1', 'oil', 'Fortified soybean oil, 1 L bottle', 175, 162, 60], ['OIL-SOY5', 'oil', 'Fortified soybean oil, 5 L can', 850, 795, 20],
  ['OIL-MUS', 'oil', 'Mustard oil, 500 ml', 160, 140, 30], ['GHEE-400', 'oil', 'Cow ghee, 400 g jar', 680, 610, 15],
  ['TURMERIC', 'spices', 'Turmeric powder, 200 g', 95, 78, 40], ['CHILLI', 'spices', 'Chilli powder, 200 g', 110, 90, 40], ['CUMIN', 'spices', 'Cumin powder, 100 g', 120, 98, 30],
  ['TEA-400', 'tea', 'Black tea, 400 g', 260, 228, 30], ['COFFEE-100', 'tea', 'Instant coffee, 100 g jar', 450, 395, 12],
  ['COOKIE-300', 'snacks', 'Butter cookies, 300 g', 220, 182, 24], ['CHANACHUR', 'snacks', 'Spicy chanachur, 350 g', 95, 78, 36], ['CHIPS-50', 'snacks', 'Potato chips, 50 g', 30, 24, 60],
  ['WATER-500', 'drinks', 'Drinking water, 500 ml', 20, 14, 96], ['COLA-250', 'drinks', 'Cola, 250 ml can', 50, 40, 72], ['JUICE-1L', 'drinks', 'Mango juice, 1 L', 140, 116, 24],
];
const H = [
  ['DISHWASH', 'cleaning', 'Dishwashing liquid, 500 ml', 120, 98, 30], ['DETERGENT', 'cleaning', 'Washing powder, 1 kg', 210, 178, 30], ['FLOOR-1L', 'cleaning', 'Floor cleaner, 1 L', 230, 192, 18],
  ['SOAP-100', 'toiletries', 'Bath soap, 100 g', 60, 47, 72], ['SHAMPOO', 'toiletries', 'Shampoo, 340 ml', 420, 352, 18], ['TOOTHPASTE', 'toiletries', 'Toothpaste, 200 g', 145, 120, 36],
];
for (const [code, cat, name, price, cost] of [...G, ...H]) await item(code, cat, name, price, cost, { barcode: ean(barcodeSeq++) });
// priced at the counter: a tailoring job depends on the work
await item('ALTERATION', 'services', 'Alteration / tailoring', null, 0, { stockMode: 'service' });

/* ------------------------------------------------------------------ stock */
step('Stock: opening count, and purchase orders (one billed, one waiting for its bill, one still to come)');
const opening = addDays(today, -20);
const sizesOf = (code) => Object.entries(I[code]);
const lineOf = (itemId, qty) => ({ itemId, unitId: U.pcs, qty: String(qty), rate: String(COST[itemId]) });
// what was on the shelves when the system started
await post('/v1/inventory/documents', {
  docType: 'opening', date: opening, warehouseId: shop, reference: 'Opening count', notes: 'Counted on the shop floor before going live',
  lines: [
    ...sizesOf('OXFORD').map(([, id], i) => lineOf(id, 3 + (i % 3))),
    ...sizesOf('KURTI').map(([, id], i) => lineOf(id, 4 + (i % 2))),
    ...sizesOf('PJ-KIDS').map(([, id]) => lineOf(id, 6)),
    lineOf(I['SAREE-TNG'], 8), lineOf(I['ORNA-GEO'], 15),
    ...[...G, ...H].map(([code, , , , , qty]) => lineOf(I[code], qty)),
  ],
});
await post('/v1/inventory/documents', { docType: 'opening', date: opening, warehouseId: back, reference: 'Opening count', notes: 'Back store reserve',
  lines: [lineOf(I['RICE-MIN5'], 30), lineOf(I['OIL-SOY5'], 12), lineOf(I['SUGAR-1'], 40), lineOf(I['DETERGENT'], 20)] });

// 1. polos and T-shirts from the knitwear factory: received and billed (VAT 15%)
const po1 = await post('/v1/purchase/orders', {
  supplierId: P.knit, date: addDays(today, -12), expectedDate: addDays(today, -8), warehouseId: shop, reference: 'Winter restock',
  terms: 'Payment 30 days from bill. Replace any piece with a stitching fault.',
  lines: [...sizesOf('POLO').map(([, id], i) => ({ itemId: id, unitId: U.pcs, qty: [6, 10, 10, 6][i % 4], rate: 520, vatCode: 'STD15' })),
    ...sizesOf('TEE').map(([, id]) => ({ itemId: id, unitId: U.pcs, qty: 12, rate: 240, vatCode: 'STD15' }))],
});
await post(`/v1/purchase/orders/${po1.id}/submit`);
const o1 = await get(`/v1/purchase/orders/${po1.id}`);
const grn1 = await post(`/v1/purchase/orders/${po1.id}/receive`, { date: addDays(today, -9), warehouseId: shop, reference: 'NKW-DC-2291', lines: o1.lines.map((l) => ({ orderLineId: l.id, qty: l.qty })) });
await post('/v1/purchase/bills', { supplierId: P.knit, date: addDays(today, -8), supplierInvoiceNo: 'NKW/1226/0418', supplierInvoiceDate: addDays(today, -9), post: true,
  lines: grn1.lines.map((l) => ({ kind: 'goods', receiptLineId: l.id, qty: l.qty, rate: l.rate, vatCode: 'STD15' })) });
// 2. a grocery top-up, received; the trader's bill hasn't come yet
const po2 = await post('/v1/purchase/orders', {
  supplierId: P.grocery, date: addDays(today, -4), warehouseId: shop,
  lines: [['RICE-MIN5', 20], ['OIL-SOY1', 48], ['DAL-MAS1', 30], ['TEA-400', 20]].map(([code, qty]) => ({ itemId: I[code], unitId: U.pcs, qty, rate: COST[I[code]] })),
});
await post(`/v1/purchase/orders/${po2.id}/submit`);
const o2 = await get(`/v1/purchase/orders/${po2.id}`);
await post(`/v1/purchase/orders/${po2.id}/receive`, { date: addDays(today, -3), warehouseId: shop, reference: 'KBG-5512', lines: o2.lines.map((l) => ({ orderLineId: l.id, qty: l.qty })) });
// 3. jeans ordered, expected next week
const po3 = await post('/v1/purchase/orders', {
  supplierId: P.apparel, date: addDays(today, -2), expectedDate: addDays(today, 5), warehouseId: shop, reference: 'Eid stock',
  lines: sizesOf('JEANS').map(([, id], i) => ({ itemId: id, unitId: U.pcs, qty: [8, 12, 12, 8][i], rate: 1150, vatCode: 'STD15' })),
});
await post(`/v1/purchase/orders/${po3.id}/submit`);

/* ------------------------------------------------------------------ counters */
step('Counters: clothing (open, with today\'s sales) and grocery (morning shift closed)');
const methods = [{ code: 'cash', label: 'Cash', kind: 'cash' }, { code: 'card', label: 'Card', kind: 'card', accountId: acc['1121'].id },
  { code: 'bkash', label: 'bKash', kind: 'wallet', accountId: acc['1123'].id }, { code: 'acc', label: 'Customer account', kind: 'account' }];
const header = 'Shapla Mart\nHouse 12, Road 27 (old), Dhanmondi, Dhaka\nBIN 003318842-0101 · 01711-552210';
const REG = {
  C1: await post('/v1/sales/registers', { code: 'C1', name: 'Counter 1 - Clothing', warehouseId: shop, pricesIncludeVat: true, roundTo: 1, maxDiscountPct: 10,
    categoryIds: [C.clothing, C.services], paymentMethods: methods, cashReasons: [{ label: 'Tea and snacks', accountId: acc['5250']?.id ?? null }].filter((r) => r.accountId),
    receiptHeader: header, receiptFooter: 'Exchange within 7 days with this receipt and tags on.\nThank you for shopping with us!' }),
  C2: await post('/v1/sales/registers', { code: 'C2', name: 'Counter 2 - Grocery & household', warehouseId: shop, pricesIncludeVat: true, roundTo: 1, maxDiscountPct: 5,
    categoryIds: [C.grocery, C.household], paymentMethods: methods, receiptHeader: header, receiptFooter: 'Thank you for shopping with us!' }),
};
// the clerk sells on both counters
const roles = Object.fromEntries((await get('/v1/iam/roles')).map((r) => [r.code, r.id]));
if (roles.cashier) await post(`/v1/iam/users/${users['dev-clerk']}/assignments`, { roleId: roles.cashier, scopeType: 'location', scopeId: shop });

const now = Date.now();
const ago = (min) => new Date(now - min * 60000).toISOString();
const businessDate = today;
async function tillDay(reg, { openedMin, float, baskets, close }) {
  const boot = await get(`/v1/sales/registers/${reg.id}/bootstrap`);
  const rate = new Map(boot.taxCodes.map((t) => [t.code, t.rate]));
  const byId = new Map(boot.catalog.items.map((i) => [i.id, i]));
  const shiftId = crypto.randomUUID();
  const ops = [{ type: 'open_shift', data: { id: shiftId, registerId: reg.id, openingFloat: String(float), openedAt: ago(openedMin), businessDate } }];
  baskets.forEach(([lines, how, partyId], b) => {
    const ls = lines.map(([id, qty]) => ({ it: byId.get(id), qty }));
    const bill = priceSale(ls.map((l) => ({ qty: String(l.qty), price: l.it.salePrice, vatCode: l.it.vatCode, vatRate: l.it.vatCode ? rate.get(l.it.vatCode) ?? '0' : '0' })),
      { pricesIncludeVat: true, serviceChargePct: '0', roundTo: reg.roundTo, serviceVatRate: '0' });
    const paid = how === 'cash' ? Math.ceil(Number(bill.due) / 100) * 100 : Number(bill.due);
    ops.push({ type: 'sale', data: {
      id: crypto.randomUUID(), registerId: reg.id, shiftId, number: `${reg.code}-${businessDate.slice(2).replaceAll('-', '')}-${String(b + 1).padStart(4, '0')}`,
      soldAt: ago(openedMin - 10 - b * Math.floor((openedMin - 20) / baskets.length)), businessDate, partyId: partyId ?? null,
      lines: ls.map((l) => ({ itemId: l.it.id, unitId: l.it.salesUnitId ?? l.it.baseUnitId, qty: String(l.qty), price: l.it.salePrice })),
      payments: [{ method: how, amount: paid.toFixed(2), reference: how === 'card' ? `****${4100 + b * 37}` : how === 'bkash' ? `8N${b}K2X${b * 7}` : null }],
    } });
  });
  const res = await post('/v1/sales/sync', { deviceId: `${reg.code}-TILL`, ops });
  const bad = res.results.filter((x) => x.status !== 'done');
  if (bad.length) throw new Error(`${reg.code}: ${bad[0].error}`);
  if (close) {
    const x = await get(`/v1/sales/shifts/${shiftId}`);
    await post(`/v1/sales/shifts/${shiftId}/close`, { countedCash: x.report.cash.expected, closedAt: ago(close), businessDate, notes: 'Handed over to the evening shift' });
  }
}
const g = (code) => I[code];
await tillDay(REG.C2, { openedMin: 300, float: 3000, close: 30, baskets: [
  [[[g('RICE-MIN5'), 1], [g('OIL-SOY1'), 2], [g('DAL-MAS1'), 1]], 'cash'],
  [[[g('TEA-400'), 1], [g('SUGAR-1'), 2], [g('COOKIE-300'), 1]], 'bkash'],
  [[[g('WATER-500'), 6], [g('CHIPS-50'), 4]], 'cash'],
  [[[g('DETERGENT'), 1], [g('DISHWASH'), 2], [g('SOAP-100'), 4]], 'card'],
  [[[g('OIL-SOY5'), 1], [g('RICE-CHI1'), 2], [g('TURMERIC'), 1], [g('CHILLI'), 1]], 'cash'],
  [[[g('COLA-250'), 6], [g('CHANACHUR'), 2]], 'cash'],
  [[[g('SHAMPOO'), 1], [g('TOOTHPASTE'), 2]], 'acc', P.nasrin],
] });
await tillDay(REG.C1, { openedMin: 180, float: 5000, close: null, baskets: [
  [[[I.POLO['M / Navy'], 2]], 'cash'],
  [[[I.KURTI['M / Teal'], 1], [I['ORNA-GEO'], 1]], 'card'],
  [[[I.TEE['L / Black'], 3]], 'bkash'],
  [[[I.OXFORD['15.5 / Sky blue'], 1], [I.POLO['L / White'], 1]], 'cash'],
  [[[I['PJ-KIDS']['4-5'], 2]], 'cash'],
  [[[I.POLO['XL / Maroon'], 1]], 'card'],
] });

console.log(`\nShapla Mart is ready (${calls} API calls). On the dev login page, under "Shapla Mart": Arif Hossain (owner) or Mitu Akter (cashier).`);
