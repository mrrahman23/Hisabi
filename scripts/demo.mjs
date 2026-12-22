// Demo data (dev only): a separate tenant, "Kashful Group", with half a year of realistic business
// to show a client. Three companies on one login:
//   Kashful Foods Ltd       bakery factory in Gazipur, depots in Chattogram and Sylhet (manufacturing)
//   Kashful Pharma Ltd      central medicine store and two pharmacies (batches, expiry, serials)
//   Kashful Hospitality Ltd a restaurant, and a lounge with a bar and kitchen (recipes, pegs, daily register)
// July 2026 to today: opening balances, vouchers, sales, purchases, payroll split across branches,
// inter-branch entries, branch-wise numbering, reversals, drafts, approvals, closed months; stock
// receipts, production, transfers in transit and received short, requests, counts, expiry and reorder levels;
// tills at the pharmacies, restaurant, bar and depot with today's sales, a refund and closed shifts.
//
//   node --env-file=.env scripts/demo.mjs            (API running; refuses if the demo already exists)
//   node --env-file=.env scripts/demo.mjs --reset    (wipes the demo tenant first, then builds it again)
//
// Log in on the dev login page as one of the "Kashful Group" people.
import { priceSale } from '../packages/sales-contracts/dist/index.js';
import { SignJWT } from 'jose';
import pg from 'pg';

if (process.env.NODE_ENV === 'production') throw new Error('Demo data is dev-only');
const BASE = process.env.SMOKE_BASE_URL ?? `http://localhost:${process.env.PORT ?? 3000}`;
const TENANT = '01930000-0000-7000-8000-00000000000c';
const reset = process.argv.includes('--reset');

/* ------------------------------------------------------------------ people */
// Fixed ids keep dev logins and bookmarks stable across resets.
const PEOPLE = {
  md: { id: '01930000-0000-7000-8000-0000000c0001', subject: 'dev-kashful-md', email: 'nusrat.jahan@kashful.example', name: 'Nusrat Jahan' },
  cfo: { id: '01930000-0000-7000-8000-0000000c0002', subject: 'dev-kashful-cfo', email: 'tanvir.ahmed@kashful.example', name: 'Tanvir Ahmed' },
  ctg: { id: '01930000-0000-7000-8000-0000000c0003', subject: 'dev-kashful-ctg', email: 'sumaiya.akter@kashful.example', name: 'Sumaiya Akter' },
  store: { id: '01930000-0000-7000-8000-0000000c0004', subject: 'dev-kashful-store', email: 'rakib.hasan@kashful.example', name: 'Rakib Hasan' },
  pharm: { id: '01930000-0000-7000-8000-0000000c0005', subject: 'dev-kashful-pharmacy', email: 'farzana.rahman@kashful.example', name: 'Farzana Rahman' },
  bar: { id: '01930000-0000-7000-8000-0000000c0006', subject: 'dev-kashful-bar', email: 'imran.chowdhury@kashful.example', name: 'Imran Chowdhury' },
  audit: { id: '01930000-0000-7000-8000-0000000c0007', subject: 'dev-kashful-auditor', email: 'mahmud.karim@kashful.example', name: 'Mahmudul Karim' },
};

const db = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
await db.connect();

async function wipe() {
  const { rows } = await db.query(`select table_schema s, table_name t from information_schema.columns
    where column_name = 'tenant_id' and table_schema in ('iam', 'org', 'parties', 'accounting', 'inventory', 'sales', 'purchase')`);
  await db.query('begin');
  // posted journals, stock moves and the audit log are append-only: skip their triggers while wiping
  await db.query(`set local session_replication_role = replica`);
  for (const { s, t } of rows) await db.query(`delete from ${s}.${t} where tenant_id = $1`, [TENANT]);
  await db.query('commit');
}

const existing = await db.query(`select count(*)::int n from org.companies where tenant_id = $1`, [TENANT]);
if (existing.rows[0].n && !reset) {
  console.log('The Kashful Group demo already exists. Run with --reset to build it again.');
  await db.end();
  process.exit(0);
}
if (reset) await wipe();

await db.query(`select iam.sync_system_role(gen_random_uuid(), 'owner', 'Owner', 'Full access to everything', array['*'])`);
for (const p of Object.values(PEOPLE)) {
  await db.query(`insert into iam.users (id, tenant_id, idp_subject, email, display_name) values ($1, $2, $3, $4, $5)`, [p.id, TENANT, p.subject, p.email, p.name]);
}
const { rows: [ownerRole] } = await db.query(`select id from iam.roles where code = 'owner' and is_system`);
await db.query(`insert into iam.role_assignments (id, tenant_id, user_id, role_id, scope_type, scope_id) values (gen_random_uuid(), $1, $2, $3, 'tenant', null)`, [TENANT, PEOPLE.md.id, ownerRole.id]);

const tokens = {};
for (const [k, p] of Object.entries(PEOPLE)) {
  tokens[k] = await new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject(p.subject).setIssuer('erp-dev').setAudience('erp-api')
    .setIssuedAt().setExpirationTime('2h').sign(new TextEncoder().encode(process.env.DEV_JWT_SECRET));
}

let calls = 0;
async function call(who, method, path, body, ok = [200, 201, 204]) {
  calls++;
  let res;
  for (let attempt = 0; ; attempt++) {
    try {
      res = await fetch(BASE + path, {
        method,
        headers: { authorization: `Bearer ${tokens[who]}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(60_000),
      });
    } catch (err) {
      throw new Error(`${method} ${path} as ${who}: ${err.message}`);
    }
    // the API allows 300 requests a minute unless started with RATE_LIMIT_PER_MIN; wait and go on
    if (res.status !== 429 || attempt > 30) break;
    if (attempt === 0) process.stdout.write('  (rate limited, waiting; start the API with RATE_LIMIT_PER_MIN=100000 to go faster)\n');
    await new Promise((r) => setTimeout(r, Number(res.headers.get('retry-after') ?? 5) * 1000 || 5000));
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!ok.includes(res.status)) throw new Error(`${method} ${path} as ${who} -> ${res.status}: ${text.slice(0, 600)}\n${body ? JSON.stringify(body).slice(0, 600) : ''}`);
  return data;
}
const get = (who, path) => call(who, 'GET', path);
const post = (who, path, body) => call(who, 'POST', path, body);

/* ------------------------------------------------------------------ helpers */
let seed = 20261214;
const rnd = () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t ^= t + Math.imul(t ^ (t >>> 7), 61 | t); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const vary = (base, spread = 0.15) => base * (1 + (rnd() * 2 - 1) * spread);
const r100 = (x) => Math.max(100, Math.round(x / 100) * 100);
const r10 = (x) => Math.max(10, Math.round(x / 10) * 10);
const money = (x) => Number(x).toFixed(2);
const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
const addDays = (iso, n) => new Date(Date.parse(iso) + n * 86400000).toISOString().slice(0, 10);
const ymd = (iso) => iso.slice(2).replaceAll('-', '');
const monthEnd = (y, m) => new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);

const step = (title) => console.log(`\n${title}`);

/* ------------------------------------------------------------------ 1. organization */
step('Organization: 3 companies, 11 branches, stores, kitchens, a bar and a factory');
const COMPANIES = [
  { key: 'foods', code: 'KFL', name: 'Kashful Foods Ltd', legalName: 'Kashful Foods Limited', taxId: '004512378-0102', address: 'Plot 14, Tejgaon Industrial Area, Dhaka 1208', phone: '+880 2 5501 1201', email: 'accounts@kashfulfoods.example' },
  { key: 'pharma', code: 'KPL', name: 'Kashful Pharma Ltd', legalName: 'Kashful Pharma Limited', taxId: '004512379-0201', address: 'House 27, Road 9/A, Dhanmondi, Dhaka 1209', phone: '+880 2 5502 3344', email: 'accounts@kashfulpharma.example' },
  { key: 'hosp', code: 'KHL', name: 'Kashful Hospitality Ltd', legalName: 'Kashful Hospitality Limited', taxId: '004512380-0301', address: 'House 52, Road 11, Gulshan 2, Dhaka 1212', phone: '+880 2 5503 7788', email: 'accounts@kashfulhospitality.example' },
];
const BRANCHES = [
  ['foods', 'KFHO', 'Head Office, Tejgaon', 'Plot 14, Tejgaon I/A, Dhaka 1208', [['KFHO-OFF', 'Head office', 'office']]],
  ['foods', 'GZP', 'Gazipur Factory', 'BSCIC Industrial Estate, Konabari, Gazipur', [['GZP-RM', 'Raw material store', 'warehouse'], ['GZP-PF', 'Production floor', 'factory'], ['GZP-FG', 'Finished goods store', 'warehouse']]],
  ['foods', 'CTG', 'Chattogram Depot', 'Sagarika Road, Pahartali, Chattogram', [['CTG-DP', 'Chattogram depot store', 'warehouse']]],
  ['foods', 'SYL', 'Sylhet Depot', 'Shibganj Bazar Road, Sylhet', [['SYL-DP', 'Sylhet depot store', 'warehouse']]],
  ['foods', 'KHU', 'Khulna Depot (closed)', 'Boyra Main Road, Khulna', [['KHU-DP', 'Khulna depot store', 'warehouse']]],
  ['pharma', 'KPHO', 'Head Office, Dhanmondi', 'House 27, Road 9/A, Dhanmondi, Dhaka', [['KPHO-CMS', 'Central medicine store', 'warehouse'], ['KPHO-OFF', 'Pharma office', 'office']]],
  ['pharma', 'MRP', 'Mirpur Pharmacy', 'Section 10 Roundabout, Mirpur, Dhaka', [['MRP-SH', 'Mirpur pharmacy counter', 'shop']]],
  ['pharma', 'UTR', 'Uttara Pharmacy', 'Sector 7, Uttara, Dhaka', [['UTR-SH', 'Uttara pharmacy counter', 'shop']]],
  ['hosp', 'KHHO', 'Head Office, Gulshan', 'House 52, Road 11, Gulshan 2, Dhaka', [['KHHO-OFF', 'Hospitality office', 'office']]],
  ['hosp', 'GUL', 'Gulshan Restaurant', 'Gulshan Avenue, Dhaka', [['GUL-ST', 'Gulshan dry store', 'warehouse'], ['GUL-KT', 'Gulshan kitchen', 'kitchen']]],
  ['hosp', 'BAN', 'Banani Lounge & Bar', 'Road 11, Banani, Dhaka', [['BAN-CL', 'Banani cellar', 'warehouse'], ['BAN-BAR', 'Banani bar counter', 'shop'], ['BAN-KT', 'Banani kitchen', 'kitchen']]],
];
const co = {}; const br = {}; const loc = {};
for (const c of COMPANIES) {
  const { key, ...body } = c;
  co[key] = (await post('md', '/v1/org/companies', body)).id;
}
for (const [c, code, name, address, locations] of BRANCHES) {
  br[code] = (await post('md', '/v1/org/branches', { companyId: co[c], code, name, address, phone: null })).id;
  for (const [lcode, lname, kind] of locations) {
    loc[lcode] = (await post('md', '/v1/org/locations', { branchId: br[code], code: lcode, name: lname, kind, address })).id;
  }
}
// a depot closed last year: kept for history, out of every list
await call('md', 'PATCH', `/v1/org/locations/${loc['KHU-DP']}`, { isActive: false });
await call('md', 'PATCH', `/v1/org/branches/${br.KHU}`, { isActive: false });

/* ------------------------------------------------------------------ 2. people and access */
step('People: roles for the whole group, one company, one branch and one counter');
const roles = Object.fromEntries((await get('md', '/v1/iam/roles')).map((r) => [r.code, r.id]));
const assign = (who, role, scopeType = 'tenant', scopeId = null) =>
  post('md', `/v1/iam/users/${PEOPLE[who].id}/assignments`, { roleId: roles[role], scopeType, ...(scopeId ? { scopeId } : {}) });
await assign('cfo', 'chief_accountant');
await assign('cfo', 'approver');
await assign('ctg', 'accountant', 'branch', br.CTG);
await assign('store', 'storekeeper', 'company', co.foods);
await assign('pharm', 'outlet_manager', 'location', loc['MRP-SH']);
await assign('bar', 'outlet_manager', 'branch', br.BAN);
await assign('bar', 'bookkeeper', 'branch', br.BAN);
await assign('audit', 'auditor');

/* ------------------------------------------------------------------ 3. accounting setup */
step('Accounting: one book per company, customers & suppliers, VAT codes, cost centres');
await post('md', '/v1/accounting/setup', { bookName: 'Kashful Foods Ltd', baseCurrency: 'BDT', fiscalYearStartMonth: 7, timeZone: 'Asia/Dhaka', chartTemplate: 'standard' });
const bookList = await get('md', '/v1/accounting/books');
const book = Object.fromEntries(COMPANIES.map((c) => [c.key, bookList.find((b) => b.companyId === co[c.key])]));
const today = book.foods.today;
const acc = {};
for (const k of Object.keys(book)) {
  acc[k] = Object.fromEntries((await get('md', `/v1/accounting/accounts?bookId=${book[k].id}`)).map((a) => [a.code, a.id]));
}
// branch-wise voucher numbers in the Foods book (CP-CTG-2026-000001); one series in the others
const fs0 = await get('md', `/v1/accounting/settings?bookId=${book.foods.id}`);
const letter = (c) => ({ name: c.legalName, address: c.address, phone: c.phone, email: c.email, taxId: c.taxId });
await call('md', 'PUT', `/v1/accounting/settings?bookId=${book.foods.id}`, { ...fs0, numbering: 'branch', company: letter(COMPANIES[0]) });
for (const [k, c] of [['pharma', COMPANIES[1]], ['hosp', COMPANIES[2]]]) {
  const s = await get('md', `/v1/accounting/settings?bookId=${book[k].id}`);
  await call('md', 'PUT', `/v1/accounting/settings?bookId=${book[k].id}`, { ...s, company: letter(c) });
}

async function addAccount(k, body) {
  const sibling = body.besideCode;
  delete body.besideCode;
  const all = await get('md', `/v1/accounting/accounts?bookId=${book[k].id}`);
  const parentId = all.find((a) => a.code === sibling)?.parentId ?? null;
  const a = await post('md', `/v1/accounting/accounts?bookId=${book[k].id}`, { ...body, parentId });
  acc[k][body.code] = a.id;
  return a.id;
}
// customers and suppliers live in the party list; each group books to its own control account in
// its company's book, so the trial balance shows "Trade Debtors" once and the party ledger has the detail
const partyByName = new Map();
async function partyGroup(k, kind, groupCode, groupName, account, names, terms = {}) {
  const g = await post('md', '/v1/parties/groups', { code: groupCode, name: groupName, kind });
  const parentCode = kind === 'customer' ? '1130' : '2110';
  const all = await get('md', `/v1/accounting/accounts?bookId=${book[k].id}`);
  const parentId = all.find((a) => a.code === parentCode)?.parentId ?? null;
  const a = await post('md', `/v1/accounting/accounts?bookId=${book[k].id}`, { code: account[0], name: account[1], type: kind === 'customer' ? 'asset' : 'liability', subtype: kind === 'customer' ? 'receivable' : 'payable', parentId });
  acc[k][account[0]] = a.id;
  await call('md', 'PUT', '/v1/accounting/party-accounts', { bookId: book[k].id, cells: [{ kind, groupId: g.id, accountId: a.id }] });
  const out = [];
  for (const [name, branch, extra = {}] of names) {
    const role = kind === 'customer' ? { isCustomer: true, customerGroupId: g.id } : { isSupplier: true, supplierGroupId: g.id };
    const party = await post('md', '/v1/parties', { name, ...role, city: { GZP: 'Gazipur', CTG: 'Chattogram', SYL: 'Sylhet' }[branch] ?? 'Dhaka', ...terms, ...extra });
    partyByName.set(name, party.id);
    // `ref` goes on journal and voucher lines: the party alone, the server finds the control account
    out.push({ id: party.id, ref: { partyId: party.id }, name, branch });
  }
  return out;
}

const debtors = {
  foods: await partyGroup('foods', 'customer', 'KF-DIST', 'Foods distributors', ['1135', 'Trade Debtors - Distributors'], [
    ['Rahman Distributors (Dhaka North)', 'GZP'], ['Al-Amin Traders (Dhaka South)', 'GZP'], ['FreshMart Superstores', 'GZP', { creditDays: 15, creditLimit: '1500000' }], ['Narayanganj Food Agency', 'GZP'],
    ['Noor Traders (Agrabad)', 'CTG'], ['Port City Distributors', 'CTG'], ["Cox's Bazar Food House", 'CTG'],
    ['Surma Distributors', 'SYL'], ['Moulvibazar Traders', 'SYL']], { creditDays: 30, creditLimit: '800000', vatCode: 'STD15' }),
  pharma: await partyGroup('pharma', 'customer', 'KP-INST', 'Institutional customers (pharma)', ['1135', 'Institutional Customers'], [['Green Life Clinic', 'KPHO'], ['Lalmatia Diagnostic Centre', 'KPHO']], { creditDays: 30, creditLimit: '400000' }),
  hosp: await partyGroup('hosp', 'customer', 'KH-CORP', 'Corporate customers (hospitality)', ['1135', 'Corporate Customers'], [['Delta Tech Ltd (events)', 'GUL'], ['Skyline Travels (corporate dining)', 'BAN']], { creditDays: 21, creditLimit: '750000' }),
};
const creditors = {
  foods: await partyGroup('foods', 'supplier', 'KF-SUPP', 'Foods suppliers', ['2115', 'Trade Creditors'], [
    ['Bengal Flour Mills Ltd', 'GZP'], ['Padma Sugar Refinery', 'GZP'], ['Meghdoot Edible Oil', 'GZP'], ['Sonali Dairy Ingredients', 'GZP'], ['Jamuna Packaging Ltd', 'GZP'], ['Prime Bakery Machinery', 'GZP', { creditDays: 60 }]], { creditDays: 30 }),
  pharma: await partyGroup('pharma', 'supplier', 'KP-MED', 'Medicine suppliers', ['2115', 'Medicine Suppliers'], [['Sunrise Pharma Distributors', 'KPHO'], ['MedLine Wholesale', 'KPHO'], ['Healthcare Devices BD', 'KPHO']], { creditDays: 21 }),
  hosp: await partyGroup('hosp', 'supplier', 'KH-FNB', 'Food & beverage suppliers', ['2115', 'Food & Beverage Suppliers'], [['Kawran Bazar Fresh Supplies', 'GUL', { creditDays: 7 }], ['Golden Grain Rice Agency', 'GUL', { creditDays: 7 }], ['Bonded Spirits Supply', 'BAN', { creditDays: 12 }], ['Cool Drinks Distribution', 'BAN', { creditDays: 7 }]]),
};
// VAT: the standard codes come with the system; restaurant and liquor rates are added here
await get('md', '/v1/accounting/tax-codes');
await post('md', '/v1/accounting/tax-codes', { code: 'REST10', name: 'Restaurant VAT 10%', kind: 'reduced', rate: '10', description: 'Non-AC and standard restaurants' });
await post('md', '/v1/accounting/tax-codes', { code: 'SD-LIQ', name: 'Liquor: VAT 15% (plus supplementary duty)', kind: 'standard', rate: '15', description: 'Supplementary duty is paid at bonded release' });
for (const k of Object.keys(book)) await call('md', 'POST', `/v1/accounting/tax-codes/accounts/fill-defaults?bookId=${book[k].id}`);
await addAccount('foods', { code: '1122', name: 'Bank - Payroll Account', type: 'asset', subtype: 'bank', besideCode: '1121' });
await addAccount('pharma', { code: '1123', name: 'Mobile Wallet (merchant)', type: 'asset', subtype: 'bank', besideCode: '1121' });
await addAccount('hosp', { code: '1123', name: 'Mobile Wallet (merchant)', type: 'asset', subtype: 'bank', besideCode: '1121' });
const cc = {};
for (const [k, code, name] of [['foods', 'BREAD', 'Bread line'], ['foods', 'BISC', 'Biscuit & cookie line'], ['foods', 'CAKE', 'Cake line'], ['foods', 'DIST', 'Distribution'],
  ['hosp', 'DINE', 'Dining'], ['hosp', 'BAR', 'Bar'], ['hosp', 'EVENT', 'Events & catering']]) {
  cc[code] = (await post('md', `/v1/accounting/cost-centers?bookId=${book[k].id}`, { code, name })).id;
}
// stock books itself as it moves: the standard accounts for that (GRNI 2145, opening balance equity 3900,
// count differences, write-offs...) are made now, then each company gets its own stock and cost accounts
for (const k of Object.keys(book)) await call('md', 'POST', `/v1/accounting/item-accounts/fill-defaults?bookId=${book[k].id}`);
for (const [k, list] of Object.entries({
  foods: [['1141', 'Inventory - Raw Materials', 'asset', 'inventory', '1140'], ['1142', 'Inventory - Packaging Materials', 'asset', 'inventory', '1140'], ['1143', 'Inventory - Finished Goods', 'asset', 'inventory', '1140'],
    ['5111', 'Packaging Materials Consumed', 'expense', null, '5100']],
  pharma: [['1141', 'Inventory - Medicines', 'asset', 'inventory', '1140'], ['1142', 'Inventory - Devices & Surgical', 'asset', 'inventory', '1140']],
  hosp: [['1141', 'Inventory - Food Store', 'asset', 'inventory', '1140'], ['1142', 'Inventory - Beverages', 'asset', 'inventory', '1140'], ['1143', 'Inventory - Liquor & Beer (bonded)', 'asset', 'inventory', '1140'],
    ['5101', 'Food Cost', 'expense', 'cost_of_sales', '5100'], ['5102', 'Beverage Cost', 'expense', 'cost_of_sales', '5100'], ['5103', 'Liquor & Beer Cost', 'expense', 'cost_of_sales', '5100']],
})) {
  for (const [code, name, type, subtype, besideCode] of list) await addAccount(k, { code, name, type, ...(subtype ? { subtype } : {}), besideCode });
  acc[k] = Object.fromEntries((await get('md', `/v1/accounting/accounts?bookId=${book[k].id}`)).map((a) => [a.code, a.id]));
}

/* ------------------------------------------------------------------ 4. inventory setup */
step('Inventory: units for every business type, items, recipes');
await post('md', '/v1/inventory/setup', {});
for (const t of ['pharmacy', 'restaurant', 'bar', 'manufacturing']) await call('md', 'PATCH', '/v1/inventory/settings', { businessType: t });
const U = Object.fromEntries((await get('md', '/v1/inventory/units')).map((u) => [u.code, u.id]));
const conv = (unit, qty, per) => ({ unitId: U[unit], qty: String(qty), perUnitId: U[per] });

// account groups: where each kind of item books (mapped to accounts per company book below)
const G = {};
for (const [i, [code, name, nature, description]] of [
  ['RAW', 'Raw materials', 'goods', 'Bakery ingredients'], ['PACK', 'Packaging materials', 'goods', 'Film and cartons, used on the lines'], ['FG', 'Finished goods - bakery', 'goods', 'Bread, biscuits, cakes'],
  ['MED', 'Medicines', 'goods', 'Tablets, injections, syrups'], ['DEV', 'Medical devices & surgical', 'goods', 'Meters, masks'],
  ['FOOD', 'Food ingredients', 'goods', 'Kitchen store: rice, meat, oil, spices'], ['BEV', 'Soft drinks & water', 'goods', null], ['LIQ', 'Liquor & beer', 'goods', 'Bonded stock'],
  ['MENU', 'Restaurant menu', 'goods', 'Dishes made when sold'], ['BARM', 'Bar menu', 'goods', 'Pegs and cocktails'], ['SVC', 'Services', 'service', 'Delivery, service charge'],
].entries()) G[code] = (await post('md', '/v1/inventory/account-groups', { code, name, nature, description, sort: i * 10 })).id;
const cells = (k, list) => call('md', 'PUT', '/v1/accounting/item-accounts', { bookId: book[k].id, cells: list.map(([g, role, code]) => ({ accountGroupId: G[g], role, accountId: acc[k][code] })) });
await cells('foods', [['RAW', 'inventory', '1141'], ['PACK', 'inventory', '1142'], ['PACK', 'consumption', '5111'], ['FG', 'inventory', '1143']]);
await cells('pharma', [['MED', 'inventory', '1141'], ['DEV', 'inventory', '1142']]);
await cells('hosp', [['FOOD', 'inventory', '1141'], ['FOOD', 'consumption', '5101'], ['FOOD', 'cogs', '5101'], ['BEV', 'inventory', '1142'], ['BEV', 'cogs', '5102'],
  ['LIQ', 'inventory', '1143'], ['LIQ', 'cogs', '5103'], ['MENU', 'cogs', '5101'], ['BARM', 'cogs', '5103'], ['SVC', 'sales', '4300']]);

// categories: a tree for finding and selling, with colours and icons for the sales screen; new items take their defaults
const C = {};
let catSort = 0;
async function category(key, name, parent, extra = {}) {
  const { group, unit, ...rest } = extra;
  C[key] = (await post('md', '/v1/inventory/categories', { name, parentId: parent ? C[parent] : null, sort: (catSort += 10), ...(group ? { accountGroupId: G[group] } : {}), ...(unit ? { baseUnitId: U[unit] } : {}), ...rest })).id;
}
await category('bakeryRaw', 'Bakery raw materials', null, { group: 'RAW', color: '#ca8a04', icon: '🌾', vatCode: 'STD15' });
await category('flour', 'Flour, sugar & cocoa', 'bakeryRaw', { unit: 'kg' });
await category('dairy', 'Dairy & eggs', 'bakeryRaw', { icon: '🥚', tracking: 'batch', hasExpiry: true });
await category('fats', 'Oils & fats', 'bakeryRaw', { icon: '🧈' });
await category('yeast', 'Yeast & improvers', 'bakeryRaw', { hasExpiry: true });
await category('pack', 'Packaging', null, { group: 'PACK', color: '#78716c', icon: '📦', vatCode: 'STD15' });
await category('bakery', 'Bakery products', null, { group: 'FG', color: '#ea580c', icon: '🥖', tracking: 'batch', hasExpiry: true, vatCode: 'STD15' });
await category('bread', 'Bread', 'bakery', { icon: '🍞', unit: 'pcs' });
await category('biscuit', 'Biscuits & cookies', 'bakery', { icon: '🍪', unit: 'packet' });
await category('cake', 'Cakes', 'bakery', { icon: '🎂', unit: 'pcs' });
await category('medicine', 'Medicine', null, { group: 'MED', color: '#059669', icon: '💊', tracking: 'batch', hasExpiry: true, vatCode: 'EXEMPT' });
await category('tablets', 'Tablets & capsules', 'medicine', { unit: 'pcs' });
await category('pain', 'Pain & fever', 'tablets');
await category('antibiotic', 'Antibiotics', 'tablets', { color: '#0d9488' });
await category('gastro', 'Gastro & acidity', 'tablets');
await category('allergy', 'Allergy & asthma', 'tablets');
await category('inject', 'Injections', 'medicine', { icon: '💉', unit: 'vial' });
await category('cold', 'Cold chain', 'inject', { icon: '❄️', color: '#2563eb' });
await category('liquid', 'Syrups & oral saline', 'medicine', { icon: '🧴' });
await category('device', 'Medical devices', null, { group: 'DEV', color: '#2563eb', icon: '🩺', tracking: 'serial', unit: 'pcs', vatCode: 'STD15' });
await category('surgical', 'Surgical supplies', null, { group: 'DEV', color: '#0891b2', icon: '😷', vatCode: 'STD15' });
await category('kitchen', 'Kitchen store', null, { group: 'FOOD', color: '#65a30d', icon: '🧺' });
await category('rice', 'Rice & grains', 'kitchen', { icon: '🍚', unit: 'kg' });
await category('meat', 'Meat & poultry', 'kitchen', { icon: '🍗', unit: 'kg' });
await category('spice', 'Oils, ghee & spices', 'kitchen', { icon: '🧂' });
await category('veg', 'Vegetables', 'kitchen', { icon: '🧅', unit: 'kg' });
await category('drinks', 'Soft drinks & water', null, { group: 'BEV', color: '#0891b2', icon: '🥤', vatCode: 'STD15' });
await category('bar', 'Bar stock', null, { group: 'LIQ', color: '#9333ea', icon: '🍾', vatCode: 'SD-LIQ' });
await category('whisky', 'Whisky', 'bar', { icon: '🥃', unit: 'l' });
await category('vodka', 'Vodka', 'bar', { icon: '🍸', unit: 'l' });
await category('beer', 'Beer', 'bar', { icon: '🍺', unit: 'can' });
await category('menu', 'Restaurant menu', null, { group: 'MENU', color: '#dc2626', icon: '🍽️', stockMode: 'made_on_sale', unit: 'plate', vatCode: 'REST10' });
await category('riceDish', 'Rice dishes', 'menu', { icon: '🍛' });
await category('grill', 'Grills', 'menu', { icon: '🍗', color: '#b91c1c' });
await category('barMenu', 'Bar menu', null, { group: 'BARM', color: '#db2777', icon: '🍸', stockMode: 'made_on_sale', unit: 'pcs', vatCode: 'SD-LIQ' });
await category('pegs', 'Pegs', 'barMenu', { icon: '🥃' });
await category('services', 'Services', null, { group: 'SVC', color: '#475569', icon: '🛵', stockMode: 'service', unit: 'pcs' });
// a category that was set up and then retired
await category('frozen', 'Frozen desserts', null, { color: '#4f46e5', icon: '🍨' });
await call('md', 'PATCH', `/v1/inventory/categories/${C.frozen}`, { isActive: false });

const I = {};
async function item(code, body) {
  const r = await post('md', '/v1/inventory/items', { code, ...body, baseUnitId: U[body.baseUnitId] , purchaseUnitId: body.purchaseUnitId ? U[body.purchaseUnitId] : null, salesUnitId: body.salesUnitId ? U[body.salesUnitId] : null });
  I[code] = r.id;
  return r;
}
// Kashful Foods
await item('KF-FLOUR', { name: 'Wheat flour (atta), 50 kg bag', categoryId: C.flour, baseUnitId: 'kg', purchaseUnitId: 'bag', conversions: [conv('bag', 50, 'kg')] });
await item('KF-SUGAR', { name: 'Refined sugar', categoryId: C.flour, baseUnitId: 'kg', purchaseUnitId: 'bag', conversions: [conv('bag', 50, 'kg')] });
await item('KF-OIL', { name: 'Soybean oil (fortified)', categoryId: C.fats, baseUnitId: 'l', purchaseUnitId: 'can', conversions: [conv('can', 5, 'l'), conv('drum', 200, 'l')] });
await item('KF-MILK', { name: 'Full cream milk powder', categoryId: C.dairy, baseUnitId: 'kg', tracking: 'batch', hasExpiry: true, purchaseUnitId: 'bag', conversions: [conv('bag', 25, 'kg')] });
await item('KF-YEAST', { name: 'Instant dry yeast', categoryId: C.yeast, baseUnitId: 'kg', hasExpiry: true, purchaseUnitId: 'packet', conversions: [conv('packet', 500, 'g')] });
await item('KF-BUTTER', { name: 'Unsalted butter', categoryId: C.fats, baseUnitId: 'kg', tracking: 'batch', hasExpiry: true, purchaseUnitId: 'carton', conversions: [conv('carton', 20, 'kg')] });
await item('KF-EGG', { name: 'Eggs (farm, brown)', categoryId: C.dairy, tracking: 'none', hasExpiry: false, baseUnitId: 'pcs', purchaseUnitId: 'dozen' });
await item('KF-COCOA', { name: 'Cocoa powder', categoryId: C.flour, baseUnitId: 'kg' });
await item('KF-FILM', { name: 'BOPP packaging film', categoryId: C.pack, baseUnitId: 'roll' });
await item('KF-CARTON', { name: 'Corrugated carton (5-ply)', categoryId: C.pack, baseUnitId: 'pcs' });
await item('KF-BREAD', { name: 'Milk Bread 400 g', categoryId: C.bread, baseUnitId: 'pcs', tracking: 'batch', hasExpiry: true, shelfLifeDays: 5, salesUnitId: 'pcs', conversions: [conv('carton', 24, 'pcs')], barcode: '8941100500017' });
await item('KF-COOKIE', { name: 'Butter Cookies 250 g', categoryId: C.biscuit, baseUnitId: 'packet', tracking: 'batch', hasExpiry: true, shelfLifeDays: 180, salesUnitId: 'carton', conversions: [conv('carton', 48, 'packet')], barcode: '8941100500024' });
await item('KF-TOAST', { name: 'Toast Biscuit 300 g', categoryId: C.biscuit, baseUnitId: 'packet', tracking: 'batch', hasExpiry: true, shelfLifeDays: 120, salesUnitId: 'carton', conversions: [conv('carton', 36, 'packet')], barcode: '8941100500031' });
await item('KF-CAKE', { name: 'Chocolate Cake 500 g', categoryId: C.cake, baseUnitId: 'pcs', tracking: 'batch', hasExpiry: true, shelfLifeDays: 7, barcode: '8941100500048' });
// Kashful Pharma
const med = (code, name, generic, rateUnit, extra = {}) => item(code, { name, genericName: generic, categoryId: C.tablets, baseUnitId: rateUnit, tracking: 'batch', hasExpiry: true, ...extra });
await med('PH-KAFEN', 'Kafen 500 mg tablet', 'Paracetamol', 'pcs', { categoryId: C.pain, conversions: [conv('strip', 10, 'pcs'), conv('box', 20, 'strip')], salesUnitId: 'strip', purchaseUnitId: 'box' });
await med('PH-GASTROL', 'Gastrol 20 mg capsule', 'Omeprazole', 'pcs', { categoryId: C.gastro, conversions: [conv('strip', 10, 'pcs'), conv('box', 10, 'strip')], salesUnitId: 'strip', purchaseUnitId: 'box' });
await med('PH-ZITRO', 'Zitro 500 mg tablet', 'Azithromycin', 'pcs', { categoryId: C.antibiotic, conversions: [conv('strip', 6, 'pcs'), conv('box', 5, 'strip')], salesUnitId: 'strip', purchaseUnitId: 'box' });
await med('PH-LUKAST', 'Lukast 10 mg tablet', 'Montelukast', 'pcs', { categoryId: C.allergy, conversions: [conv('strip', 10, 'pcs'), conv('box', 3, 'strip')], salesUnitId: 'strip', purchaseUnitId: 'box' });
await med('PH-FEXIL', 'Fexil 120 mg tablet', 'Fexofenadine', 'pcs', { categoryId: C.allergy, conversions: [conv('strip', 10, 'pcs'), conv('box', 5, 'strip')], salesUnitId: 'strip', purchaseUnitId: 'box' });
await med('PH-TRIAXON', 'Triaxon 1 g IV injection', 'Ceftriaxone', 'vial', { categoryId: C.inject });
await med('PH-INSULIN', 'Insumix 30/70 10 ml vial', 'Human insulin (biphasic)', 'vial', { categoryId: C.cold });
await med('PH-ORS', 'Orsalyte oral saline', 'Oral rehydration salts', 'sachet', { categoryId: C.liquid, conversions: [conv('box', 20, 'sachet')], purchaseUnitId: 'box' });
await med('PH-SYRUP', 'Kafen suspension 60 ml', 'Paracetamol', 'bottle', { categoryId: C.liquid });
await item('PH-GLUCO', { name: 'GlucoSure blood glucose meter', categoryId: C.device, baseUnitId: 'pcs', tracking: 'serial' });
await item('PH-MASK', { name: 'Surgical face mask, 3-ply', categoryId: C.surgical, baseUnitId: 'pcs', conversions: [conv('box', 50, 'pcs')], purchaseUnitId: 'box', salesUnitId: 'pcs' });
// Kashful Hospitality
await item('HS-RICE', { name: 'Kalijira rice', categoryId: C.rice, baseUnitId: 'kg', purchaseUnitId: 'bag', conversions: [conv('bag', 25, 'kg')] });
await item('HS-CHICKEN', { name: 'Chicken, dressed', categoryId: C.meat, baseUnitId: 'kg' });
await item('HS-BEEF', { name: 'Beef, boneless', categoryId: C.meat, baseUnitId: 'kg' });
await item('HS-ONION', { name: 'Onion (local)', categoryId: C.veg, baseUnitId: 'kg' });
await item('HS-OIL', { name: 'Soybean oil', categoryId: C.spice, baseUnitId: 'l', purchaseUnitId: 'can', conversions: [conv('can', 5, 'l')] });
await item('HS-GHEE', { name: 'Ghee', categoryId: C.spice, baseUnitId: 'kg' });
await item('HS-SPICE', { name: 'Biryani spice mix (house)', categoryId: C.spice, baseUnitId: 'kg' });
await item('HS-SODA', { name: 'Soft drink 250 ml can', categoryId: C.drinks, baseUnitId: 'can', purchaseUnitId: 'carton', conversions: [conv('carton', 24, 'can')] });
await item('HS-WATER', { name: 'Mineral water 500 ml', categoryId: C.drinks, baseUnitId: 'bottle', purchaseUnitId: 'carton', conversions: [conv('carton', 24, 'bottle')] });
await item('HS-WHISKY', { name: 'Old Oak blended whisky 750 ml', categoryId: C.whisky, baseUnitId: 'l', purchaseUnitId: 'case', salesUnitId: 'peg', conversions: [conv('bottle', 750, 'ml'), conv('case', 12, 'bottle')] });
await item('HS-VODKA', { name: 'Northern Star vodka 750 ml', categoryId: C.vodka, baseUnitId: 'l', purchaseUnitId: 'case', salesUnitId: 'peg', conversions: [conv('bottle', 750, 'ml'), conv('case', 12, 'bottle')] });
await item('HS-BEER', { name: 'Lager beer 500 ml can', categoryId: C.beer, baseUnitId: 'can', purchaseUnitId: 'carton', conversions: [conv('carton', 24, 'can')] });
await item('HS-BIRYANI', { name: 'Chicken Kacchi Biryani', categoryId: C.riceDish, baseUnitId: 'plate', stockMode: 'made_on_sale' });
await item('HS-TEHARI', { name: 'Beef Tehari', categoryId: C.riceDish, baseUnitId: 'plate', stockMode: 'made_on_sale' });
await item('HS-GRILL', { name: 'Grilled Chicken (half)', categoryId: C.grill, baseUnitId: 'plate', stockMode: 'made_on_sale' });
await item('HS-WPEG', { name: 'Whisky (peg)', categoryId: C.pegs, baseUnitId: 'pcs', stockMode: 'made_on_sale' });
await item('HS-VPEG', { name: 'Vodka (peg)', categoryId: C.pegs, baseUnitId: 'pcs', stockMode: 'made_on_sale' });
await item('HS-DELIVERY', { name: 'Home delivery charge', categoryId: C.services, baseUnitId: 'pcs', stockMode: 'service' });

// recipes: quantities per batch, in the units the kitchen uses
const R = {};
const RECIPES = {
  'KF-BREAD': { out: 100, unit: 'pcs', parts: [['KF-FLOUR', 22, 'kg'], ['KF-SUGAR', 1.5, 'kg'], ['KF-OIL', 1, 'l'], ['KF-MILK', 0.8, 'kg'], ['KF-YEAST', 400, 'g'], ['KF-BUTTER', 0.5, 'kg']] },
  'KF-COOKIE': { out: 100, unit: 'packet', parts: [['KF-FLOUR', 14, 'kg'], ['KF-SUGAR', 6, 'kg'], ['KF-BUTTER', 5, 'kg'], ['KF-EGG', 60, 'pcs'], ['KF-MILK', 1, 'kg']] },
  'KF-TOAST': { out: 100, unit: 'packet', parts: [['KF-FLOUR', 18, 'kg'], ['KF-SUGAR', 3, 'kg'], ['KF-OIL', 1.2, 'l'], ['KF-YEAST', 200, 'g']] },
  'KF-CAKE': { out: 20, unit: 'pcs', parts: [['KF-FLOUR', 4, 'kg'], ['KF-SUGAR', 4, 'kg'], ['KF-EGG', 80, 'pcs'], ['KF-BUTTER', 2, 'kg'], ['KF-COCOA', 1, 'kg']] },
  'HS-BIRYANI': { out: 1, unit: 'plate', parts: [['HS-RICE', 150, 'g'], ['HS-CHICKEN', 220, 'g'], ['HS-GHEE', 25, 'g'], ['HS-SPICE', 10, 'g'], ['HS-ONION', 60, 'g']] },
  'HS-TEHARI': { out: 1, unit: 'plate', parts: [['HS-RICE', 150, 'g'], ['HS-BEEF', 150, 'g'], ['HS-OIL', 20, 'ml'], ['HS-SPICE', 10, 'g'], ['HS-ONION', 50, 'g']] },
  'HS-GRILL': { out: 1, unit: 'plate', parts: [['HS-CHICKEN', 450, 'g'], ['HS-OIL', 30, 'ml'], ['HS-SPICE', 15, 'g']] },
  'HS-WPEG': { out: 1, unit: 'pcs', parts: [['HS-WHISKY', 1, 'peg']] },
  'HS-VPEG': { out: 1, unit: 'pcs', parts: [['HS-VODKA', 1, 'peg']] },
};
const BASE_FACTOR = { g: 0.001, ml: 0.001, peg: 0.03 }; // to kg / l
for (const [code, r] of Object.entries(RECIPES)) {
  R[code] = (await post('md', '/v1/inventory/recipes', { code: `R-${code}`, name: `${code.split('-')[1][0]}${code.split('-')[1].slice(1).toLowerCase()} - standard recipe`, outputItemId: I[code], outputQty: String(r.out), outputUnitId: U[r.unit],
    components: r.parts.map(([it, q, u]) => ({ itemId: I[it], qty: String(q), unitId: U[u] })) })).id;
}
// base quantity of each component for `qty` units of output
const need = (code, qty) => Object.fromEntries(RECIPES[code].parts.map(([it, q, u]) => [it, (q * (BASE_FACTOR[u] ?? 1) * qty) / RECIPES[code].out]));

/* ------------------------------------------------------------------ 5. inventory flows */
// every document is kept: sales invoices and supplier bills in the books are made from them (section 6)
const MONTHS = [[2026, 7], [2026, 8], [2026, 9], [2026, 10], [2026, 11], [2026, 12]];
const weeksFrom = (start) => { const out = []; for (let d = start; d <= today; d = addDays(d, 7)) out.push(d); return out; };
const WEEKS = weeksFrom('2026-07-05');
const MONTH_NAME = (m) => ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'][m - 1];
const inMonth = (d, y, m) => d.startsWith(`${y}-${String(m).padStart(2, '0')}`);
let cheque = 742100;
const chq = () => `CHQ ${++cheque}`;
let inv = 3100;
/** Sweeps take whole hundreds of what arrived, never more. */
const down100 = (x) => Math.max(0, Math.floor(x / 100) * 100);
const nonZero = (lines) => lines.filter((l) => Number(l.debit ?? l.credit) !== 0);
const invDocs = new Map();
const partyKindFor = (b) => (b.docType === 'receipt' || (b.docType === 'issue' && b.purpose === 'return') ? 'supplier' : b.docType === 'issue' && b.purpose === 'sale' ? 'customer' : null);
const doc = async (who, body) => {
  const pid = partyKindFor(body) && body.partyName ? partyByName.get(body.partyName) : undefined;
  const r = await post(who, '/v1/inventory/documents', pid ? { ...body, partyId: pid } : body); invDocs.set(r.id, r); return r; };
const q = (x, d = 3) => String(Number(x.toFixed(d)));
async function usable(wh, itemId, date) {
  const lots = await get('md', `/v1/inventory/stock/lots?itemId=${itemId}&warehouseId=${wh}`);
  return lots.filter((l) => !l.expiryDate || l.expiryDate >= date).reduce((s, l) => s + Number(l.qtyLeft), 0);
}
async function expiredLots(wh, date) {
  const lots = await get('md', `/v1/inventory/stock/lots?warehouseId=${wh}`);
  return lots.filter((l) => l.expiryDate && l.expiryDate < date);
}
async function onHand(wh) {
  const r = await get('md', `/v1/inventory/stock?warehouseId=${wh}`);
  return Object.fromEntries(r.rows.map((x) => [x.itemId, Number(x.qty)]));
}
let batchSeq = 100;

step('Inventory: Kashful Foods - receipts, factory issues, production, depots');
const F = 5; // a mid-size bakery: about 18,000 loaves and 23,000 packets of biscuits a week
{
  const RM = loc['GZP-RM'], PF = loc['GZP-PF'], FG = loc['GZP-FG'], CTG = loc['CTG-DP'], SYL = loc['SYL-DP'];
  await doc('store', { docType: 'opening', date: '2026-07-01', warehouseId: RM, notes: 'Physical count at year end', lines: [
    { itemId: I['KF-FLOUR'], unitId: U.bag, qty: '150', rate: '2700' }, { itemId: I['KF-SUGAR'], unitId: U.bag, qty: '40', rate: '6750' },
    { itemId: I['KF-OIL'], unitId: U.can, qty: '100', rate: '890' }, { itemId: I['KF-MILK'], unitId: U.bag, qty: '15', rate: '19500', batchNo: 'NZ-2604', expiryDate: '2027-04-30' },
    { itemId: I['KF-YEAST'], unitId: U.packet, qty: '200', rate: '220', expiryDate: '2027-01-31' }, { itemId: I['KF-BUTTER'], unitId: U.carton, qty: '40', rate: '19000', batchNo: 'BT-2606', expiryDate: '2026-12-31' },
    { itemId: I['KF-EGG'], unitId: U.dozen, qty: '1000', rate: '144' }, { itemId: I['KF-COCOA'], unitId: U.kg, qty: '125', rate: '1100' },
    { itemId: I['KF-FILM'], unitId: U.roll, qty: '120', rate: '6200' }, { itemId: I['KF-CARTON'], unitId: U.pcs, qty: '30000', rate: '38' }] });
  for (const [wh, n] of [[FG, 1], [CTG, 0.6], [SYL, 0.4]]) {
    await doc('store', { docType: 'opening', date: '2026-07-01', warehouseId: wh, notes: 'Physical count at year end', lines: [
      { itemId: I['KF-COOKIE'], unitId: U.carton, qty: q(40 * n * F, 0), rate: '3600', batchNo: 'BC-260620', expiryDate: '2026-12-17' },
      { itemId: I['KF-TOAST'], unitId: U.carton, qty: q(50 * n * F, 0), rate: '2340', batchNo: 'TB-260624', expiryDate: '2026-10-22' }] });
  }
  // reorder levels: what each store should keep
  await call('md', 'PUT', `/v1/inventory/stock/stores/${RM}/items`, { items: [
    { itemId: I['KF-FLOUR'], reorderLevel: '7500', reorderQty: '12500', binLocation: 'Bay A1-A4' }, { itemId: I['KF-SUGAR'], reorderLevel: '1500', reorderQty: '2500', binLocation: 'Bay B1' },
    { itemId: I['KF-BUTTER'], reorderLevel: '500', reorderQty: '1000', binLocation: 'Cold room 1' }, { itemId: I['KF-MILK'], reorderLevel: '300', reorderQty: '500', binLocation: 'Bay C2' },
    { itemId: I['KF-CARTON'], reorderLevel: '10000', reorderQty: '25000', binLocation: 'Mezzanine' }, { itemId: I['KF-FILM'], reorderLevel: '60', reorderQty: '150', binLocation: 'Mezzanine' }] });
  for (const [wh, s] of [[CTG, 1], [SYL, 0.7]]) {
    await call('md', 'PUT', `/v1/inventory/stock/stores/${wh}/items`, { items: [
      { itemId: I['KF-COOKIE'], reorderLevel: q(1400 * s * F, 0), reorderQty: q(1900 * s * F, 0), maxQty: q(4000 * s * F, 0), binLocation: 'Rack 1' },
      { itemId: I['KF-TOAST'], reorderLevel: q(1600 * s * F, 0), reorderQty: q(2200 * s * F, 0), maxQty: q(5000 * s * F, 0), binLocation: 'Rack 2' }] });
  }
  const suppliers = ['Bengal Flour Mills Ltd', 'Padma Sugar Refinery', 'Meghdoot Edible Oil', 'Sonali Dairy Ingredients'];
  for (const [wi, w] of WEEKS.entries()) {
    const last = wi === WEEKS.length - 1;
    const runs = [['KF-BREAD', 1200, 0], ['KF-COOKIE', 2000, 1], ['KF-CAKE', 200, 1], ['KF-BREAD', 1200, 2], ['KF-TOAST', 2600, 3], ['KF-BREAD', 1200, 4]]
      .map(([code, n, day]) => [code, n * F, day]).filter(([, , day]) => addDays(w, day) <= today);
    // what the factory needs this week
    const total = {};
    for (const [code, qty] of runs) for (const [it, x] of Object.entries(need(code, qty))) total[it] = (total[it] ?? 0) + x;
    // buy it
    const grn = { 'KF-FLOUR': [U.bag, 50, 2700 + Math.round(vary(60, 1))], 'KF-SUGAR': [U.bag, 50, 6700], 'KF-OIL': [U.can, 5, 900], 'KF-MILK': [U.bag, 25, 19600], 'KF-YEAST': [U.packet, 0.5, 225], 'KF-BUTTER': [U.carton, 20, 19200], 'KF-EGG': [U.dozen, 12, 145], 'KF-COCOA': [U.kg, 1, 1120] };
    const lines = Object.entries(total).map(([it, x]) => {
      const [unit, per, rate] = grn[it];
      const l = { itemId: I[it], unitId: unit, qty: q(Math.ceil((x * 1.05) / per), 0), rate: String(rate) };
      if (it === 'KF-MILK') Object.assign(l, { batchNo: `NZ-${ymd(w)}`, expiryDate: addDays(w, 300) });
      if (it === 'KF-BUTTER') Object.assign(l, { batchNo: `BT-${ymd(w)}`, expiryDate: addDays(w, 120) });
      if (it === 'KF-YEAST') l.expiryDate = addDays(w, 240);
      return l;
    });
    if (lines.length) {
      await doc('store', { docType: 'receipt', date: w, warehouseId: RM, partyName: suppliers[wi % 4], reference: `DC-${ymd(w)}-${wi + 1}`, lines });
      // issue to the production floor what the week's runs need (the floor is a separate location)
      await doc('store', { docType: 'transfer', date: w, warehouseId: RM, toWarehouseId: PF, notes: `Production week of ${w}`, lines: Object.entries(total).map(([it, x]) => ({ itemId: I[it], unitId: U[{ 'KF-OIL': 'l', 'KF-EGG': 'pcs' }[it] ?? 'kg'], qty: it === 'KF-EGG' ? String(Math.ceil(x * 1.02)) : q(x * 1.02) })) });
    }
    for (const [code, qty, day] of runs) {
      const date = addDays(w, day);
      const plan = await get('store', `/v1/inventory/recipes/${R[code]}/plan?qty=${qty}&warehouseId=${PF}`);
      const prefix = { 'KF-BREAD': 'MB', 'KF-COOKIE': 'BC', 'KF-TOAST': 'TB', 'KF-CAKE': 'CC' }[code];
      const batch = `${prefix}-${ymd(date)}`;
      const extra = { 'KF-BREAD': 4.5, 'KF-COOKIE': 6, 'KF-TOAST': 3.5, 'KF-CAKE': 25 }[code] * qty;
      // a few loaves are lost to the oven now and then
      const made = code === 'KF-BREAD' && rnd() < 0.3 ? qty - Math.round(vary(30 * F, 0.5)) : qty;
      await doc('store', { docType: 'production', date, warehouseId: PF, recipeId: R[code], extraCost: String(extra), notes: made < qty ? `${qty - made} loaves rejected at the oven` : null, lines: [
        ...plan.components.map((c) => ({ direction: 'out', itemId: c.itemId, unitId: c.unitId, qty: c.qty })),
        { direction: 'in', itemId: I[code], unitId: U[RECIPES[code].unit], qty: String(made), batchNo: batch, mfgDate: date }] });
      await doc('store', { docType: 'transfer', date, warehouseId: PF, toWarehouseId: FG, lines: [{ itemId: I[code], unitId: U[RECIPES[code].unit], qty: String(made) }] });
      // bread goes out next day to Dhaka distributors
      if (code === 'KF-BREAD' && addDays(date, 1) <= today) {
        const sd = addDays(date, 1);
        const avail = await usable(FG, I[code], sd);
        const first = Math.min(Math.round(made * vary(0.55, 0.05)), avail);
        const second = Math.min(Math.round(made * vary(0.4, 0.05)), avail - first);
        for (const [party, n] of [[pick(['Rahman Distributors (Dhaka North)', 'FreshMart Superstores']), first], [pick(['Al-Amin Traders (Dhaka South)', 'Narayanganj Food Agency']), second]]) {
          if (n > 0) await doc('store', { docType: 'issue', purpose: 'sale', date: sd, warehouseId: FG, partyName: party, reference: `DO-${ymd(sd)}-${++batchSeq}`, lines: [{ itemId: I[code], unitId: U.pcs, qty: String(n), price: '55' }] });
        }
      }
    }
    // cake and packaged goods to Dhaka distributors from the factory store
    const dd = addDays(w, 3);
    if (dd <= today) {
      const lines = [];
      for (const [code, base, unit, price] of [['KF-COOKIE', 980 * F, 'packet', '120'], ['KF-TOAST', 1300 * F, 'packet', '85'], ['KF-CAKE', 170 * F, 'pcs', '420']]) {
        const n = Math.min(Math.round(vary(base, 0.12)), Math.floor(await usable(FG, I[code], dd)));
        if (n > 0) lines.push({ itemId: I[code], unitId: U[unit], qty: String(n), price });
      }
      if (lines.length) await doc('store', { docType: 'issue', purpose: 'sale', date: dd, warehouseId: FG, partyName: pick(['FreshMart Superstores', 'Rahman Distributors (Dhaka North)']), reference: `DO-${ymd(dd)}-${++batchSeq}`, lines });
    }
    // depots ask every other week; the factory store sends what it can
    if (wi % 2 === 0) {
      for (const [wh, s, who] of [[CTG, 1, 'store'], [SYL, 0.7, 'store']]) {
        const rd = addDays(w, 1);
        if (rd > today) continue;
        const r = await post(who, '/v1/inventory/requests', { date: rd, neededBy: addDays(rd, 4), warehouseId: wh, fromWarehouseId: FG, notes: 'Fortnightly replenishment',
          lines: [{ itemId: I['KF-COOKIE'], unitId: U.carton, qty: String(Math.floor(24 * s * F)) }, { itemId: I['KF-TOAST'], unitId: U.carton, qty: String(Math.floor(42 * s * F)) }] });
        const td = addDays(w, 2);
        if (td > today) continue;
        const sendCookie = Math.min(Math.floor(24 * s * F), Math.floor((await usable(FG, I['KF-COOKIE'], td)) / 48));
        const sendToast = Math.min(Math.floor(42 * s * F), Math.floor((await usable(FG, I['KF-TOAST'], td)) / 36));
        // in the final fortnight the factory is short of toast: part now, the rest later (the request stays open)
        const partial = last || wi === WEEKS.length - 2;
        const lines = [{ itemId: I['KF-COOKIE'], unitId: U.carton, qty: q(Math.floor(sendCookie), 0) }];
        if (!partial) lines.push({ itemId: I['KF-TOAST'], unitId: U.carton, qty: q(Math.floor(sendToast), 0) });
        const t = await doc('store', { docType: 'transfer', date: td, warehouseId: FG, toWarehouseId: wh, requestId: r.id, reference: `CHALLAN-${ymd(td)}-${wh === CTG ? 'C' : 'S'}`, notes: `Truck ${wh === CTG ? 'Dhaka Metro-Ta 14-2290' : 'Dhaka Metro-Ta 18-0417'}`, lines: lines.filter((l) => Number(l.qty) > 0) });
        const rcv = addDays(td, wh === CTG ? 1 : 2);
        if (rcv > today || (partial && wh === SYL)) continue; // still on the road
        if (wi === 4 && wh === CTG) {
          // two cartons crushed in transit
          await post('store', `/v1/inventory/documents/${t.id}/receive`, { date: rcv, lines: t.lines.map((l, i) => ({ lineId: l.id, qty: i === 0 ? String(Number(l.qty) - 2) : l.qty })), note: '2 cartons of cookies crushed in the truck; photos sent to the transporter' });
        } else {
          await post('store', `/v1/inventory/documents/${t.id}/receive`, { date: rcv });
        }
      }
    }
    // depot sales to distributors
    const sd = addDays(w, 5);
    if (sd <= today) {
      for (const [wh, s, parties] of [[CTG, 1, ['Noor Traders (Agrabad)', 'Port City Distributors', "Cox's Bazar Food House"]], [SYL, 0.7, ['Surma Distributors', 'Moulvibazar Traders']]]) {
        const lines = [];
        for (const [code, base, price] of [['KF-COOKIE', 500 * F, '120'], ['KF-TOAST', 640 * F, '85']]) {
          const n = Math.min(Math.round(vary(base * s, 0.15)), Math.floor(await usable(wh, I[code], sd)));
          if (n > 0) lines.push({ itemId: I[code], unitId: U.packet, qty: String(n), price });
        }
        if (lines.length) await doc('store', { docType: 'issue', purpose: 'sale', date: sd, warehouseId: wh, partyName: pick(parties), reference: `DO-${ymd(sd)}-${++batchSeq}`, lines });
      }
    }
    // small shops buy for cash at the depot gate
    const cd = addDays(w, 3);
    if (cd <= today) {
      for (const [wh, s] of [[CTG, 1], [SYL, 0.7]]) {
        const lines = [];
        for (const [code, base, price] of [['KF-COOKIE', 60 * F, '125'], ['KF-TOAST', 80 * F, '90']]) {
          const n = Math.min(Math.round(vary(base * s, 0.2)), Math.floor(await usable(wh, I[code], cd)));
          if (n > 0) lines.push({ itemId: I[code], unitId: U.packet, qty: String(n), price });
        }
        if (lines.length) await doc('store', { docType: 'issue', purpose: 'sale', date: cd, warehouseId: wh, partyName: 'Retail shops (cash)', reference: `CM-${ymd(cd)}-${wh === CTG ? 'C' : 'S'}`, lines });
      }
    }
    // stale bread and cake come back from the market and are destroyed
    const wd = addDays(w, 6);
    if (wd <= today) {
      const old = (await expiredLots(FG, wd)).filter((l) => [I['KF-BREAD'], I['KF-CAKE']].includes(l.itemId));
      if (old.length) await doc('store', { docType: 'issue', purpose: 'damage', date: wd, warehouseId: FG, notes: 'Expired bread and cake destroyed (witnessed by QC)', lines: old.map((l) => ({ itemId: l.itemId, unitId: U.pcs, qty: l.qtyLeft, lotId: l.id })) });
    }
    // month-end count at the Chattogram depot (October, November), posted by head office
    const turn = addDays(w, 6).slice(5, 7) !== w.slice(5, 7);
    if (turn && wd <= today && ['10', '11'].includes(w.slice(5, 7))) {
      const oh = await onHand(CTG);
      const lines = [I['KF-COOKIE'], I['KF-TOAST']].filter((id) => oh[id]).map((id) => {
        const per = id === I['KF-COOKIE'] ? 48 : 36;
        const counted = Math.max(0, Math.round(oh[id] - vary(12 * F, 0.6)));
        return { itemId: id, entries: [{ unitId: U.carton, qty: String(Math.floor(counted / per)) }, { unitId: U.packet, qty: String(counted % per) }] };
      });
      const c = await post('store', '/v1/inventory/counts', { date: wd, warehouseId: CTG, shortageAs: 'loss', notes: 'Month-end stock count', lines });
      await post('md', `/v1/inventory/counts/${c.id}/post`);
    }
    // packaging used on the lines, monthly
    if (wi % 4 === 3) await doc('store', { docType: 'issue', purpose: 'consumption', date: addDays(w, 6) > today ? w : addDays(w, 6), warehouseId: RM, notes: 'Packaging used on the lines', lines: [{ itemId: I['KF-FILM'], unitId: U.roll, qty: q(vary(9 * F, 0.2), 0) }, { itemId: I['KF-CARTON'], unitId: U.pcs, qty: q(vary(1400 * F, 0.1), 0) }] });
    if (wi % 6 === 5) await doc('store', { docType: 'receipt', date: w, warehouseId: RM, partyName: 'Jamuna Packaging Ltd', reference: `JPL-${ymd(w)}`, lines: [{ itemId: I['KF-FILM'], unitId: U.roll, qty: String(30 * F), rate: '6250' }, { itemId: I['KF-CARTON'], unitId: U.pcs, qty: String(5000 * F), rate: '39' }] });
  }
  // older toast stock at the depots passed its date: one expired batch written off at Sylhet
  const sylOld = (await expiredLots(SYL, today)).filter((l) => l.itemId === I['KF-TOAST'] || l.itemId === I['KF-COOKIE']);
  if (sylOld.length) await doc('store', { docType: 'issue', purpose: 'damage', date: today, warehouseId: SYL, notes: 'Expired stock found during the count', lines: sylOld.map((l) => ({ itemId: l.itemId, unitId: U.packet, qty: l.qtyLeft, lotId: l.id })) });
  // Sylhet's count is still a draft, waiting for head office
  for (const [wh, date, post_] of [[SYL, today, false]]) {
    const oh = await onHand(wh);
    const lines = [I['KF-COOKIE'], I['KF-TOAST']].filter((id) => oh[id]).map((id) => {
      const counted = Math.max(0, Math.round(oh[id] - vary(12, 0.6)));
      return { itemId: id, entries: [{ unitId: U.carton, qty: String(Math.floor(counted / (id === I['KF-COOKIE'] ? 48 : 36))) }, { unitId: U.packet, qty: String(counted % (id === I['KF-COOKIE'] ? 48 : 36)) }] };
    });
    if (!lines.length) continue;
    const c = await post('store', '/v1/inventory/counts', { date: date > today ? today : date, warehouseId: wh, shortageAs: 'loss', notes: 'Month-end stock count', lines });
    if (post_) await post('md', `/v1/inventory/counts/${c.id}/post`);
  }
  // loose ends a client will recognise
  await doc('store', { docType: 'receipt', date: today, warehouseId: RM, partyName: 'Bengal Flour Mills Ltd', reference: 'DC-PENDING-QC', notes: 'Waiting for QC moisture test before posting', post: false,
    lines: [{ itemId: I['KF-FLOUR'], unitId: U.bag, qty: '600', rate: '2760' }] });
  const wrong = await doc('store', { docType: 'issue', purpose: 'sale', date: '2026-11-12', warehouseId: CTG, partyName: 'Port City Distributors', reference: 'DO-WRONG', lines: [{ itemId: I['KF-TOAST'], unitId: U.carton, qty: '5', price: '3060' }] }).catch(() => null);
  if (wrong) { await post('md', `/v1/inventory/documents/${wrong.id}/cancel`, { reason: "Entered against the wrong distributor; re-issued to Cox's Bazar Food House" }); invDocs.delete(wrong.id); }
}

step('Inventory: Kashful Pharma - batches, expiry, serial numbers, pharmacy requests');
let MED; let base;
{
  const CMS = loc['KPHO-CMS'], MRP = loc['MRP-SH'], UTR = loc['UTR-SH'];
  MED = [
    // code, purchase unit, per base, cost per base, price per base, weekly use per shop (base)
    ['PH-KAFEN', 'box', 200, 0.9, 1.2, 18000], ['PH-GASTROL', 'box', 100, 4.2, 6, 9000], ['PH-ZITRO', 'box', 30, 32, 40, 1500], ['PH-LUKAST', 'box', 30, 13, 16, 4200],
    ['PH-FEXIL', 'box', 50, 7, 9, 5000], ['PH-TRIAXON', 'vial', 1, 165, 210, 300], ['PH-INSULIN', 'vial', 1, 380, 480, 120], ['PH-ORS', 'box', 20, 5, 6, 3000], ['PH-SYRUP', 'bottle', 1, 28, 35, 700],
  ];
  base = { 'PH-KAFEN': 'pcs', 'PH-GASTROL': 'pcs', 'PH-ZITRO': 'pcs', 'PH-LUKAST': 'pcs', 'PH-FEXIL': 'pcs', 'PH-TRIAXON': 'vial', 'PH-INSULIN': 'vial', 'PH-ORS': 'sachet', 'PH-SYRUP': 'bottle' };
  const grnLines = (d, mult) => MED.map(([code, pu, per, cost, , use]) => {
    const n = Math.ceil((use * 2 * 2 * mult) / per);
    const exp = addDays(d, 400 + Math.floor(rnd() * 300));
    return { itemId: I[code], unitId: U[pu], qty: String(n), rate: money(cost * per), batchNo: `${code.slice(3, 6)}${ymd(d)}${Math.floor(rnd() * 90 + 10)}`, expiryDate: exp, mfgDate: addDays(d, -60) };
  });
  await doc('md', { docType: 'opening', date: '2026-07-01', warehouseId: CMS, lines: grnLines('2026-07-01', 1.5) });
  for (const wh of [MRP, UTR]) await doc('md', { docType: 'opening', date: '2026-07-01', warehouseId: wh, lines: MED.map(([code, , , cost, , use]) => ({ itemId: I[code], unitId: U[base[code]], qty: String(use * 2), rate: money(cost), batchNo: `${code.slice(3, 6)}OPEN`, expiryDate: '2027-08-31' })) });
  await doc('md', { docType: 'opening', date: '2026-07-01', warehouseId: CMS, lines: [{ itemId: I['PH-MASK'], unitId: U.box, qty: '120', rate: '250' }] });
  const serials = Array.from({ length: 12 }, (_, i) => `GS24A${String(5801 + i)}`);
  await doc('md', { docType: 'receipt', date: '2026-07-08', warehouseId: CMS, partyName: 'Healthcare Devices BD', reference: 'HDB/INV/0457', lines: [{ itemId: I['PH-GLUCO'], unitId: U.pcs, qty: '12', rate: '1450', serials }] });
  for (const [wh, s] of [[MRP, 1.5], [UTR, 2]]) {
    await call('md', 'PUT', `/v1/inventory/stock/stores/${wh}/items`, { items: MED.map(([code, , , , , use]) => ({ itemId: I[code], reorderLevel: String(Math.round(use * s * 0.8)), reorderQty: String(Math.round(use * s * 1.5)), binLocation: `Shelf ${code.slice(3, 4)}` })) });
  }
  const sendT = async (wh, date, req, lines, who = 'md') => doc(who, { docType: 'transfer', date, warehouseId: CMS, toWarehouseId: wh, requestId: req?.id ?? null, reference: `PH-CH-${ymd(date)}-${wh === MRP ? 'M' : 'U'}`, lines });
  for (const [wi, w] of WEEKS.entries()) {
    if (wi % 2 === 1) await doc('md', { docType: 'receipt', date: w, warehouseId: CMS, partyName: wi % 4 === 1 ? 'Sunrise Pharma Distributors' : 'MedLine Wholesale', reference: `PH-INV-${ymd(w)}`, lines: grnLines(w, 1.9) });
    // short-dated insulin bought at a discount; it expires before it can be sent out
    if (w === '2026-11-22') await doc('md', { docType: 'receipt', date: '2026-11-25', warehouseId: CMS, partyName: 'Sunrise Pharma Distributors', reference: 'SPD-CLEAR-1125', notes: 'Clearance lot, expires 30 Nov', lines: [{ itemId: I['PH-INSULIN'], unitId: U.vial, qty: '60', rate: '300', batchNo: 'INS2311', expiryDate: '2026-11-30' }] });
    for (const [wh, s, who] of [[MRP, 1.5, 'pharm'], [UTR, 2, 'md']]) {
      const rd = addDays(w, 1);
      if (rd > today) continue;
      const lines = MED.map(([code, , , , , use]) => ({ itemId: I[code], unitId: U[base[code] === 'pcs' ? 'strip' : base[code]], qty: String(Math.max(1, Math.round((use * s * vary(1, 0.15)) / (base[code] === 'pcs' ? (code === 'PH-ZITRO' ? 6 : 10) : 1)))) }));
      const req = await post(who, '/v1/inventory/requests', { date: rd, neededBy: addDays(rd, 1), warehouseId: wh, fromWarehouseId: CMS, notes: 'Weekly indent', lines });
      if (wi === 9 && wh === UTR) {
        await post('md', `/v1/inventory/requests/${req.id}/reject`, { note: 'Duplicate of the indent sent on Monday - already dispatched' });
        continue;
      }
      const td = addDays(w, 2);
      if (td > today) continue;
      // the store sends what it has; on the last week insulin is out of stock, so the request stays open
      const t = await sendT(wh, td, req, lines.filter((l) => !(wi === WEEKS.length - 1 && l.itemId === I['PH-INSULIN'])));
      const rcv = addDays(td, 1);
      if (rcv > today) continue;
      if (wh === MRP && wi === 6) {
        await post('pharm', `/v1/inventory/documents/${t.id}/receive`, { date: rcv, lines: t.lines.map((l) => ({ lineId: l.id, qty: l.itemId === I['PH-SYRUP'] ? String(Number(l.qty) - 3) : l.qty })), note: '3 bottles of syrup broken in the van' });
      } else {
        await post(wh === MRP ? 'pharm' : 'md', `/v1/inventory/documents/${t.id}/receive`, { date: rcv });
      }
    }
    // Green Life Clinic buys on account once a month, from the central store
    for (let i = 0; i < 7; i++) {
      const cd = addDays(w, i);
      if (cd.endsWith('-06') && cd <= today) {
        await doc('md', { docType: 'issue', purpose: 'sale', date: cd, warehouseId: CMS, partyName: 'Green Life Clinic', reference: `GLC-${cd.slice(0, 7)}`, notes: 'Monthly supply against PO', lines: [
          { itemId: I['PH-KAFEN'], unitId: U.box, qty: String(Math.round(vary(140, 0.15))), price: '228' }, { itemId: I['PH-TRIAXON'], unitId: U.vial, qty: String(Math.round(vary(300, 0.15))), price: '195' },
          { itemId: I['PH-GASTROL'], unitId: U.box, qty: String(Math.round(vary(55, 0.2))), price: '560' }, { itemId: I['PH-ORS'], unitId: U.box, qty: String(Math.round(vary(90, 0.2))), price: '112' }] });
      }
    }
    // the week's counter sales
    const sd = addDays(w, 6);
    if (sd <= today) {
      for (const [wh, s, who] of [[MRP, 1.5, 'pharm'], [UTR, 2, 'md']]) {
        const lines = [];
        for (const [code, , , , price, use] of MED) {
          const n = Math.min(Math.round(use * s * vary(0.98, 0.06)), Math.floor(await usable(wh, I[code], sd)));
          if (n > 0) lines.push({ itemId: I[code], unitId: U[base[code]], qty: String(n), price: money(price) });
        }
        await doc(who, { docType: 'issue', purpose: 'sale', date: sd, warehouseId: wh, partyName: 'Walk-in customers', reference: `POS-Z-${ymd(sd)}`, notes: 'Daily Z-reports for the week', lines });
      }
      // monthly shelf counts: Mirpur in September (by its manager), Uttara in November
      const turn = addDays(w, 6).slice(5, 7) !== w.slice(5, 7);
      for (const [wh, month, who] of [[MRP, '09', 'pharm'], [UTR, '11', 'md']]) {
        if (turn && w.slice(5, 7) === month) await shelfCount(wh, sd, who, true);
      }
    }
  }
  // glucose meters: some to the pharmacies, two sold to named patients
  const tg = await sendT(MRP, '2026-08-10', null, [{ itemId: I['PH-GLUCO'], unitId: U.pcs, qty: '4', serials: serials.slice(0, 4) }]);
  await post('pharm', `/v1/inventory/documents/${tg.id}/receive`, { date: '2026-08-11' });
  const tu = await sendT(UTR, '2026-08-10', null, [{ itemId: I['PH-GLUCO'], unitId: U.pcs, qty: '3', serials: serials.slice(4, 7) }]);
  await post('md', `/v1/inventory/documents/${tu.id}/receive`, { date: '2026-08-12' });
  await doc('pharm', { docType: 'issue', purpose: 'sale', date: '2026-08-21', warehouseId: MRP, partyName: 'Abdul Karim (Mirpur 2)', reference: 'POS-88112', lines: [{ itemId: I['PH-GLUCO'], unitId: U.pcs, qty: '1', price: '1990', serials: [serials[0]] }] });
  await doc('pharm', { docType: 'issue', purpose: 'sale', date: '2026-10-09', warehouseId: MRP, partyName: 'Shirin Akter (Pallabi)', reference: 'POS-90466', lines: [{ itemId: I['PH-GLUCO'], unitId: U.pcs, qty: '1', price: '1990', serials: [serials[2]] }] });
  await doc('md', { docType: 'issue', purpose: 'sale', date: '2026-11-02', warehouseId: UTR, partyName: 'Rafiqul Islam (Sector 4)', reference: 'POS-51208', lines: [{ itemId: I['PH-GLUCO'], unitId: U.pcs, qty: '1', price: '1990', serials: [serials[5]] }] });
  // the insulin batch that expired on 30 November goes back to the supplier; the shops destroy theirs
  for (const [wh, purpose, who, note] of [[CMS, 'return', 'md', 'Expired insulin returned to Sunrise Pharma Distributors for credit'], [UTR, 'damage', 'md', 'Expired insulin destroyed (cold-chain register signed)'], [MRP, 'damage', 'pharm', 'Expired insulin destroyed (cold-chain register signed)']]) {
    const old = (await expiredLots(wh, today)).filter((l) => l.itemId === I['PH-INSULIN']);
    if (old.length) await doc(who, { docType: 'issue', purpose, date: '2026-12-01', warehouseId: wh, partyName: purpose === 'return' ? 'Sunrise Pharma Distributors' : null, notes: note, lines: old.map((l) => ({ itemId: l.itemId, unitId: U.vial, qty: l.qtyLeft, lotId: l.id })) });
  }
  // Mirpur's December count is a draft
  await shelfCount(MRP, today, 'pharm', false);
}
async function shelfCount(wh, date, who, post_) {
  {
    const oh = await onHand(wh);
    const lines = MED.filter(([code]) => oh[I[code]]).map(([code]) => {
      const counted = Math.max(0, Math.round(oh[I[code]] - (rnd() < 0.4 ? Math.round(vary(6, 0.5)) : 0)));
      const per = base[code] === 'pcs' ? (code === 'PH-ZITRO' ? 6 : 10) : 0;
      return { itemId: I[code], entries: per ? [{ unitId: U.strip, qty: String(Math.floor(counted / per)) }, { unitId: U.pcs, qty: String(counted % per) }] : [{ unitId: U[base[code]], qty: String(counted) }] };
    });
    const c = await post(who, '/v1/inventory/counts', { date, warehouseId: wh, shortageAs: 'loss', notes: 'Monthly shelf count', lines });
    if (post_) await post(who, `/v1/inventory/counts/${c.id}/post`);
  }
}

step('Inventory: Kashful Hospitality - kitchens, recipes, cellar, bar register');
{
  const GS = loc['GUL-ST'], GK = loc['GUL-KT'], BC = loc['BAN-CL'], BB = loc['BAN-BAR'], BK = loc['BAN-KT'];
  const price = { 'HS-BIRYANI': '450', 'HS-TEHARI': '380', 'HS-GRILL': '520', 'HS-SODA': '60', 'HS-WATER': '40', 'HS-WPEG': '650', 'HS-VPEG': '550', 'HS-BEER': '700', 'HS-DELIVERY': '80' };
  await call('md', 'PUT', `/v1/inventory/stock/stores/${GS}/items`, { items: [
    { itemId: I['HS-RICE'], reorderLevel: '100', reorderQty: '200', binLocation: 'Dry rack 1' }, { itemId: I['HS-OIL'], reorderLevel: '40', reorderQty: '60' }, { itemId: I['HS-SODA'], reorderLevel: '240', reorderQty: '480' }] });
  await call('bar', 'PUT', `/v1/inventory/stock/stores/${BB}/items`, { items: [
    { itemId: I['HS-WHISKY'], reorderLevel: '9', reorderQty: '9', binLocation: 'Back bar, top shelf' }, { itemId: I['HS-VODKA'], reorderLevel: '6', reorderQty: '9', binLocation: 'Back bar, top shelf' }, { itemId: I['HS-BEER'], reorderLevel: '96', reorderQty: '192', binLocation: 'Chiller 2' }] });
  for (const [wi, w] of WEEKS.entries()) {
    for (const [ST, KT, s, who] of [[GS, GK, 2.8, 'md'], [BC, BK, 1.2, 'bar']]) {
      const plan = { 'HS-BIRYANI': Math.round(vary(290 * s, 0.12)), 'HS-TEHARI': Math.round(vary(210 * s, 0.12)), 'HS-GRILL': Math.round(vary(170 * s, 0.12)) };
      const want = {};
      for (const [dish, n] of Object.entries(plan)) for (const [it, x] of Object.entries(need(dish, n))) want[it] = (want[it] ?? 0) + x;
      // dry goods and drinks to the store, fresh meat straight to the kitchen
      const dry = ['HS-RICE', 'HS-OIL', 'HS-GHEE', 'HS-SPICE', 'HS-ONION'];
      const cost = { 'HS-RICE': 165, 'HS-OIL': 185, 'HS-GHEE': 1450, 'HS-SPICE': 900, 'HS-ONION': 75, 'HS-CHICKEN': 290, 'HS-BEEF': 780 };
      await doc(who, { docType: 'receipt', date: w, warehouseId: ST, partyName: 'Golden Grain Rice Agency', reference: `GGR-${ymd(w)}`, lines: [
        ...dry.map((it) => ({ itemId: I[it], unitId: U[it === 'HS-OIL' ? 'l' : 'kg'], qty: q(want[it] * 1.15, 1), rate: String(cost[it]) })),
        { itemId: I['HS-SODA'], unitId: U.carton, qty: String(Math.round(16 * s + 2)), rate: '1080' }, { itemId: I['HS-WATER'], unitId: U.carton, qty: String(Math.round(20 * s + 2)), rate: '360' }] });
      await doc(who, { docType: 'receipt', date: w, warehouseId: KT, partyName: 'Kawran Bazar Fresh Supplies', reference: `KBF-${ymd(w)}`, lines: ['HS-CHICKEN', 'HS-BEEF'].map((it) => ({ itemId: I[it], unitId: U.kg, qty: q(want[it] * 1.06, 1), rate: String(cost[it]) })) });
      // the kitchen asks the store; the store sends it the same morning
      const indent = [
        ...dry.map((it) => ({ itemId: I[it], unitId: U[it === 'HS-OIL' ? 'l' : 'kg'], qty: q(want[it] * 1.08, 1) })),
        { itemId: I['HS-SODA'], unitId: U.can, qty: String(Math.round(380 * s)) }, { itemId: I['HS-WATER'], unitId: U.bottle, qty: String(Math.round(460 * s)) }];
      const req = await post(who, '/v1/inventory/requests', { date: w, warehouseId: KT, fromWarehouseId: ST, notes: 'Kitchen indent for the week', lines: indent });
      await doc(who, { docType: 'transfer', date: w, warehouseId: ST, toWarehouseId: KT, requestId: req.id, lines: indent });
      // sales, recorded twice a week from the POS
      for (const [part, day] of [[0.45, 3], [0.55, 6]]) {
        const sd = addDays(w, day);
        if (sd > today) continue;
        const lines = Object.entries(plan).map(([dish, n]) => ({ itemId: I[dish], unitId: U.plate, qty: String(Math.round(n * part)), price: price[dish] }));
        lines.push({ itemId: I['HS-SODA'], unitId: U.can, qty: String(Math.round(360 * s * part)), price: price['HS-SODA'] }, { itemId: I['HS-WATER'], unitId: U.bottle, qty: String(Math.round(440 * s * part)), price: price['HS-WATER'] });
        await doc(who, { docType: 'issue', purpose: 'sale', date: sd, warehouseId: KT, partyName: 'Restaurant POS', reference: `POS-${KT === GK ? 'GUL' : 'BAN'}-${ymd(sd)}`, lines });
      }
      // weekly kitchen count: what is left over is counted, the difference is booked as used
      const cd = addDays(w, 6);
      if (cd <= today && (KT === GK || wi % 2 === 1)) {
        const oh = await onHand(KT);
        const lines = ['HS-RICE', 'HS-CHICKEN', 'HS-BEEF', 'HS-OIL', 'HS-ONION'].filter((it) => oh[I[it]] > 0).map((it) => ({
          itemId: I[it], entries: [{ unitId: U[it === 'HS-OIL' ? 'l' : 'kg'], qty: q(oh[I[it]] * (['HS-CHICKEN', 'HS-BEEF'].includes(it) ? vary(0.35, 0.2) : vary(0.8, 0.08)), 2) }] }));
        if (lines.length) {
          const c = await post(who, '/v1/inventory/counts', { date: cd, warehouseId: KT, shortageAs: 'consumption', notes: 'Sunday night kitchen count', lines });
          if (!(wi === WEEKS.length - 1)) await post(who === 'bar' ? 'bar' : 'md', `/v1/inventory/counts/${c.id}/post`);
        }
      }
    }
    // the cellar buys by the case every other week and sends bottles to the bar weekly
    if (wi % 2 === 0) {
      await doc('bar', { docType: 'receipt', date: w, warehouseId: BC, partyName: 'Bonded Spirits Supply', reference: `BOND-${ymd(w)}`, notes: 'Bonded warehouse release, duty paid', lines: [
        { itemId: I['HS-WHISKY'], unitId: U.case, qty: wi % 4 === 0 ? '4' : '3', rate: '30600' }, { itemId: I['HS-VODKA'], unitId: U.case, qty: wi % 4 === 0 ? '3' : '2', rate: '22800' }, { itemId: I['HS-BEER'], unitId: U.carton, qty: '28', rate: '7200' }] });
    }
    await doc('bar', { docType: 'transfer', date: w, warehouseId: BC, toWarehouseId: BB, notes: 'Weekly bar issue', lines: [
      { itemId: I['HS-WHISKY'], unitId: U.bottle, qty: String(Math.round(vary(19, 0.05))) }, { itemId: I['HS-VODKA'], unitId: U.bottle, qty: String(Math.round(vary(12, 0.05))) }, { itemId: I['HS-BEER'], unitId: U.can, qty: String(Math.round(vary(330, 0.03))) }] });
    const sd = addDays(w, 6);
    if (sd <= today) {
      const oh = await onHand(BB);
      const wp = Math.min(Math.round(vary(470, 0.06)), Math.floor(((oh[I['HS-WHISKY']] ?? 0) - 0.5) / 0.03));
      const vp = Math.min(Math.round(vary(300, 0.06)), Math.floor(((oh[I['HS-VODKA']] ?? 0) - 0.4) / 0.03));
      const beer = Math.min(Math.round(vary(335, 0.04)), (oh[I['HS-BEER']] ?? 0) - 10);
      await doc('bar', { docType: 'issue', purpose: 'sale', date: sd, warehouseId: BB, partyName: 'Bar POS', reference: `POS-BAR-${ymd(sd)}`, lines: [
        { itemId: I['HS-WPEG'], unitId: U.pcs, qty: String(wp), price: price['HS-WPEG'] }, { itemId: I['HS-VPEG'], unitId: U.pcs, qty: String(vp), price: price['HS-VPEG'] }, { itemId: I['HS-BEER'], unitId: U.can, qty: String(beer), price: price['HS-BEER'] }] });
      // daily register: bottles counted in case + bottle + ml; pegs poured but not rung up are booked as sales
      const left = await onHand(BB);
      const entry = (l, short) => {
        const ml = Math.max(0, Math.round((l - short) * 1000));
        const bottles = Math.floor(ml / 750);
        return [{ unitId: U.case, qty: String(Math.floor(bottles / 12)) }, { unitId: U.bottle, qty: String(bottles % 12) }, { unitId: U.ml, qty: String(ml % 750) }];
      };
      const c = await post('bar', '/v1/inventory/counts', { date: sd, warehouseId: BB, shortageAs: 'sale', notes: 'Bar stock register', lines: [
        { itemId: I['HS-WHISKY'], entries: entry(left[I['HS-WHISKY']] ?? 0, 0.03 * Math.round(vary(3, 0.6))) },
        { itemId: I['HS-VODKA'], entries: entry(left[I['HS-VODKA']] ?? 0, 0.03 * Math.round(vary(2, 0.6))) },
        { itemId: I['HS-BEER'], entries: [{ unitId: U.can, qty: String(Math.max(0, (left[I['HS-BEER']] ?? 0) - (rnd() < 0.3 ? 1 : 0))) }] }] });
      if (wi !== WEEKS.length - 1) await post('bar', `/v1/inventory/counts/${c.id}/post`);
    }
  }
  // a request the store refused, and one the bar cancelled itself
  const r1 = await post('md', '/v1/inventory/requests', { date: addDays(today, -2), warehouseId: GK, fromWarehouseId: GS, notes: 'Extra ghee for the wedding order', lines: [{ itemId: I['HS-GHEE'], unitId: U.kg, qty: '25' }] });
  await post('md', `/v1/inventory/requests/${r1.id}/reject`, { note: 'Wedding order moved to January; use the weekly indent' });
  const r2 = await post('bar', '/v1/inventory/requests', { date: addDays(today, -1), warehouseId: BB, fromWarehouseId: BC, notes: 'Beer for the cricket screening', lines: [{ itemId: I['HS-BEER'], unitId: U.carton, qty: '6' }] });
  await post('bar', `/v1/inventory/requests/${r2.id}/cancel`, {});
  // stock left with the closed Khulna depot was never counted: nothing to do there
}
await call('md', 'PATCH', '/v1/inventory/settings', { businessType: 'manufacturing' });

/* ------------------------------------------------------------------ 6. accounting entries */
const entries = []; // collected, then posted in date order so numbers follow the calendar
const J = (k, who, date, journalType, memo, lines, extra = {}) => entries.push({ kind: 'journal', k, who, date, body: { journalType, memo, lines, ...extra } });
const V = (k, who, date, branch, body) => entries.push({ kind: 'voucher', k, who, date, body: { branchId: br[branch], ...body } });
const line = (k, code) => (typeof code === 'object' ? code : { accountId: typeof code === 'string' && code.length <= 7 ? acc[k][code] : code });
const dr = (k, code, amount, branch, extra = {}) => ({ ...line(k, code), debit: money(amount), ...(branch ? { branchId: br[branch] } : {}), ...extra });
const cr = (k, code, amount, branch, extra = {}) => ({ ...line(k, code), credit: money(amount), ...(branch ? { branchId: br[branch] } : {}), ...extra });
const vline = (k, code, amount, description, extra = {}) => ({ ...line(k, code), amount: money(amount), ...(description ? { description } : {}), ...extra });


// Stock documents booked themselves (stock journals, SJ). The books add what Inventory doesn't know:
// supplier bills against goods received, sales invoices and takings against what went out, and payments.
const stores = await get('md', '/v1/inventory/warehouses');
const branchCode = Object.fromEntries(Object.entries(br).map(([c, id]) => [id, c]));
const storeBranch = Object.fromEntries(stores.map((w) => [w.id, branchCode[w.branchId]]));
const companyOf = Object.fromEntries(BRANCHES.map(([c, code]) => [code, c]));
const stockDocs = [...invDocs.values()].filter((d) => d.status === 'posted');
const docsFor = (k, docType, purpose) => stockDocs.filter((d) => companyOf[storeBranch[d.warehouseId]] === k && d.docType === docType && (!purpose || d.purpose === purpose));
const takings = (d) => d.lines.reduce((t, l) => t + Number(l.qty) * Number(l.price ?? 0), 0);
/** Opening stock per branch: Inventory booked it against opening balance equity, the opening entry clears that. */
const openingStock = (k) => {
  const out = {};
  for (const d of docsFor(k, 'opening')) out[storeBranch[d.warehouseId]] = (out[storeBranch[d.warehouseId]] ?? 0) + Number(d.valueIn);
  return out;
};
const stockLines = (k, b) => (openingStock(k)[b] ? [dr(k, '3900', openingStock(k)[b], b, { description: 'Opening stock (see stock count)' })] : []);
/** A supplier's bill arrives three days after the goods; the last few days' bills are still awaited (GRNI). */
const billDate = (d) => addDays(d.date, 3);
const monthOf = (iso) => Number(iso.slice(5, 7));

step('Accounting: Kashful Foods (factory, depots, branch-wise numbering)');
{
  const k = 'foods';
  const debt = (b) => debtors.foods.filter((d) => d.branch === b);
  const sup = creditors.foods;
  // opening balances on 1 July, branch by branch; head office capital funds the others (inter-branch)
  const op = [
    dr(k, '1110', 180000, 'KFHO'), dr(k, '1121', 14250000, 'KFHO'), dr(k, '1122', 2400000, 'KFHO'), dr(k, '1210', 6500000, 'KFHO'), cr(k, '1220', 1850000, 'KFHO'),
    dr(k, '1170', 620000, 'KFHO'), dr(k, '1150', 350000, 'KFHO'), cr(k, '2210', 15000000, 'KFHO'), cr(k, '2120', 410000, 'KFHO'), cr(k, '3100', 40000000, 'KFHO'),
    dr(k, '1110', 85000, 'GZP'), dr(k, '1210', 52000000, 'GZP'), cr(k, '1220', 11400000, 'GZP'), ...stockLines(k, 'GZP'),
    ...debt('GZP').map((d, i) => dr(k, d.ref, [1150000, 820000, 640000, 340000][i], 'GZP')),
    ...sup.slice(0, 5).map((s, i) => cr(k, s.ref, [1480000, 760000, 520000, 310000, 190000][i], 'GZP')),
    dr(k, '1110', 140000, 'CTG'), dr(k, '1121', 450000, 'CTG'), ...stockLines(k, 'CTG'), dr(k, '1210', 2300000, 'CTG'), cr(k, '1220', 480000, 'CTG'),
    ...debt('CTG').map((d, i) => dr(k, d.ref, [690000, 480000, 250000][i], 'CTG')),
    dr(k, '1110', 95000, 'SYL'), dr(k, '1121', 320000, 'SYL'), ...stockLines(k, 'SYL'), dr(k, '1210', 1900000, 'SYL'), cr(k, '1220', 390000, 'SYL'),
    ...debt('SYL').map((d, i) => dr(k, d.ref, [540000, 320000][i], 'SYL')),
  ];
  const net = op.reduce((s, l) => s + Number(l.debit ?? 0) - Number(l.credit ?? 0), 0);
  op.push(cr(k, '3200', net, 'KFHO', { description: 'Retained earnings brought forward' }));
  J(k, 'cfo', '2026-07-01', 'opening', 'Opening balances as at 1 July 2026 (audited FY 2025-26)', op, { branchId: br.KFHO, reference: 'FY26 audited accounts' });

  const banked = { CTG: [], SYL: [] }; // money reaching the depots' collection accounts, swept to head office
  let lastSweep = '2026-06-30';
  const vat = {}; // month -> { out, in }
  for (const m of [7, 8, 9, 10, 11, 12]) vat[m] = { out: 0, in: 0 };
  // sales invoices for what the stores delivered (delivery orders); distributors pay by cheque the week after
  for (const d of docsFor(k, 'issue', 'sale')) {
    const b = storeBranch[d.warehouseId];
    const who = b === 'CTG' ? 'ctg' : 'cfo';
    const net = Math.round(takings(d));
    if (!net) continue;
    const tax = Math.round(net * 0.15);
    const m = monthOf(d.date);
    vat[m].out += tax;
    const debtor = debtors.foods.find((x) => x.name === d.partyName);
    if (!debtor) {
      // cash from small shops at the depot gate, banked the next day
      V(k, who, d.date, b, { kind: 'receipt', mode: 'cash', date: d.date, cashAccountId: acc[k]['1110'], reference: d.reference, narration: `Cash sales to retail shops (${d.number})`, lines: [vline(k, '4100', net), vline(k, '2120', tax, 'VAT 15%')] });
      const dd = addDays(d.date, 1);
      const dep = r100((net + tax) * (b === 'SYL' ? 0.65 : 0.7));
      if (dd <= today) { J(k, who, dd, 'contra', `Cash deposited to bank (${b === 'CTG' ? 'Agrabad' : 'Zindabazar'} branch)`, [dr(k, '1121', dep), cr(k, '1110', dep)], { branchId: br[b], reference: `DS-${ymd(dd)}` }); banked[b].push({ date: dd, amount: dep }); }
      continue;
    }
    J(k, who, d.date, 'sales', `Sales to ${debtor.name} - ${d.number}`, [dr(k, debtor.ref, net + tax), cr(k, '4100', net, null, { costCenterId: cc.DIST }), cr(k, '2120', tax)], { branchId: br[b], reference: `SI-${++inv} / ${d.reference}` });
    const paid = r100((net + tax) * vary(0.96, 0.03));
    const pd = addDays(d.date, 7);
    if (pd > today) continue;
    if (b === 'GZP') {
      // Dhaka distributors pay at head office: the bank sits at head office, the customer at the factory
      J(k, 'cfo', pd, 'receipt', `Cheque received from ${debtor.name}`, [dr(k, '1121', paid, 'KFHO'), cr(k, debtor.ref, paid, 'GZP')], { branchId: br.KFHO, reference: chq() });
    } else {
      const disc = rnd() < 0.3 ? r10(paid * 0.01) : 0;
      banked[b].push({ date: pd, amount: paid - disc });
      V(k, who, pd, b, { kind: 'receipt', mode: 'bank', date: pd, cashAccountId: acc[k]['1121'], reference: chq(), narration: `Collection from ${debtor.name}`,
        lines: [vline(k, debtor.ref, paid, `Against ${d.number}`)], ...(disc ? { discountAccountId: acc[k]['5280'], discountAmount: money(disc) } : {}) });
    }
  }
  // supplier bills for goods received at the factory (Dr goods received not invoiced), paid by head office
  const vatRate = { 'Bengal Flour Mills Ltd': 0, 'Padma Sugar Refinery': 0.05, 'Meghdoot Edible Oil': 0.05, 'Sonali Dairy Ingredients': 0.05, 'Jamuna Packaging Ltd': 0.075 };
  for (const d of docsFor(k, 'receipt')) {
    const s = sup.find((x) => x.name === d.partyName);
    const bd = billDate(d);
    if (!s || bd > today) continue;
    const net = Number(d.valueIn);
    const tax = Math.round(net * (vatRate[s.name] ?? 0));
    J(k, 'cfo', bd, 'purchase', `Bill from ${s.name} against ${d.number}`, [dr(k, '2145', net, 'GZP', { description: `Goods received on ${d.number}` }), ...(tax ? [dr(k, '1160', tax, 'GZP', { description: 'Input VAT' })] : []), cr(k, s.ref, net + tax, 'GZP')],
      { branchId: br.GZP, reference: `${s.name.split(' ')[0].toUpperCase()}/INV/${ymd(bd)}` });
    vat[monthOf(bd)].in += tax;
    // paid by head office the week after, net of a prompt-payment discount now and then
    const pay = addDays(bd, 9);
    if (pay > today) continue;
    const disc = rnd() < 0.25 ? r10((net + tax) * 0.01) : 0;
    J(k, 'cfo', pay, 'payment', `Payment to ${s.name}`, [dr(k, s.ref, net + tax, 'GZP'), cr(k, '1121', net + tax - disc, 'KFHO'), ...(disc ? [cr(k, '4400', disc, 'GZP', { description: 'Prompt payment discount' })] : [])], { branchId: br.KFHO, reference: chq() });
  }
  for (const w of WEEKS) {
    for (const b of ['CTG', 'SYL']) {
      // delivery van fuel and tolls
      const fd = addDays(w, 4);
      if (fd <= today) V(k, b === 'CTG' ? 'ctg' : 'cfo', fd, b, { kind: 'payment', mode: 'cash', date: fd, cashAccountId: acc[k]['1110'], narration: 'Delivery van fuel, tolls and labour',
        lines: [vline(k, '5260', r100(vary(b === 'CTG' ? 32000 : 24000)), 'Fuel and tolls', { costCenterId: cc.DIST }), vline(k, '5260', r100(vary(6000)), 'Loading labour', { costCenterId: cc.DIST })] });
    }
    // factory petty cash
    const pc = addDays(w, 2);
    if (pc <= today) V(k, 'cfo', pc, 'GZP', { kind: 'payment', mode: 'cash', date: pc, cashAccountId: acc[k]['1110'], narration: 'Factory petty cash',
      lines: [vline(k, '5250', r100(vary(9000, 0.4)), 'Tea, cleaning and stationery'), vline(k, '5230', r100(vary(4500, 0.4)), 'Generator diesel', { costCenterId: cc.BREAD })] });
  }
  for (const [y, m] of MONTHS) {
    const end = monthEnd(y, m);
    const closed = end <= today;
    const d = (day) => `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const label = `${MONTH_NAME(m)} ${y}`;
    if (d(2) <= today) {
      J(k, 'cfo', d(2), 'contra', `Petty cash float to the factory - ${label}`, [dr(k, '1110', 60000, 'GZP'), cr(k, '1121', 60000, 'KFHO')], { branchId: br.KFHO, reference: chq() });
      V(k, 'cfo', d(3), 'KFHO', { kind: 'payment', mode: 'bank', date: d(3), cashAccountId: acc[k]['1121'], reference: chq(), narration: `Head office rent - ${label}`, lines: [vline(k, '5220', 350000, 'Tejgaon office, 4th floor')] });
      V(k, 'ctg', d(4), 'CTG', { kind: 'payment', mode: 'cash', date: d(4), cashAccountId: acc[k]['1110'], narration: `Depot rent - ${label}`, lines: [vline(k, '5220', 85000, 'Pahartali warehouse')] });
      V(k, 'cfo', d(4), 'SYL', { kind: 'payment', mode: 'cash', date: d(4), cashAccountId: acc[k]['1110'], narration: `Depot rent - ${label}`, lines: [vline(k, '5220', 60000, 'Shibganj warehouse')] });
    }
    if (d(10) <= today) {
      const interest = Math.round((15000000 - (m - 7) * 312500) * 0.11 / 12);
      V(k, 'cfo', d(10), 'KFHO', { kind: 'payment', mode: 'bank', date: d(10), cashAccountId: acc[k]['1121'], reference: `LOAN-EMI-${m}`, narration: `Term loan instalment - ${label}`,
        lines: [vline(k, '2210', 312500, 'Principal'), vline(k, '5300', interest, 'Interest @ 11%')] });
      // gas and electricity at the factory, by production line
      J(k, 'cfo', d(12), 'payment', `Factory gas & electricity - ${label}`, [
        dr(k, '5230', r100(vary(390000, 0.08)), 'GZP', { costCenterId: cc.BREAD, description: 'Ovens - bread line' }),
        dr(k, '5230', r100(vary(260000, 0.08)), 'GZP', { costCenterId: cc.BISC, description: 'Ovens - biscuit line' }),
        dr(k, '5230', r100(vary(95000, 0.08)), 'GZP', { costCenterId: cc.CAKE, description: 'Cake line and cold room' }),
      ], { branchId: br.KFHO, reference: chq() });
      { const last = entries.at(-1); const tot = last.body.lines.reduce((s, l) => s + Number(l.debit), 0); last.body.lines.push(cr(k, '1121', tot, 'KFHO')); }
      V(k, 'cfo', d(12), 'KFHO', { kind: 'payment', mode: 'bank', date: d(12), cashAccountId: acc[k]['1121'], reference: chq(), narration: `Advertising - ${label}`,
        lines: [vline(k, '5260', r100(vary(180000)), 'Facebook & YouTube campaign'), vline(k, '5260', 75000, 'Billboard, Mohakhali flyover')] });
      for (const b of ['CTG', 'SYL']) V(k, b === 'CTG' ? 'ctg' : 'cfo', d(11), b, { kind: 'payment', mode: 'cash', date: d(11), cashAccountId: acc[k]['1110'], narration: `Electricity bill - ${label}`, lines: [vline(k, '5230', r100(vary(b === 'CTG' ? 21000 : 16000)))] });
    }
    // VAT return for the previous month, paid on the 15th
    const pm = m - 1;
    if (d(15) <= today && vat[pm]) {
      const { out, in: inp } = vat[pm];
      J(k, 'cfo', d(15), 'general', `VAT return (Mushak 9.1) - ${MONTH_NAME(pm)} ${y}`, [dr(k, '2120', out), cr(k, '1160', inp), cr(k, '1121', out - inp)], { branchId: br.KFHO, reference: `M9.1-${y}${String(pm).padStart(2, '0')}` });
    }
    // fund sweep: depot collection accounts to head office
    for (const day of [5, 20]) {
      if (d(day) > today) continue;
      const since = (b) => banked[b].filter((x) => x.date > lastSweep && x.date < d(day)).reduce((s, x) => s + x.amount, 0);
      const ctg = down100(since('CTG') * 0.85); const syl = down100(since('SYL') * 0.85);
      lastSweep = addDays(d(day), -1);
      if (ctg + syl) J(k, 'cfo', d(day), 'contra', `Fund sweep from depot collection accounts - ${label}`, nonZero([dr(k, '1121', ctg + syl, 'KFHO'), cr(k, '1121', ctg, 'CTG'), cr(k, '1121', syl, 'SYL')]), { branchId: br.KFHO, reference: `SWEEP-${y}${m}-${day}` });
    }
    // the depots pay rent, fuel and power in cash: a withdrawal from their own account each month
    if (d(1) <= today) for (const [b, amt] of [['CTG', 180000], ['SYL', 140000]]) {
      J(k, b === 'CTG' ? 'ctg' : 'cfo', d(1), 'contra', `Cash withdrawn for depot expenses - ${label}`, [dr(k, '1110', amt), cr(k, '1121', amt)], { branchId: br[b], reference: chq() });
    }
    if (!closed) continue;
    // payroll: one bank transfer from the payroll account, each branch carries its own salaries
    J(k, 'cfo', end, 'payment', `Salaries & wages - ${label}`, [
      dr(k, '5210', 980000, 'KFHO', { description: 'Head office staff (34)' }),
      dr(k, '5210', r100(vary(1850000, 0.04)), 'GZP', { description: 'Factory workers & supervisors (126)', costCenterId: cc.BREAD }),
      dr(k, '5210', 420000, 'CTG', { description: 'Depot staff & drivers (18)', costCenterId: cc.DIST }),
      dr(k, '5210', 310000, 'SYL', { description: 'Depot staff & drivers (13)', costCenterId: cc.DIST }),
    ], { branchId: br.KFHO, reference: `PAYROLL-${y}${String(m).padStart(2, '0')}` });
    { const last = entries.at(-1); const tot = last.body.lines.reduce((s, l) => s + Number(l.debit), 0); last.body.lines.push(cr(k, '1122', tot, 'KFHO')); }
    J(k, 'cfo', end, 'contra', `Payroll account funded - ${label}`, [dr(k, '1122', 3600000), cr(k, '1121', 3600000)], { branchId: br.KFHO, reference: chq() });
    // stock transfers to the depots and the cost of what was sold are booked by Inventory as they happen
    J(k, 'cfo', end, 'adjustment', `Depreciation - ${label}`, [
      dr(k, '5240', 410000, 'GZP', { description: 'Plant & machinery 10% p.a.' }), cr(k, '1220', 410000, 'GZP'),
      dr(k, '5240', 45000, 'KFHO', { description: 'Office equipment & vehicles' }), cr(k, '1220', 45000, 'KFHO'),
      dr(k, '5240', 19000, 'CTG'), cr(k, '1220', 19000, 'CTG'), dr(k, '5240', 15500, 'SYL'), cr(k, '1220', 15500, 'SYL'),
    ], { branchId: br.KFHO, reference: `DEP-${m}` });
    { const fee = r10(vary(6800, 0.3)); J(k, 'cfo', end, 'general', `Bank charges & excise duty - ${label}`, [dr(k, '5270', fee), cr(k, '1121', fee)], { branchId: br.KFHO }); }
  }
  // a new tunnel oven, half paid on delivery
  J(k, 'cfo', '2026-09-12', 'purchase', 'Tunnel oven, 18 m (biscuit line) - Prime Bakery Machinery', [dr(k, '1210', 4850000, null, { costCenterId: cc.BISC }), cr(k, sup[5].ref, 4850000)], { branchId: br.GZP, reference: 'PBM/INV/2291' });
  J(k, 'cfo', '2026-09-20', 'payment', 'Tunnel oven - 50% on delivery', [dr(k, sup[5].ref, 2425000, 'GZP'), cr(k, '1121', 2425000, 'KFHO')], { branchId: br.KFHO, reference: chq() });
  J(k, 'cfo', '2026-11-18', 'payment', 'Tunnel oven - balance after commissioning', [dr(k, sup[5].ref, 2425000, 'GZP'), cr(k, '1121', 2425000, 'KFHO')], { branchId: br.KFHO, reference: chq() });
  // packaging bought for cash at the factory, and an advance income tax deposit
  V(k, 'cfo', '2026-10-06', 'KFHO', { kind: 'payment', mode: 'bank', date: '2026-10-06', cashAccountId: acc[k]['1121'], reference: 'TR-CHALLAN-6611', narration: 'Advance income tax - 1st instalment FY 2026-27', lines: [vline(k, '1170', 750000)] });
  // a duplicate rent payment, reversed (see below)
  entries.push({ kind: 'voucher', k, who: 'cfo', date: '2026-09-05', tag: 'dup-rent', body: { branchId: br.SYL, kind: 'payment', mode: 'cash', date: '2026-09-05', cashAccountId: acc[k]['1110'], narration: 'Depot rent - September 2026', lines: [vline(k, '5220', 60000, 'Shibganj warehouse')] } });
}

step('Accounting: Kashful Pharma (retail cash, cards, mobile wallet, one series)');
{
  const k = 'pharma';
  const sup = creditors.pharma;
  const clinic = debtors.pharma[0];
  J(k, 'cfo', '2026-07-01', 'opening', 'Opening balances as at 1 July 2026', [
    dr(k, '1110', 65000, 'KPHO'), dr(k, '1121', 5600000, 'KPHO'), ...stockLines(k, 'KPHO'), dr(k, '1210', 2600000, 'KPHO'), cr(k, '1220', 540000, 'KPHO'),
    dr(k, debtors.pharma[0].ref, 185000, 'KPHO'), dr(k, debtors.pharma[1].ref, 96000, 'KPHO'),
    cr(k, sup[0].ref, 1240000, 'KPHO'), cr(k, sup[1].ref, 610000, 'KPHO'), cr(k, '3100', 10000000, 'KPHO'),
    dr(k, '1110', 140000, 'MRP'), ...stockLines(k, 'MRP'), dr(k, '1210', 1100000, 'MRP'), cr(k, '1220', 210000, 'MRP'), dr(k, '1150', 360000, 'MRP', { description: 'Shop rent deposit' }),
    dr(k, '1110', 52000, 'UTR'), dr(k, '1121', 250000, 'UTR'), ...stockLines(k, 'UTR'), dr(k, '1210', 1250000, 'UTR'), cr(k, '1220', 240000, 'UTR'), dr(k, '1150', 495000, 'UTR', { description: 'Shop rent deposit' }),
  ], { branchId: br.KPHO, reference: 'FY26 audited accounts' });
  { const last = entries.at(-1); const net = last.body.lines.reduce((s, l) => s + Number(l.debit ?? 0) - Number(l.credit ?? 0), 0); last.body.lines.push(cr(k, '3200', net, 'KPHO')); }
  // the old balances are settled in July
  V(k, 'cfo', '2026-07-09', 'KPHO', { kind: 'payment', mode: 'bank', date: '2026-07-09', cashAccountId: acc[k]['1121'], reference: chq(), narration: `Payment to ${sup[0].name} - June bills`, lines: [vline(k, sup[0].ref, 1240000)] });
  V(k, 'cfo', '2026-07-16', 'KPHO', { kind: 'payment', mode: 'bank', date: '2026-07-16', cashAccountId: acc[k]['1121'], reference: chq(), narration: `Payment to ${sup[1].name} - June bills`, lines: [vline(k, sup[1].ref, 610000)] });
  V(k, 'cfo', '2026-07-12', 'KPHO', { kind: 'receipt', mode: 'bank', date: '2026-07-12', cashAccountId: acc[k]['1121'], reference: chq(), narration: `Payment from ${debtors.pharma[0].name} - June supply`, lines: [vline(k, debtors.pharma[0].ref, 185000)] });
  V(k, 'cfo', '2026-07-20', 'KPHO', { kind: 'receipt', mode: 'bank', date: '2026-07-20', cashAccountId: acc[k]['1121'], reference: chq(), narration: `Payment from ${debtors.pharma[1].name}`, lines: [vline(k, debtors.pharma[1].ref, 96000)] });

  const sales = {}; // branch-month -> takings
  const banked = { MRP: [], UTR: [] }; // money reaching each shop's collection account, swept to head office
  for (const d of docsFor(k, 'issue', 'sale')) {
    const b = storeBranch[d.warehouseId];
    const total = Math.round(takings(d));
    if (!total) continue;
    if (d.partyName === clinic.name) {
      // the clinic buys on account against a monthly PO and pays on the 25th
      J(k, 'cfo', d.date, 'sales', `Medicines supplied to ${clinic.name} - ${d.number}`, [dr(k, clinic.ref, total), cr(k, '4100', total)], { branchId: br[b], reference: d.reference });
      const pd = addDays(d.date, 19);
      if (pd <= today) V(k, 'cfo', pd, b, { kind: 'receipt', mode: 'bank', date: pd, cashAccountId: acc[k]['1121'], reference: chq(), narration: `Payment from ${clinic.name}`, lines: [vline(k, clinic.ref, total, `Against ${d.number}`)] });
      continue;
    }
    if (d.partyName !== 'Walk-in customers') {
      // a named patient paying cash at the counter (glucose meters)
      V(k, 'cfo', d.date, b, { kind: 'receipt', mode: 'cash', date: d.date, cashAccountId: acc[k]['1110'], reference: d.reference, narration: `${d.partyName} - ${d.number}`, lines: [vline(k, '4100', total)] });
      continue;
    }
    const date = d.date;
    const cash = r100(total * vary(0.55, 0.05)); const card = r100(total * 0.25); const wallet = total - cash - card;
    const fee = Math.round(card * 0.015);
    V(k, 'cfo', date, b, { kind: 'receipt', mode: 'cash', date, cashAccountId: acc[k]['1110'], reference: d.reference, narration: `Counter sales (cash) - ${d.number}`, lines: [vline(k, '4100', cash)] });
    V(k, 'cfo', date, b, { kind: 'receipt', mode: 'bank', date, cashAccountId: acc[k]['1121'], reference: `POS-${b}-${ymd(date)}`, narration: `Card sales settlement - ${d.number}`,
      lines: [vline(k, '4100', card)], discountAccountId: acc[k]['5270'], discountAmount: money(fee) });
    V(k, 'cfo', date, b, { kind: 'receipt', mode: 'bank', date, cashAccountId: acc[k]['1123'], reference: `MW-${b}-${ymd(date)}`, narration: `Mobile wallet sales - ${d.number}`, lines: [vline(k, '4100', wallet)] });
    sales[`${b}-${monthOf(date)}`] = (sales[`${b}-${monthOf(date)}`] ?? 0) + total;
    banked[b].push({ date, amount: card - fee });
    const dd = addDays(date, 1);
    const dep = r100(cash * (b === 'MRP' ? 0.85 : 0.95));
    if (dd <= today) { J(k, 'cfo', dd, 'contra', 'Cash deposited to bank', [dr(k, '1121', dep), cr(k, '1110', dep)], { branchId: br[b], reference: `DS-${b}-${ymd(dd)}` }); banked[b].push({ date: dd, amount: dep }); }
  }
  // supplier bills for what the central store received, paid by head office the week after
  for (const d of docsFor(k, 'receipt')) {
    const s = sup.find((x) => x.name === d.partyName);
    const bd = billDate(d);
    if (!s || bd > today) continue;
    const net = Number(d.valueIn);
    const b = storeBranch[d.warehouseId];
    J(k, 'cfo', bd, 'purchase', `Bill from ${s.name} against ${d.number}`, [dr(k, '2145', net, b, { description: `Goods received on ${d.number}` }), cr(k, s.ref, net, b)], { branchId: br[b], reference: d.reference });
    const pay = addDays(bd, 8);
    if (pay <= today) V(k, 'cfo', pay, b, { kind: 'payment', mode: 'bank', date: pay, cashAccountId: acc[k]['1121'], reference: chq(), narration: `Payment to ${s.name}`, lines: [vline(k, s.ref, net, `Against ${d.reference}`)] });
  }
  // goods sent back to a supplier: a debit note against their account
  for (const d of docsFor(k, 'issue', 'return')) {
    const s = sup.find((x) => x.name === d.partyName);
    const amt = Number(d.valueOut);
    if (!s || !amt) continue;
    J(k, 'cfo', d.date, 'general', `Debit note to ${s.name} - ${d.number}`, [dr(k, s.ref, amt), cr(k, '2145', amt, null, { description: `Goods returned on ${d.number}` })], { branchId: br[storeBranch[d.warehouseId]], reference: `DN-${ymd(d.date)}` });
  }
  let lastSweep = '2026-06-30';
  for (const [y, m] of MONTHS) {
    const end = monthEnd(y, m);
    const d = (day) => `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const label = `${MONTH_NAME(m)} ${y}`;
    if (d(5) <= today) {
      V(k, 'cfo', d(5), 'MRP', { kind: 'payment', mode: 'cash', date: d(5), cashAccountId: acc[k]['1110'], narration: `Shop rent - ${label}`, lines: [vline(k, '5220', 120000)] });
      V(k, 'cfo', d(5), 'UTR', { kind: 'payment', mode: 'bank', date: d(5), cashAccountId: acc[k]['1121'], reference: chq(), narration: `Shop rent - ${label}`, lines: [vline(k, '5220', 165000)] });
    }
    for (const day of [5, 20]) {
      if (d(day) > today) continue;
      // what the shops banked since the last sweep, less a float
      const since = (b) => banked[b].filter((x) => x.date > lastSweep && x.date < d(day)).reduce((s, x) => s + x.amount, 0);
      const a = down100(since('MRP') * 0.95); const b2 = down100(since('UTR') * 0.92);
      lastSweep = addDays(d(day), -1);
      if (a + b2) J(k, 'cfo', d(day), 'contra', `Fund sweep from pharmacy collection accounts - ${label}`, nonZero([dr(k, '1121', a + b2, 'KPHO'), cr(k, '1121', a, 'MRP'), cr(k, '1121', b2, 'UTR')]), { branchId: br.KPHO, reference: `SWEEP-${y}${m}-${day}` });
    }
    if (d(12) <= today) for (const b of ['MRP', 'UTR']) V(k, 'cfo', d(12), b, { kind: 'payment', mode: 'cash', date: d(12), cashAccountId: acc[k]['1110'], narration: `Electricity & internet - ${label}`, lines: [vline(k, '5230', r100(vary(b === 'MRP' ? 14000 : 17500))), vline(k, '5250', 1500, 'Internet')] });
    if (end > today) continue;
    J(k, 'cfo', end, 'payment', `Salaries - ${label}`, [
      dr(k, '5210', 260000, 'KPHO', { description: 'Office & central store (9)' }), dr(k, '5210', 185000, 'MRP', { description: 'Pharmacists & sales (6)' }), dr(k, '5210', 215000, 'UTR', { description: 'Pharmacists & sales (7)' }),
      cr(k, '1121', 660000, 'KPHO'),
    ], { branchId: br.KPHO, reference: `PAYROLL-${y}${String(m).padStart(2, '0')}` });
    // medicines sent to the shops and the cost of what they sold are booked by Inventory as they happen
    { const a = r100((sales[`MRP-${m}`] ?? 0) * 0.19); const b2 = r100((sales[`UTR-${m}`] ?? 0) * 0.19);
      J(k, 'cfo', end, 'contra', `Mobile wallet withdrawn to bank - ${label}`, [dr(k, '1121', a + b2, 'KPHO'), cr(k, '1123', a, 'MRP'), cr(k, '1123', b2, 'UTR')], { branchId: br.KPHO }); }
  }
}

step('Accounting: Kashful Hospitality (restaurant, lounge & bar, prepaid licence)');
{
  const k = 'hosp';
  const sup = creditors.hosp;
  J(k, 'cfo', '2026-07-01', 'opening', 'Opening balances as at 1 July 2026', [
    dr(k, '1121', 7800000, 'KHHO'), dr(k, '1210', 3400000, 'KHHO'), cr(k, '3100', 25000000, 'KHHO'), cr(k, '2210', 8000000, 'KHHO'),
    dr(k, '1110', 250000, 'GUL'), ...stockLines(k, 'GUL'), dr(k, '1210', 14500000, 'GUL'), cr(k, '1220', 2900000, 'GUL'), dr(k, '1150', 1350000, 'GUL', { description: 'Premises security deposit' }),
    dr(k, '1110', 200000, 'BAN'), ...stockLines(k, 'BAN'), dr(k, '1210', 18800000, 'BAN'), cr(k, '1220', 3100000, 'BAN'), dr(k, '1150', 1800000, 'BAN', { description: 'Premises security deposit' }),
    cr(k, sup[0].ref, 185000, 'GUL'), cr(k, sup[2].ref, 1260000, 'BAN'),
  ], { branchId: br.KHHO, reference: 'FY26 audited accounts' });
  { const last = entries.at(-1); const net = last.body.lines.reduce((s, l) => s + Number(l.debit ?? 0) - Number(l.credit ?? 0), 0); last.body.lines.push(cr(k, '3200', net, 'KHHO')); }
  J(k, 'cfo', '2026-07-07', 'payment', `Payment to ${sup[0].name} - June bills`, [dr(k, sup[0].ref, 185000, 'GUL'), cr(k, '1121', 185000, 'KHHO')], { branchId: br.KHHO, reference: chq() });
  J(k, 'cfo', '2026-07-14', 'payment', `Payment to ${sup[2].name} - June release`, [dr(k, sup[2].ref, 1260000, 'BAN'), cr(k, '1121', 1260000, 'KHHO')], { branchId: br.KHHO, reference: chq() });

  const banked = { GUL: [], BAN: [] }; const wallets = { GUL: [], BAN: [] };
  const vatOf = { GUL: 0.1, BAN: 0.15 };
  // takings from the restaurant and bar POS, split by how guests paid; VAT on top
  for (const d of docsFor(k, 'issue', 'sale')) {
    const b = storeBranch[d.warehouseId];
    const net = Math.round(takings(d));
    if (!net) continue;
    const bar = d.partyName === 'Bar POS';
    const centre = bar ? cc.BAR : cc.DINE;
    const rate = vatOf[b];
    const cashNet = r100(net * vary(0.35, 0.05)); const cardNet = r100(net * 0.5); const walletNet = net - cashNet - cardNet;
    let cashIn = 0;
    for (const [mode, account, part, label] of [['cash', '1110', cashNet, 'cash'], ['bank', '1121', cardNet, 'card'], ['bank', '1123', walletNet, 'mobile wallet']]) {
      const tax = Math.round(part * rate);
      const fee = label === 'card' ? Math.round((part + tax) * 0.0175) : 0;
      V(k, 'cfo', d.date, b, { kind: 'receipt', mode, date: d.date, cashAccountId: acc[k][account], costCenterId: centre, narration: `${d.partyName} takings (${label}) - ${d.number}`, ...(mode === 'bank' ? { reference: `${label === 'card' ? 'POS' : 'MW'}-${b}-${ymd(d.date)}${bar ? '-BAR' : ''}` } : { reference: d.reference }),
        lines: [vline(k, '4100', part), vline(k, '2120', tax, `VAT ${rate * 100}%`)], ...(fee ? { discountAccountId: acc[k]['5270'], discountAmount: money(fee) } : {}) });
      if (label === 'card') banked[b].push({ date: d.date, amount: part + tax - fee });
      if (label === 'mobile wallet') wallets[b].push({ date: d.date, amount: part + tax });
      if (label === 'cash') cashIn = part + tax;
    }
    // Gulshan keeps more cash back for the fresh market
    const dd = addDays(d.date, 1);
    const dep = r100(cashIn * (b === 'GUL' ? 0.3 : 0.7));
    if (dd <= today) { J(k, 'cfo', dd, 'contra', 'Cash deposited to bank', [dr(k, '1121', dep), cr(k, '1110', dep)], { branchId: br[b], reference: `DS-${b}-${ymd(dd)}${bar ? '-BAR' : ''}` }); banked[b].push({ date: dd, amount: dep }); }
  }
  // supplier bills for goods received at the stores, kitchens and cellar; paid from head office
  for (const d of docsFor(k, 'receipt')) {
    const s = sup.find((x) => x.name === d.partyName);
    const bd = billDate(d);
    if (!s || bd > today) continue;
    const net = Number(d.valueIn);
    const b = storeBranch[d.warehouseId];
    J(k, 'cfo', bd, 'purchase', `Bill from ${s.name} against ${d.number}`, [dr(k, '2145', net, b, { description: `Goods received on ${d.number}` }), cr(k, s.ref, net, b)], { branchId: br[b], reference: d.reference });
    const pay = addDays(bd, s === sup[2] ? 12 : 7);
    if (pay <= today) J(k, 'cfo', pay, 'payment', `Payment to ${s.name}`, [dr(k, s.ref, net, b), cr(k, '1121', net, 'KHHO')], { branchId: br.KHHO, reference: chq() });
  }
  for (const w of WEEKS) {
    for (const b of ['GUL', 'BAN']) {
      // vegetables, fish and dairy from the market, paid in cash and used the same day
      const md = addDays(w, 1);
      if (md <= today) V(k, 'cfo', md, b, { kind: 'payment', mode: 'cash', date: md, cashAccountId: acc[k]['1110'], narration: 'Kawran Bazar - vegetables, fish & dairy', costCenterId: cc.DINE,
        lines: [vline(k, '5101', r100(vary(b === 'GUL' ? 95000 : 42000)), 'Vegetables & herbs'), vline(k, '5101', r100(vary(b === 'GUL' ? 70000 : 31000)), 'Fish & dairy')] });
    }
  }
  // bar licence for the year, paid in August and spread over twelve months
  V(k, 'cfo', '2026-08-03', 'BAN', { kind: 'payment', mode: 'bank', date: '2026-08-03', cashAccountId: acc[k]['1121'], reference: chq(), narration: 'Bar licence renewal FY 2026-27 (Department of Narcotics Control)', lines: [vline(k, '1150', 840000, 'Prepaid licence fee')] });
  // a corporate event on account, collected later
  J(k, 'cfo', '2026-10-22', 'sales', 'Annual dinner - Delta Tech Ltd (180 guests)', [dr(k, debtors.hosp[0].ref, 594000), cr(k, '4300', 540000, null, { costCenterId: cc.EVENT }), cr(k, '2120', 54000)], { branchId: br.GUL, reference: 'EVT-2026-014' });
  V(k, 'cfo', '2026-11-15', 'GUL', { kind: 'receipt', mode: 'bank', date: '2026-11-15', cashAccountId: acc[k]['1121'], reference: chq(), narration: 'Delta Tech Ltd - annual dinner', lines: [vline(k, debtors.hosp[0].ref, 594000)] });
  let lastSweep = '2026-06-30';
  for (const [y, m] of MONTHS) {
    const end = monthEnd(y, m);
    const d = (day) => `${y}-${String(m).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    const label = `${MONTH_NAME(m)} ${y}`;
    if (d(5) <= today) {
      J(k, 'cfo', d(5), 'payment', `Premises rent - ${label}`, [dr(k, '5220', 450000, 'GUL'), dr(k, '5220', 600000, 'BAN'), cr(k, '1121', 1050000, 'KHHO')], { branchId: br.KHHO, reference: chq() });
      V(k, 'cfo', d(10), 'KHHO', { kind: 'payment', mode: 'bank', date: d(10), cashAccountId: acc[k]['1121'], reference: `LOAN-EMI-${m}`, narration: `Term loan instalment - ${label}`, lines: [vline(k, '2210', 166700, 'Principal'), vline(k, '5300', Math.round((8000000 - (m - 7) * 166700) * 0.115 / 12), 'Interest @ 11.5%')] });
    }
    if (d(20) <= today) {
      const since = (list) => list.filter((x) => x.date > lastSweep && x.date < d(20)).reduce((s, x) => s + x.amount, 0);
      const g = down100(since(banked.GUL) * 0.9); const n = down100(since(banked.BAN) * 0.85); const gw = down100(since(wallets.GUL) * 0.95); const nw = down100(since(wallets.BAN) * 0.95);
      lastSweep = addDays(d(20), -1);
      J(k, 'cfo', d(20), 'contra', `Fund sweep from outlet accounts and wallets - ${label}`, [
        dr(k, '1121', g + n + gw + nw, 'KHHO'), cr(k, '1121', g, 'GUL'), cr(k, '1121', n, 'BAN'), cr(k, '1123', gw, 'GUL', { description: 'Mobile wallet withdrawal' }), cr(k, '1123', nw, 'BAN', { description: 'Mobile wallet withdrawal' })],
      { branchId: br.KHHO, reference: `SWEEP-${y}${m}` });
    }
    if (d(14) <= today) for (const b of ['GUL', 'BAN']) V(k, 'cfo', d(14), b, { kind: 'payment', mode: 'cash', date: d(14), cashAccountId: acc[k]['1110'], narration: `Gas & electricity - ${label}`, lines: [vline(k, '5230', r100(vary(b === 'GUL' ? 118000 : 142000)))] });
    if (end > today) continue;
    J(k, 'cfo', end, 'payment', `Salaries & service charge - ${label}`, [
      dr(k, '5210', 310000, 'KHHO'), dr(k, '5210', r100(vary(720000, 0.03)), 'GUL', { costCenterId: cc.DINE }), dr(k, '5210', r100(vary(860000, 0.03)), 'BAN', { costCenterId: cc.BAR }),
    ], { branchId: br.KHHO, reference: `PAYROLL-${y}${String(m).padStart(2, '0')}` });
    { const last = entries.at(-1); const tot = last.body.lines.reduce((s, l) => s + Number(l.debit), 0); last.body.lines.push(cr(k, '1121', tot, 'KHHO')); }
    // food and drink cost is booked by Inventory as the kitchens and the bar use stock
    if (m >= 8) J(k, 'cfo', end, 'adjustment', `Bar licence - ${label} share`, [dr(k, '5250', 70000), cr(k, '1150', 70000)], { branchId: br.BAN, reference: 'LIC-AMORT' });
    J(k, 'cfo', end, 'adjustment', `Depreciation - ${label}`, [dr(k, '5240', 121000, 'GUL'), cr(k, '1220', 121000, 'GUL'), dr(k, '5240', 157000, 'BAN'), cr(k, '1220', 157000, 'BAN'), dr(k, '5240', 28000, 'KHHO'), cr(k, '1220', 28000, 'KHHO')], { branchId: br.KHHO, reference: `DEP-${m}` });
  }
}

entries.sort((a, b) => a.date.localeCompare(b.date));
console.log(`  posting ${entries.length} entries in date order…`);
const posted = {};
for (const e of entries) {
  const bookId = book[e.k].id;
  const r = e.kind === 'voucher'
    ? await post(e.who, '/v1/accounting/vouchers', { bookId, ...e.body })
    : await post(e.who, '/v1/accounting/journals', { bookId, date: e.date, post: true, ...e.body });
  if (r.status !== 'posted') throw new Error(`not posted: ${e.body.memo ?? e.body.narration} -> ${r.status}`);
  if (e.tag) posted[e.tag] = r;
}

step('Accounting: reversal, drafts, approvals, closed months');
// the duplicate rent is reversed with a note
await post('cfo', `/v1/accounting/journals/${posted['dup-rent'].id}/reverse`, { date: '2026-09-07', memo: 'Reversal: September rent entered twice (see CP of 4 Sep)' });
// drafts waiting for someone
await post('cfo', '/v1/accounting/journals', { bookId: book.foods.id, branchId: br.KFHO, date: today, journalType: 'general', memo: 'Year-end bonus provision - draft, waiting for board approval', post: false,
  lines: [dr('foods', '5210', 1850000, 'KFHO'), cr('foods', '2140', 1850000, 'KFHO')] });
await post('ctg', '/v1/accounting/journals', { bookId: book.foods.id, branchId: br.CTG, date: today, journalType: 'payment', memo: 'Forklift repair - quotation received, amount to confirm', post: false,
  lines: [dr('foods', '5250', 38500), cr('foods', '1110', 35000)] });
await post('bar', '/v1/accounting/journals', { bookId: book.hosp.id, branchId: br.BAN, date: today, journalType: 'payment', memo: 'New Year\'s Eve DJ & sound system - advance (prepared by bar manager)', post: false,
  lines: [dr('hosp', '1150', 120000), cr('hosp', '1121', 120000)] });

// branch spending over 3 lakh needs the CFO's approval
const outside = [br.GZP, br.CTG, br.SYL, br.MRP, br.UTR, br.GUL, br.BAN];
await post('md', '/v1/iam/workflows', {
  code: 'branch-large-spend', name: 'Branch entries over 3,00,000', documentType: 'accounting.journal',
  condition: { amount: { $gt: 300000 }, branch_id: { $in: outside } },
  steps: [{ name: 'CFO approval', approverType: 'user', approverRef: PEOPLE.cfo.id }],
});
const pend = async (date, memo, amount, debit) => {
  const j = await post('ctg', '/v1/accounting/journals', { bookId: book.foods.id, branchId: br.CTG, date, journalType: 'payment', memo, post: true,
    lines: [dr('foods', debit, amount), cr('foods', '1121', amount)], reference: chq() });
  if (j.status !== 'pending_approval') throw new Error(`expected approval for ${memo}, got ${j.status}`);
  return j;
};
const approved = await pend('2026-11-20', 'Advance to Chattogram transport contractor (Q3 deliveries)', 650000, '1150');
await post('cfo', `/v1/iam/approvals/${approved.approvalRequestId}/decision`, { decision: 'approve', comment: 'OK - contract signed on 18 Nov' });
const refused = await pend('2026-12-03', 'Depot staff picnic, Patenga', 520000, '5250');
await post('cfo', `/v1/iam/approvals/${refused.approvalRequestId}/decision`, { decision: 'reject', comment: 'Too high. Re-submit within 2.5 lakh.' });
await pend(addDays(today, -1), 'Delivery van repair & four new tyres (Dhaka Metro-Ta 21-4410)', 385000, '5260');

/* ------------------------------------------------------------------ point of sale */
step('Point of sale: registers at the pharmacies, the restaurant, the bar and the depot; today\'s shifts');
await assign('pharm', 'sales_manager', 'location', loc['MRP-SH']);
await assign('bar', 'sales_manager', 'branch', br.BAN);
// prices per sales unit (a strip, a plate, a peg, a carton) and VAT; medicines are sold at MRP without VAT
const PRICES = [
  ['PH-KAFEN', 12], ['PH-GASTROL', 70], ['PH-ZITRO', 210], ['PH-LUKAST', 160], ['PH-FEXIL', 90], ['PH-TRIAXON', 190], ['PH-INSULIN', 450], ['PH-ORS', 6], ['PH-SYRUP', 35], ['PH-MASK', 5],
  ['HS-BIRYANI', 380, 'REST10'], ['HS-TEHARI', 280, 'REST10'], ['HS-GRILL', 420, 'REST10'], ['HS-SODA', 60, 'REST10'], ['HS-WATER', 30, 'REST10'], ['HS-DELIVERY', 60, 'REST10'],
  ['HS-WPEG', 650, 'SD-LIQ'], ['HS-VPEG', 550, 'SD-LIQ'], ['HS-BEER', 450, 'SD-LIQ'],
  ['KF-BREAD', 70], ['KF-COOKIE', 5280, 'STD15'], ['KF-TOAST', 2160, 'STD15'], ['KF-CAKE', 650, 'STD15'],
];
for (const [code, salePrice, vatCode] of PRICES) await call('md', 'PATCH', `/v1/inventory/items/${I[code]}`, { salePrice, vatCode: vatCode ?? null });
// sold in sizes: one product, a stock line per size (scan one, the stock checker shows the others)
await item('PH-GLOVE', { name: 'Examination gloves (latex), pair', categoryId: C.surgical, baseUnitId: 'pcs', tracking: 'none', hasExpiry: false, salePrice: 15, variantOptions: [{ name: 'Size', values: ['S', 'M', 'L'] }] });
const gloves = Object.fromEntries((await post('md', `/v1/inventory/items/${I['PH-GLOVE']}/variants`, {
  variants: [{ values: { Size: 'S' }, barcode: '8941200700011' }, { values: { Size: 'M' }, barcode: '8941200700028' }, { values: { Size: 'L' }, barcode: '8941200700035', salePrice: 18 }],
})).map((v) => [v.variantLabel, v.id]));
await doc('pharm', { docType: 'receipt', date: today, warehouseId: loc['MRP-SH'], partyName: 'Square Pharmaceuticals', reference: `GL-${ymd(today)}`,
  lines: [{ itemId: gloves.S, unitId: U.pcs, qty: 40, rate: 9 }, { itemId: gloves.M, unitId: U.pcs, qty: 120, rate: 9 }, { itemId: gloves.L, unitId: U.pcs, qty: 6, rate: 11 }] });
await doc('md', { docType: 'receipt', date: today, warehouseId: loc['UTR-SH'], partyName: 'Square Pharmaceuticals', reference: `GL-${ymd(today)}-U`, lines: [{ itemId: gloves.L, unitId: U.pcs, qty: 50, rate: 11 }] });

const methods = (k, extra = []) => [{ code: 'cash', label: 'Cash', kind: 'cash' }, { code: 'card', label: 'Card', kind: 'card', accountId: acc[k]['1121'] }, ...extra];
const wallet = (k) => ({ code: 'bkash', label: 'bKash', kind: 'wallet', accountId: acc[k]['1123'] });
const REG = {};
for (const body of [
  { code: 'MRP1', name: 'Mirpur pharmacy counter', warehouseId: loc['MRP-SH'], categoryIds: [C.medicine, C.device, C.surgical], pricesIncludeVat: true, roundTo: 1, maxDiscountPct: 5,
    paymentMethods: methods('pharma', [wallet('pharma'), { code: 'acc', label: 'Patient account', kind: 'account' }]), cashReasons: [{ label: 'Petty expense', accountId: acc.pharma['5250'] }],
    receiptHeader: 'Kashful Pharma - Mirpur\nSection 10 Roundabout, Mirpur, Dhaka\nBIN 004512379-0201', receiptFooter: 'Medicines are not taken back once the seal is opened.\nGet well soon!' },
  { code: 'UTR1', name: 'Uttara pharmacy counter', warehouseId: loc['UTR-SH'], categoryIds: [C.medicine, C.device, C.surgical], pricesIncludeVat: true, roundTo: 1, maxDiscountPct: 5,
    paymentMethods: methods('pharma', [wallet('pharma')]), receiptHeader: 'Kashful Pharma - Uttara\nSector 7, Uttara, Dhaka' },
  { code: 'GUL1', name: 'Gulshan restaurant', warehouseId: loc['GUL-KT'], categoryIds: [C.menu, C.drinks, C.services], pricesIncludeVat: false, roundTo: 1, serviceChargePct: 5, maxDiscountPct: 10,
    paymentMethods: methods('hosp', [wallet('hosp'), { code: 'acc', label: 'Corporate account', kind: 'account' }]), receiptHeader: 'Kashful Kitchen - Gulshan Avenue\nBIN 004512380-0301', receiptFooter: 'Thank you for dining with us.' },
  { code: 'BAN1', name: 'Banani bar', warehouseId: loc['BAN-BAR'], categoryIds: [C.barMenu, C.bar, C.drinks, C.menu], pricesIncludeVat: false, roundTo: 10, serviceChargePct: 10, maxDiscountPct: 10,
    paymentMethods: methods('hosp', [wallet('hosp')]), cashReasons: [{ label: 'Tips paid to staff', accountId: acc.hosp['5250'] }], receiptHeader: 'Kashful Lounge & Bar - Banani', receiptFooter: 'Please drink responsibly.' },
  { code: 'CTG1', name: 'Chattogram depot counter', warehouseId: loc['CTG-DP'], categoryIds: [C.bakery], pricesIncludeVat: true, roundTo: 0, maxDiscountPct: 3,
    paymentMethods: methods('foods', [{ code: 'acc', label: 'Dealer account', kind: 'account' }]), receiptHeader: 'Kashful Foods - Chattogram depot' },
]) REG[body.code] = await post('md', '/v1/sales/registers', body);

/**
 * A day at a till, sent the way a till sends it (one sync): the shift opens, bills are rung up from
 * what is on the shelf (or in the kitchen), paid in cash, card, bKash or on account; then the drawer is
 * counted and the shift closed, which books one sales journal.
 */
const at = (h, m = 0) => new Date(`${today}T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00+06:00`).toISOString();
async function tillDay(code, { who, float, bills, basket, customers = [], close = true, short = 0, notes = null, after }) {
  const r = REG[code];
  const boot = await get(who, `/v1/sales/registers/${r.id}/bootstrap`);
  const byCode = new Map(boot.catalog.items.map((i) => [i.code, i]));
  const left = new Map(boot.catalog.items.map((i) => [i.id, i.onHand === null ? Infinity : Number(i.onHand)]));
  const rate = new Map(boot.taxCodes.map((t) => [t.code, t.rate]));
  const shiftId = crypto.randomUUID();
  const ops = [{ type: 'open_shift', data: { id: shiftId, registerId: r.id, openingFloat: float, openedAt: at(9), businessDate: today } }];
  for (let b = 0; b < bills; b++) {
    const lines = [];
    for (const [c, want] of basket(b)) {
      const it = byCode.get(c);
      const unit = it?.units.find((u) => u.unitId === (it.salesUnitId ?? it.baseUnitId));
      const qty = unit ? Math.min(want, Math.floor((left.get(it.id) ?? 0) / Number(unit.factor))) : 0;
      if (qty <= 0) continue;
      left.set(it.id, left.get(it.id) - qty * Number(unit.factor));
      lines.push({ it, data: { itemId: it.id, unitId: unit.unitId, qty, price: it.salePrice } });
    }
    if (!lines.length) continue;
    const bill = priceSale(lines.map((l) => ({ qty: String(l.data.qty), price: l.data.price, vatCode: l.it.vatCode, vatRate: l.it.vatCode ? rate.get(l.it.vatCode) : '0' })), {
      pricesIncludeVat: r.pricesIncludeVat, serviceChargePct: r.serviceChargePct, roundTo: r.roundTo,
      serviceVatRate: String(Math.max(0, ...lines.map((l) => Number(l.it.vatCode ? rate.get(l.it.vatCode) : 0)))),
    });
    const customer = customers.length && b % 4 === 3 ? customers[Math.floor(b / 4) % customers.length] : null;
    const how = customer ? 'acc' : b % 3 === 1 ? 'card' : b % 5 === 2 && r.paymentMethods.some((m) => m.code === 'bkash') ? 'bkash' : 'cash';
    // cash is handed over in notes; the till gives change
    const paid = how === 'cash' ? Math.ceil(Number(bill.due) / 50) * 50 : Number(bill.due);
    ops.push({ type: 'sale', data: {
      id: crypto.randomUUID(), registerId: r.id, shiftId, number: `${r.code}-${ymd(today)}-${String(b + 1).padStart(4, '0')}`, soldAt: at(10 + Math.floor((b * 11) / bills), (b * 7) % 60),
      businessDate: today, partyId: customer ? partyByName.get(customer) : null, lines: lines.map((l) => l.data),
      payments: [{ method: how, amount: money(paid), reference: how === 'card' ? `****${4100 + b * 37}` : how === 'bkash' ? `TX${ymd(today)}${b}` : null }],
    } });
  }
  if (r.cashReasons.length) ops.push({ type: 'cash_move', data: { id: crypto.randomUUID(), shiftId, direction: 'out', amount: 350, reason: r.cashReasons[0].label, note: 'Tea and snacks', at: at(16) } });
  const res = await post(who, '/v1/sales/sync', { deviceId: `${r.code}-TILL`, ops });
  const bad = res.results.filter((x) => x.status !== 'done');
  if (bad.length) throw new Error(`${r.code}: ${bad.length} refused, e.g. ${bad[0].error}`);
  if (after) await after(shiftId);
  const failed = await get('md', `/v1/sales/sales?shiftId=${shiftId}&stock=failed`);
  if (failed.total) throw new Error(`${r.code}: stock not taken for ${failed.total} sale(s), e.g. ${failed.rows[0].stockError}`);
  if (close) {
    const x = await get(who, `/v1/sales/shifts/${shiftId}`);
    await post(who, `/v1/sales/shifts/${shiftId}/close`, { countedCash: money(Number(x.report.cash.expected) - short), closedAt: at(22), businessDate: today, notes });
  }
  return shiftId;
}
const some = (list, min) => { const b = list.filter(() => rnd() < 0.45).map(([c, q]) => [c, 1 + Math.floor(rnd() * q)]); return b.length ? b : [min]; };
const meds = [['PH-KAFEN', 3], ['PH-GASTROL', 2], ['PH-ZITRO', 1], ['PH-LUKAST', 1], ['PH-FEXIL', 2], ['PH-ORS', 10], ['PH-SYRUP', 1], ['PH-MASK', 10], ['PH-GLOVE-M', 2], ['PH-GLOVE-S', 1]];
await tillDay('MRP1', { who: 'pharm', float: 2000, bills: 24, customers: ['Green Life Clinic'], basket: () => some(meds, ['PH-KAFEN', 2]),
  // a refund: one strip from the first bill comes back
  after: async (shiftId) => {
    const first = await get('pharm', `/v1/sales/sales/by-number?number=MRP1-${ymd(today)}-0001`);
    const l = first.lines[0];
    const refund = Math.round(Number(l.total) / Number(l.qty));
    const res = await post('pharm', '/v1/sales/sync', { deviceId: 'MRP1-TILL', ops: [{ type: 'sale', data: {
      id: crypto.randomUUID(), registerId: REG.MRP1.id, shiftId, number: `MRP1-${ymd(today)}-R001`, kind: 'return', returnOfId: first.id, soldAt: at(18), businessDate: today,
      lines: [{ itemId: l.itemId, unitId: l.unitId, qty: 1, price: l.price }], payments: [{ method: 'cash', amount: money(refund) }], notes: 'Bought one strip too many',
    } }] });
    if (res.results[0].status !== 'done') throw new Error(`MRP1 refund: ${res.results[0].error}`);
  } });
await tillDay('UTR1', { who: 'md', float: 1500, bills: 14, close: false, basket: () => some(meds, ['PH-ORS', 5]) });
await tillDay('GUL1', { who: 'md', float: 3000, bills: 18, short: 50, notes: '50 short: change given twice at table 7', customers: ['Delta Tech Ltd (events)'],
  basket: () => [...some([['HS-BIRYANI', 3], ['HS-TEHARI', 2], ['HS-GRILL', 2]], ['HS-BIRYANI', 1]), ['HS-SODA', 2], ['HS-WATER', 2]] });
await tillDay('BAN1', { who: 'bar', float: 5000, bills: 16, basket: () => [...some([['HS-WPEG', 3], ['HS-VPEG', 2], ['HS-BEER', 2]], ['HS-BEER', 1]), ['HS-SODA', 1]] });
await tillDay('CTG1', { who: 'md', float: 0, bills: 8, customers: ['Noor Traders (Agrabad)', 'Port City Distributors'], basket: () => some([['KF-COOKIE', 2], ['KF-TOAST', 2], ['KF-BREAD', 24], ['KF-CAKE', 4]], ['KF-BREAD', 12]) });

/* ------------------------------------------------------------------ purchase */
step('Purchase: orders with approval, goods received, bills with landed cost, VDS & TDS, a debit note');
await assign('store', 'receiving_clerk', 'company', co.foods);
await assign('store', 'purchase_officer', 'company', co.foods);
await assign('cfo', 'payables_accountant');
await assign('pharm', 'purchase_officer', 'company', co.pharma);
// big orders at the factory wait for the CFO
await post('md', '/v1/iam/workflows', {
  code: 'large-purchase-order', name: 'Purchase orders over 5 lakh', documentType: 'purchase.order', condition: { amount: { $gt: 500000 } },
  steps: [{ name: 'CFO approval', approverType: 'user', approverRef: PEOPLE.cfo.id }],
});
// who is withheld from: a VAT-registered packaging supplier (all of the VAT, 5% income tax), a C&F agent (services 10%), a transporter (3%)
const sup = (name) => partyByName.get(name);
await call('md', 'PATCH', `/v1/parties/${sup('Jamuna Packaging Ltd')}`, { vatCode: 'STD15', vdsCode: 'VDS-ALL', tdsCode: 'TDS-SUP' });
await call('md', 'PATCH', `/v1/parties/${sup('Bengal Flour Mills Ltd')}`, { tdsCode: 'TDS-SUP' });
const cnf = await post('md', '/v1/parties', { name: 'Karnaphuli C&F Agency', isSupplier: true, supplierGroupId: (await get('md', '/v1/parties/groups')).find((g) => g.code === 'KF-SUPP').id, city: 'Chattogram', creditDays: 15, taxId: '002233445-0103', vatCode: 'STD15', vdsCode: 'VDS-ALL', tdsCode: 'TDS-SVC' });
const truck = await post('md', '/v1/parties', { name: 'Padma Transport Services', isSupplier: true, supplierGroupId: cnf.supplierGroupId, city: 'Gazipur', creditDays: 7, tdsCode: 'TDS-TRANS' });
const pday = (n) => addDays(today, -n);
const wait = async (fn, what) => { for (let i = 0; i < 40; i++) { const v = await fn(); if (v) return v; await new Promise((r) => setTimeout(r, 250)); } throw new Error(`timed out: ${what}`); };
const receive = (who, o, date, reference, lines) => post(who, `/v1/purchase/orders/${o.id}/receive`, { date, warehouseId: o.warehouseId, reference, lines });
const lineOf = (o, code) => o.lines.find((l) => l.itemId === I[code]);

// 1. Foods: flour and sugar for the factory - over 5 lakh, so the CFO approves it; it arrives in two lots
const po1 = await post('store', '/v1/purchase/orders', {
  supplierId: sup('Bengal Flour Mills Ltd'), date: pday(14), expectedDate: pday(7), warehouseId: loc['GZP-RM'], reference: 'REQ-GZP-1207',
  terms: 'Delivery to Gazipur factory gate. Payment 30 days from bill. Bags with torn seals are returned.',
  lines: [{ itemId: I['KF-FLOUR'], unitId: U.bag, qty: 300, rate: 2750 }, { itemId: I['KF-SUGAR'], unitId: U.bag, qty: 60, rate: 6300, discountPct: 2 }],
});
const s1 = await post('store', `/v1/purchase/orders/${po1.id}/submit`);
await post('cfo', `/v1/iam/approvals/${s1.approvalRequestId}/decision`, { decision: 'approve', comment: 'Within the December budget' });
await wait(async () => (await get('store', `/v1/purchase/orders/${po1.id}`)).status === 'open', 'PO approval');
const o1 = await get('store', `/v1/purchase/orders/${po1.id}`);
const grn1 = await receive('store', o1, pday(10), 'BFM-DC-55120', [{ orderLineId: lineOf(o1, 'KF-FLOUR').id, qty: 200 }, { orderLineId: lineOf(o1, 'KF-SUGAR').id, qty: 60 }]);
const grn2 = await receive('store', o1, pday(6), 'BFM-DC-55187', [{ orderLineId: lineOf(o1, 'KF-FLOUR').id, qty: 100 }]);
// 3 bags of the second lot came in wet: sent straight back, nothing billed for them
const back = grn2.lines[0];
await post('store', `/v1/purchase/receipts/${grn2.id}/return`, { date: pday(6), reason: '3 bags wet on arrival', lines: [{ receiptLineId: back.id, qty: 3 }] });
// the mill bills the first lot at 2,780 a bag (a price rise agreed by phone): stock cost is restated
await post('cfo', '/v1/purchase/bills', {
  supplierId: sup('Bengal Flour Mills Ltd'), date: pday(8), supplierInvoiceNo: 'BFM/INV/26-1184', supplierInvoiceDate: pday(9), post: true,
  lines: grn1.lines.map((l) => ({ kind: 'goods', receiptLineId: l.id, qty: l.qty, rate: l.itemId === I['KF-FLOUR'] ? 2780 : l.rate, tdsCode: 'TDS-SUP' })),
});
// transport for both lots, from the transporter's own bill, spread over both receipts by the number of bags
await post('cfo', '/v1/purchase/bills', {
  supplierId: truck.id, date: pday(5), supplierInvoiceNo: 'PTS-2612-031', post: true,
  lines: [{ kind: 'landed', description: 'Carriage Tongi mill to Gazipur factory, 2 trips', amount: 18500, basis: 'qty', receiptIds: [grn1.id, grn2.id], tdsCode: 'TDS-TRANS' }],
});
// the second lot is still to be billed (goods received, not invoiced)

// 2. Foods: packaging film and cartons, VAT 15% with VDS and TDS; imported film cleared by a C&F agent
const po2 = await post('store', '/v1/purchase/orders', {
  supplierId: sup('Jamuna Packaging Ltd'), date: pday(20), warehouseId: loc['GZP-RM'],
  lines: [{ itemId: I['KF-FILM'], unitId: U.roll, qty: 40, rate: 4200, vatCode: 'STD15' }, { itemId: I['KF-CARTON'], unitId: U.pcs, qty: 5000, rate: 38, vatCode: 'STD15' }],
});
await post('store', `/v1/purchase/orders/${po2.id}/submit`);
const o2 = await get('store', `/v1/purchase/orders/${po2.id}`);
const grn3 = await receive('store', o2, pday(12), 'JPL-CH-7781', o2.lines.map((l) => ({ orderLineId: l.id, qty: l.qty })));
const jpl = await post('cfo', '/v1/purchase/bills', {
  supplierId: sup('Jamuna Packaging Ltd'), date: pday(11), supplierInvoiceNo: 'JPL-6.3-004521', supplierInvoiceDate: pday(12), post: true,
  lines: grn3.lines.map((l) => ({ kind: 'goods', receiptLineId: l.id, qty: l.qty, rate: l.rate, vatCode: 'STD15', vdsCode: 'VDS-ALL', tdsCode: 'TDS-SUP' })),
});
await post('cfo', '/v1/purchase/bills', {
  supplierId: cnf.id, date: pday(10), supplierInvoiceNo: 'KCF-1290', post: true,
  lines: [
    { kind: 'landed', description: 'Customs duty and C&F commission, BOPP film', amount: 21400, basis: 'value', receiptIds: [grn3.id], vatCode: 'STD15', vdsCode: 'VDS-ALL', tdsCode: 'TDS-SVC' },
    { kind: 'expense', description: 'Port demurrage (late document)', accountId: acc.foods['5250'], amount: 3200, vatCode: 'STD15', vdsCode: 'VDS-ALL', tdsCode: 'TDS-SVC' },
  ],
});
// 120 cartons turn out crushed after billing: back to the supplier on a debit note
const crushed = grn3.lines.find((l) => l.itemId === I['KF-CARTON']);
await post('cfo', '/v1/purchase/bills', {
  kind: 'debit_note', supplierId: sup('Jamuna Packaging Ltd'), date: pday(4), againstBillId: jpl.id, notes: 'Crushed in the bottom layer of the delivery', post: true,
  lines: [{ kind: 'return', receiptLineId: crushed.id, qty: 120, rate: 38, vatCode: 'STD15' }],
});
// last month's VDS and TDS on these bills deposited by treasury challan
const wh = await get('cfo', '/v1/purchase/withholding?limit=500');
const jplRows = wh.rows.filter((r) => r.billId === jpl.id);
if (jplRows.length) await post('cfo', '/v1/purchase/withholding/deposit', { ids: jplRows.map((r) => r.id), challanNo: 'A-CH-2612-00871', challanDate: pday(2) });

// 3. Pharma: antibiotics to the central store, batches and expiry; billed a little under the order price
const po3 = await post('pharm', '/v1/purchase/orders', {
  supplierId: sup('Sunrise Pharma Distributors'), date: pday(9), warehouseId: loc['KPHO-CMS'],
  lines: [{ itemId: I['PH-ZITRO'], unitId: U.box, qty: 40, rate: 1050 }, { itemId: I['PH-FEXIL'], unitId: U.box, qty: 30, rate: 440 }],
});
await post('pharm', `/v1/purchase/orders/${po3.id}/submit`);
const o3 = await get('pharm', `/v1/purchase/orders/${po3.id}`);
const grn4 = await post('md', `/v1/purchase/orders/${po3.id}/receive`, {
  date: pday(7), warehouseId: o3.warehouseId, reference: 'SPD-DC-3390',
  lines: [
    { orderLineId: lineOf(o3, 'PH-ZITRO').id, qty: 40, batchNo: 'ZT26K11', expiryDate: addDays(today, 700), mfgDate: pday(60) },
    { orderLineId: lineOf(o3, 'PH-FEXIL').id, qty: 25, batchNo: 'FX26L03', expiryDate: addDays(today, 540), mfgDate: pday(45) },
  ],
});
await post('md', '/v1/purchase/bills', {
  supplierId: sup('Sunrise Pharma Distributors'), date: pday(6), supplierInvoiceNo: 'SPD/26/88412', post: true,
  lines: grn4.lines.map((l) => ({ kind: 'goods', receiptLineId: l.id, qty: l.qty, rate: l.itemId === I['PH-ZITRO'] ? 1020 : l.rate })),
});

// 4. Hospitality: an order still to come, and a draft being put together
const po5 = await post('md', '/v1/purchase/orders', {
  supplierId: sup('Golden Grain Rice Agency'), date: pday(2), expectedDate: addDays(today, 2), warehouseId: loc['GUL-ST'],
  lines: [{ itemId: I['HS-RICE'], unitId: U.bag, qty: 40, rate: 3150 }],
});
await post('md', `/v1/purchase/orders/${po5.id}/submit`);
await post('md', '/v1/purchase/orders', {
  supplierId: sup('Cool Drinks Distribution'), date: today, warehouseId: loc['BAN-CL'], notes: 'Waiting for the new price list',
  lines: [{ itemId: I['HS-SODA'], unitId: U.carton, qty: 30, rate: 620 }, { itemId: I['HS-WATER'], unitId: U.carton, qty: 20, rate: 280 }],
});

// stock journals are booked from Inventory's outbox: let it catch up before months are closed
for (let i = 0; ; i++) {
  const { rows: [o] } = await db.query(`select (select count(*) from inventory.outbox where tenant_id = $1 and published_at is null) + (select count(*) from sales.outbox where tenant_id = $1 and published_at is null)
    + (select count(*) from purchase.outbox where tenant_id = $1 and published_at is null) as n`, [TENANT]);
  o.n = Number(o.n);
  if (!o.n) break;
  if (i === 600) throw new Error(`${o.n} stock events still waiting to be booked`);
  await new Promise((r) => setTimeout(r, 500));
}
{
  const { rows: [u] } = await db.query(`select count(*)::int n, min(error) e from accounting.unposted_events where tenant_id = $1 and status = 'open'`, [TENANT]);
  if (u.n) throw new Error(`${u.n} stock documents or till shifts could not be booked, e.g. ${u.e}`);
}

// July to September are closed after the first-quarter review
for (const k of Object.keys(book)) {
  const periods = await get('md', `/v1/accounting/periods?bookId=${book[k].id}`);
  for (const p of periods.filter((x) => ['-07-01', '-08-01', '-09-01'].some((s) => x.startDate.endsWith(s)) && x.startDate.startsWith('2026'))) {
    await post('cfo', `/v1/accounting/periods/${p.id}/close?bookId=${book[k].id}`);
  }
}


console.log(`\nDone in ${calls} API calls. Log in as one of the Kashful Group people on the dev login page:`);
for (const p of Object.values(PEOPLE)) console.log(`  ${p.subject.padEnd(22)} ${p.name}`);
await db.end();
