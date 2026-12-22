# Hisabi

Hisabi is a modular ERP for accounting, inventory and business management. This repo holds a modular-monolith backend in TypeScript (NestJS 12, PostgreSQL 17), built so any module can later be split out into its own service.

Built so far:

- **Platform foundation**: config, tenant-aware DB access, outbox, event bus.
- **IAM**: users, roles, permissions, data scopes, access policies, approval workflows and a tamper-evident audit log.
- **Accounting**: books, chart of accounts, fiscal periods, double-entry journals, posting rules for integrations, and a dynamic report engine.
- **Organization**: companies, branches, and locations inside each branch (warehouse, showroom, shop, factory, kitchen, office).
- **Inventory**: items with unit conversions, sizes and colours (variants), extra barcodes, stores (the organization's stock-holding locations), batch / expiry / serial tracking, stock in and out, transfers with receiving, stock requests between stores, stock counts, reorder levels per store, recipes, production and items made when sold; a stock checker; set up for pharmacy, restaurant, bar, retail or manufacturing.
- **Customers & suppliers**: one party list, groups with control accounts per company, VAT codes.
- **Purchase**: purchase orders with approval workflows, goods received against them (batches, expiry, serials), supplier bills matched to receipts, landed costs (freight, duty, C&F) spread over receipts, VDS and TDS with certificates (Mushak 6.6) and challans, debit notes.
- **Point of sale**: registers (tills), shifts with a cash count and Z-report, sales and returns, cash in and out; works offline and syncs; stock goes out as it sells and each closed shift is booked as one journal.

**User guide:** [docs/user-guide/index.html](docs/user-guide/index.html) walks through setting up books, entering vouchers and journals, reports and closing a month, with screenshots. Open it in a browser; it is a single self-contained page.

## Quick start

Requires Node 22.12+ and Docker. pnpm can be run through `npx -y pnpm@12.29.0` if it isn't installed.

```bash
pnpm install
cp .env.example .env          # dev defaults
pnpm db:up                    # Postgres 17 on localhost:5433
pnpm db:migrate
pnpm db:seed                  # demo tenants and users
pnpm build
pnpm start                    # API on http://localhost:3000; boot syncs permissions and role templates

pnpm dev:token dev-owner      # prints a dev JWT
curl -H "Authorization: Bearer <token>" localhost:3000/v1/iam/me

pnpm test                     # unit tests
pnpm lint                     # includes module-boundary checks
pnpm smoke                    # end-to-end checks against the running API + DB, in their own hidden tenants
pnpm demo:shop                # fills the dev organization (tenant A) with "Shapla Mart", a small shop (see below)
pnpm demo                     # client demo tenant "Kashful Group" (see below)
```

Seeded logins (dev tokens): `dev-owner` (Arif Hossain, Owner, tenant A), `dev-clerk` (Mitu Akter, tenant A), `dev-other-owner` (Owner, tenant B, left empty).

**Demo shop.** `pnpm demo:shop` (API running) wipes tenants A and B (users stay) and fills tenant A with *Shapla Mart*, a small clothing and grocery shop in Dhanmondi run by Shapla Retail Ltd. It has:

- a shop floor and a back store;
- polo shirts, tees, shirts, jeans and kids' sets in sizes and colours, plus groceries (some VAT-exempt) and household goods, all with barcodes;
- four suppliers and three account customers;
- an opening stock count and three purchase orders: one billed, one received and waiting for its bill, one still to come;
- two counters: "Counter 1 - Clothing", open with today's sales, and "Counter 2 - Grocery & household", whose morning shift is closed.

Mitu Akter is the cashier. Run it again at any time for a fresh copy. `pnpm smoke` never touches it: the checks run in their own tenants (`...05a0`, `...05b0`) with `dev-smoke-*` logins.

**Client demo data.** `pnpm demo` (API running) builds a separate tenant, *Kashful Group*, with half a year of realistic business (July 2026 to today, BDT, Bangladesh fiscal year):

- **Kashful Foods Ltd** (manufacturing): head office, a bakery factory with raw-material store, production floor and finished-goods store, depots in Chattogram and Sylhet, and a closed Khulna depot. Production from recipes, short-shelf-life bread with expired batches written off, fortnightly depot requests filled by transfers in transit (one received short, one still on the road, one request half-filled), distributor sales, month-end counts, reorder levels. Books with branch-wise voucher numbers (`CP-CTG-2026-000001`), payroll and supplier payments from head office across branches (inter-branch lines), fund sweeps, VAT returns, a loan, depreciation, a tunnel oven bought and paid in two parts, a reversed duplicate entry, drafts, branch spending above 3 lakh going to the CFO (one approved, one rejected, one waiting), and July to September closed.
- **Kashful Pharma Ltd** (pharmacy): central medicine store and two pharmacy counters. Medicines with generic names, strips and boxes, batches and expiry; serial-numbered glucose meters sold to named patients; weekly indents; an expired insulin lot returned to the supplier; cash, card and mobile-wallet sales; one number series.
- **Purchase** (all three): factory flour and sugar over 5 lakh approved by the CFO, received in two lots (3 wet bags sent back), billed at a higher price with the transporter's carriage spread by bags; packaging billed with VAT, VDS and TDS, the C&F agent's duty spread over it, 120 crushed cartons returned on a debit note and the certificates deposited by challan; antibiotics received with batches and billed under the order price; a rice order still to come and a draft.
- **Kashful Hospitality Ltd** (restaurant and bar): a restaurant (dry store, kitchen) and a lounge (cellar, bar counter, kitchen). Dishes and pegs made when sold from their recipes, weekly kitchen counts booked as consumption, the bar's stock register in case + bottle + ml with shortages booked as sales, a prepaid bar licence spread over the year.

People to log in as (dev login page, "Kashful Group"): Nusrat Jahan (Owner), Tanvir Ahmed (CFO: chief accountant and approver), Sumaiya Akter (accountant, Chattogram depot only), Rakib Hasan (storekeeper, Kashful Foods), Farzana Rahman (pharmacy manager, Mirpur counter only), Imran Chowdhury (lounge manager and bookkeeper, Banani) and Mahmudul Karim (auditor, read-only). `pnpm demo -- --reset` wipes the demo tenant and builds it again; other tenants are untouched. Start the API with `RATE_LIMIT_PER_MIN=100000` for a ~40 s build (the default 300 requests a minute still works, slowly).

## Layout

```
apps/api              Deployable host. The only place allowed to use @nestjs/core.
apps/web              React PWA (phone + desktop): admin (IAM) and accounting screens. See apps/web/README.md.
modules/iam           IAM module: its own Postgres schema `iam`, services, HTTP API.
modules/accounting    Accounting module: schema `accounting`, journals, posting rules, report engine.
modules/inventory     Inventory module: schema `inventory`, units, items, lots, stock documents, recipes.
modules/org           Organization module: schema `org`, companies, branches, locations.
modules/parties       Customers & suppliers: schema `parties`, party groups, the party list, PARTIES_API.
modules/purchase      Purchase: schema `purchase`, orders, goods received, supplier bills, debit notes, VDS/TDS register.
modules/sales         Point of sale: schema `sales`, registers, shifts, sales and returns, till sync.
packages/iam-contracts  What other modules may use from IAM: zod schemas, events, ApprovalsApi.
packages/accounting-contracts  Accounting zod schemas, report definition format, events.
packages/inventory-contracts   Inventory zod schemas, unit list, document types, events.
packages/org-contracts         Organization zod schemas, location kinds, ORG_API contract.
packages/parties-contracts     Party zod schemas, PARTIES_API contract.
packages/purchase-contracts    Purchase zod schemas, line arithmetic (lineNet, lineTax, spread) shared with the screens, bill events.
packages/sales-contracts       POS zod schemas, sync ops, priceSale() (shared by the till and the server), events.
packages/authz        Permission model, CASL ability builder, guards/decorators shared by all modules.
packages/platform     Config, DB access with tenant context, UUIDv7, outbox, event bus.
scripts/              migrate, seed, dev-token, smoke.
```

## Rules that keep modules splittable into services

Lint enforces rules 1, 2 and 7.

1. A module (`type:module`) may import only contracts (`type:contracts`) and shared packages (`type:shared`), never another module.
2. Only `apps/*` may import `@nestjs/core`. A second copy in a library breaks dependency injection.
3. One module = one Postgres schema. No cross-schema joins or foreign keys; refer by id.
4. Cross-module calls go through interfaces in `*-contracts` (e.g. `APPROVALS_API`). In-process today; a network client later.
5. Events go through the module's transactional outbox (`writeOutbox`) and are versioned (`iam.approval.decided.v1`).
6. IDs are UUIDv7, generated anywhere.
7. Applied migrations are checksummed and immutable; add a new file to change the schema.

## Security model

- **Authentication**: an OIDC provider (Zitadel/Keycloak) issues tokens; the API verifies them via discovery/JWKS. IAM stores no passwords. `DEV_AUTH` (HS256 dev tokens) refuses to start in production.
- **Tenant isolation**: Postgres Row-Level Security on every tenant table, using `app.tenant_id` set per transaction (`Db.withTenant`). The API connects as `erp_app`, which isn't the owner and can't bypass RLS. Cross-tenant foreign-key tricks are blocked by composite keys and triggers.
- **Deny by default**: every route must declare `@RequirePermission('module.resource:action')`, `@Authenticated()` or `@Public()`.
- **Permissions** are defined in code (module manifests) and synced at boot. Roles hold keys or patterns (`*`, `accounting.*`, `*:read`).
- **Scopes**: role assignment = user + role + scope (tenant / company / branch / location). Branch-scoped grants only match documents with that `branch_id`. Admin permissions are tenant-only.
- **Policies**: `deny` rules override grants, e.g. amount limits `{"amount":{"$gt":50000}}`, backdate windows `{"date":{"$lt":"$today-3d"}}`, hidden fields `["cost_price"]`. `allow` rules add conditional grants. Only safe operators are accepted.
- **No privilege escalation**: you can only grant permissions you hold, and wildcard patterns only if you hold a covering pattern. System roles are read-only. The last Owner can't be removed or suspended.
- **Approvals**: versioned workflows per document type with conditions, ordered steps, N-of-M approvals, no self-approval by default, and a comment required to reject. Requests carry the names and the document title an approver needs, so approvers need no access to the user list.
- **Audit**: append-only, SHA-256 hash chain per tenant computed in the database. `GET /v1/iam/audit/verify` detects edits.
- **User preferences** (UI state such as guided tours seen) belong to the signed-in user only: `GET /v1/iam/me` returns them and `PATCH /v1/iam/me/preferences` shallow-merges a patch (`null` removes a key; at most 20 keys and 8 KB per call, 16 KB stored). Admin user endpoints never return them.

## Accounting

Start with `POST /v1/accounting/setup {"bookName":"Main Book"}`. This creates the book, a Bangladesh-friendly chart of accounts (VAT, AIT, TDS/VDS), and monthly periods for the current fiscal year (July–June by default; pass `fiscalYearStartMonth: 1` for a calendar year).

**The database guarantees these invariants**, whatever code path writes the rows:

- A posted journal is balanced and has at least two lines.
- Its accounts are active, non-group, and in the same book.
- Its date falls in an open period.
- Posted journals are immutable; to correct one, reverse it (`POST /journals/:id/reverse`).
- Journal numbers (`JV-2026-000001`) are assigned at posting time, so there are no gaps.
- Fiscal periods cannot overlap.
- Each branch's lines in a journal balance on their own.

**Books per company, entries per branch.** Every company of the organization keeps its own book: the first company gets the book made at setup, and each company added later gets a copy of its chart, settings and current fiscal year. Every journal belongs to a branch of its company (`branchId` on journals and vouchers; default: the user's only branch, else the head office), and so does every line. A line may name another branch: the entry then gets balancing lines on the *Inter-branch Current Account* (created when first needed), so each branch's trial balance, P&L and balance sheet stand on their own, and for the company as a whole the inter-branch account nets to nil. Reports, ledgers, account balances and the journal list take `branchId` for one branch; without it they cover every branch the user may see. Entries from before branches were assigned to their company's head office. In the journal editor, *Lines in other branches* adds a branch to each line; the editor says which branches the entry touches and that the server adds the inter-branch lines (editing a draft recomputes them).

**Voucher numbers per branch.** Settings › Numbering: one series for the book (`CP-2026-000001`), or one per branch with the branch code in the number (`CP-CTG-2026-000001`), each gap-free on its own.

**Branch roles.** A role given for one branch sees only that branch's journals and reports, makes entries only there, and is refused another branch (403). A role for the company or the whole organization sees the company as a whole and every branch. The web app follows the branch switcher in the top bar.

**Posting goes through IAM.** Policies can limit amounts, backdating and branches (`accounting.journal:post`). Approval workflows on document type `accounting.journal` put large journals into `pending_approval`; they post automatically once approved.

**Integrating other software** (POS, inventory, HRM, a hotel system):

- *Direct journals*: send `externalSystem` + `externalId` in `POST /journals`. Retries return the same journal.
- *Business events*: define a posting rule once, then send events.

  ```jsonc
  // POST /v1/accounting/posting-rules
  { "eventType": "sales.invoice_issued", "name": "Sales invoice",
    "definition": { "journalType": "sales", "memo": "Invoice {{$.number}}", "date": "$.date",
      "lines": [ { "side": "debit",  "account": "1130", "amount": "$.total" },
                 { "side": "credit", "account": "4100", "amount": "$.net" },
                 { "side": "credit", "account": "2120", "amount": "$.vat" } ] } }

  // POST /v1/accounting/events  -> { duplicate, journal }
  { "eventType": "sales.invoice_issued", "eventId": "INV-1001", "sourceSystem": "pos",
    "payload": { "number": "INV-1001", "date": "2026-12-14", "net": 1000, "vat": 150, "total": 1150 } }
  ```

  - Amounts are expressions over the payload: `$.x`, `@.x` (inside `forEach`), and `+ - * /`.
  - Account codes may be templates, e.g. `"{{$.bank_account}}"`.
  - `POST /posting-rules/test` previews the journal without saving.
  - Assign integrations the `accounting_integration` role.

**Cash and bank vouchers.** `POST /v1/accounting/vouchers` (permission `accounting.journal:create`) is a shortcut for the most common entries. It builds and posts a balanced journal:

```jsonc
{ "kind": "payment", "mode": "cash", "date": "2026-12-14", "cashAccountId": "…",
  "reference": "CHQ-123", "narration": "Office rent", "costCenterId": "…",
  "lines": [ { "accountId": "…", "amount": "10000", "description": "ডিসেম্বর ভাড়া" } ],
  "discountAccountId": "…", "discountAmount": "500" }
```

- Series: `CP` cash payment, `BP` bank payment, `CR` cash receipt, `BR` bank receipt (e.g. `CP-2026-000001`). Filter lists with `GET /journals?series=CP`.
- The cash/bank account must have subtype `cash` or `bank`, matching `mode`. It is always journal line 1 and carries the net amount (total − discount).
- The discount goes to the discount account on the cash side (a payment credits it; a receipt debits it).
- `post: false` saves a draft. Approval workflows and posting limits apply exactly as for journals.

**Book settings** (`GET/PUT /v1/accounting/settings`; reading needs `accounting.book:read`, changing needs `accounting.book:manage`). They also come with each book in `GET /books`:

- `showBalances`: whether entry screens show ledger balances.
- `negativeCash`: `allow`, `warn` (the web app warns) or `block`. With `block`, a manual entry that would take a cash or bank account below zero on its date is refused (422). This is checked before a "save & post" creates anything, and again at posting.
- `defaults`: the cash, bank, discount-received and discount-allowed accounts that vouchers prefill. The standard chart sets them at setup (1110, 1121, 4400, 5280).
- `accountRules`: which account *kinds* each journal type may debit and credit. Kinds are cash, bank, receivable, payable, inventory, fixed asset, tax, other asset/liability, equity, income and expense; `null` means any account. The recommended defaults are `DEFAULT_ACCOUNT_RULES` in `@erp/accounting-contracts`:
  - a payment debits anything but cash/bank and credits cash, bank or income (a discount received);
  - a contra stays within cash and bank;
  - general, adjustment and opening journals are open.

  The rules apply to manual entries (web app and direct API journals), on create, edit and post. Journals from posting rules and reversals are not limited.

**Account balance setting.** Each account has `balanceSetting` (`default`, `show`, `hide`, `show_restrict`, `hide_restrict`) and `balanceLimit`.
- `default` follows the book's *Show ledger balances* setting; show and hide override it on entry screens.
- The restrict options refuse manual entries that would take the balance past zero on the account's normal side by more than `balanceLimit` (an overdraft allowance, say). The server checks this when an entry is posted; entry screens show it beforehand. A hidden balance is never revealed in the message.
- The book's *negative cash = block* uses the same check.

**Receipt/payment journals.** In the journal editor these types take one cash/bank account (debit for a receipt, credit for a payment), and its amount is the total of the lines. A draft with more than one line on the cash side, such as a discount, keeps the debit/credit grid.

**Receipt & Payment statement.** `GET /reports/receipts-payments?from=&to=&mode=all|cash|bank&accountIds=&format=csv` returns the opening and closing balance per cash/bank account, plus receipts and payments by the account on the other side of each entry, grouped by its parent.
- `costCenterId=` limits the statement to cash/bank lines tagged with that cost centre. The other side of each entry is taken whole, so opening + receipts = payments + closing still holds.
- The JSON always includes `split`: the same statement worked out for each cash/bank account on its own. In each column the other chosen money accounts count as ordinary accounts, so a cash-to-bank transfer appears in both columns.
- `rpSplitTable()` and `rpContinuous()` in `@erp/accounting-contracts` build the Split and Continuous layouts. The web page and the CSV both use them.
- `view=merged|split|continuous` chooses the CSV layout.
- **Letterhead:** Settings → Company details (`settings.company`: name, address, phone, email, BIN/VAT) is printed at the top of vouchers and reports. A blank name prints the book's name.
- Each journal's net cash movement is shared among the accounts it credits (money in) or debits (money out), so a voucher's discount never shows as cash.
- Transfers between the chosen money accounts cancel and are left out.
- `opening + receipts = payments + closing`; `grandTotal` is that figure.

**Dynamic reports.** A report is JSON data rather than code, and the built-in balance sheet and income statement use the same format.

- *Rows*:
  - headers;
  - account selections by type, subtype, code range or ids, with a measure of opening, debit, credit, movement or closing, and expand set to none, top or leaf;
  - formulas over row keys (`revenue - cogs`).
- *Columns*:
  - period presets: this/last month, quarter or fiscal year, FY to date, all to date, or custom;
  - formulas (`current - previous`);
  - `monthly: true` for a month-by-month split.

**Drill-down.** Every result row carries a `drill` target:
- an account row opens its ledger;
- a group or section row opens the accounts behind it (`GET /reports/trial-balance` with the same selection as query parameters: `types`, `subtypes`, `excludeSubtypes`, `accountIds`, `codeFrom`, `codeTo`);
- a row with `drillTo: "<report code>"` opens that report. The balance sheet's unclosed profit row opens the income statement this way.

The web app follows these targets with the clicked column's dates: statement, then group ledger view, then account ledger, then journal.

Endpoints:

| | |
|---|---|
| `POST /reports/run` | Preview a definition (the report builder) |
| `PUT /reports` | Save a definition |
| `GET /reports/:code/run?asOf=&branchId=&costCenterId=&format=csv` | Run a saved or built-in report |
| `GET /reports/trial-balance`, `/reports/ledger?accountId=`, `/reports/dashboard` | Fixed reports |

## Customers and suppliers

**One list for the group.** A party is a customer, a supplier or both (`/v1/parties`, Customers & suppliers in the menu). It has a code (C-0001, S-0001, P-0001 when both, or your own), contact details, BIN, credit days, credit limit and a default VAT code. Each role belongs to a party group (`/v1/parties/groups`): "Foods distributors", "Medicine suppliers". A group of active parties can't be deactivated.

**Control accounts.** The books keep one receivable or payable account per party group, not one account per customer (Accounting › Settings › Customer & supplier accounts, `/v1/accounting/party-accounts`). A group without its own account uses the book's default, which is created on first use (Trade Receivables / Trade Payables) unless a receivable or payable account already exists. A journal or voucher line may name just the party: the server books it to that party's control account. A line on a mapped control account must name a party, and a party can only go on a receivable or payable account. When a party is both, the journal type decides the side (sales and receipts are the customer side, purchases and payments the supplier side).

**Balances, ageing and statements.** `GET /v1/accounting/party-balances?kind=customer|supplier` gives each party's balance with FIFO ageing (payments clear the oldest invoices first; days overdue count from invoice date + credit days) in the buckets not due, 1-30, 31-60, 61-90 and over 90 days, and flags parties over their credit limit. `GET /v1/accounting/parties/:id/statement?from=&to=` gives the opening balance, each entry with a running balance, and the closing balance. On screen: Receivables and Payables (under Customers & suppliers), and the party's own page.

**VAT codes.** `/v1/accounting/tax-codes` lists the codes (standard 15%, reduced 10/7.5/5%, zero-rated, exempt, outside VAT come ready; add your own). Zero-rated, exempt and outside-VAT codes must have a rate of 0. Each code can book to its own output and input VAT accounts (`/tax-codes/accounts`), falling back to the book's VAT payable (2120) and receivable (1160). Categories, items and parties carry a VAT code.

**Stock documents.** Receipts and returns to supplier can name a supplier, sales a customer (`partyId`); the name is still free text for walk-in customers and anything that isn't a party.

## Organization

**Company → Branch → Location.** A company is a legal entity (its own tax ID and, later, its own books). A branch groups the places of one area or business unit. A location is a place inside a branch: warehouse, showroom, shop, factory, kitchen, office or other. Manage them under Administration › Organization (`/v1/org/tree`, `/v1/org/companies`, `/branches`, `/locations`).

**Working in a branch.** The switcher in the top bar lists the companies, branches and locations the user's roles reach (`GET /v1/org/places`, no org permission needed) and is shown once they reach two or more locations. The choice is kept in the user's preferences, so it follows them between devices. Inventory pages open filtered to it (the filter can still be widened to all stores), and new documents, requests and counts start in its default store. It only narrows what is shown: access still comes from role assignments.

**Stores are locations.** Every location that holds stock is a store in Inventory, with the same id. Inventory keeps a copy (`inventory.warehouses`) refreshed through the `ORG_API` contract, so stock rows keep their foreign keys and reports can filter by branch or company. Stores made before the organization existed are moved under the first company's Head office automatically. Offices hold no stock by default.

**Scopes.** A role given for a company, branch or location (Administration › Users › Assign role, picked from the tree) only reaches the stores inside it: such a user sees only documents, stock, batches and serials of those stores, and can't enter or post documents elsewhere. New entries start in a store the user can use. Accounting follows the same scopes (see Accounting).

## Inventory

**Units.** Standard units come in families that convert by ratio: weight (kg, g, mg, ton), volume (l, ml), count (pcs, dozen) and length. Pack units (bottle, box, bag, carton…) are set per item. Each item keeps its stock in one **stock unit** and lists its own conversions in order, e.g. for soybean oil kept in kg: `1 l = 0.92 kg`, then `1 bottle = 750 ml`. Once one unit of a family converts, the rest of the family follows, so the oil can be issued in kg, g, l, ml or bottles. Every document line stores the quantity as entered and in the stock unit.

**Lots.** Every receipt of stock is a lot with its own cost and, depending on the item, a batch number, an expiry date and/or a serial number (one lot per serial). Stock goes out of lots in order of earliest expiry, then oldest receipt (FEFO/FIFO), unless a batch, lot or serials are chosen. Expired lots go out only as damage, a return to the supplier, a transfer or an adjustment. The database refuses negative stock (`qty_left >= 0` on every lot) and a serial number in stock twice.

**Documents.** Opening stock (OB), stock in (GRN), stock out (GIN: sale, consumption, damage, return, other), transfer (TRF), adjustment (ADJ) and production (PRD). Drafts can be edited; a number is assigned on posting. A posted document is cancelled, not edited: its moves are reversed, and cancelling stock that came in is refused once that stock has gone out again.

**Production.** A recipe says what N units of a finished item need. Production scales it (`GET /v1/inventory/recipes/:id/plan?qty=`), takes the components out at their lot cost and brings in one finished lot costing components plus any extra cost. Expiry defaults to production date plus the item's shelf life.

**Categories and account groups.** Two separate things. *Categories* are how people find items: a tree up to six levels deep (Medicines › Antibiotics › Injections), with a colour and an icon for tiles, and defaults that new items in it take (account group, stock unit, kept in stock or not, tracking, expiry, VAT code), inherited down the tree. *Account groups* are how the books see items: a flat list (Raw materials, Finished goods, Liquor & beer…) owned by Inventory and mapped to accounts in Accounting. An item takes its category's group unless one is picked. Lists and reports filter by category including its sub-categories (`/v1/inventory/categories`, `/v1/inventory/account-groups`).

**Sizes and colours (variants).** A *product* lists its options (Size: S, M, L; Colour: Red, Blue) and holds no stock; each combination is an item of its own (`POST /v1/inventory/items/:id/variants`), with its own code (`POLO-M-RED`), barcode, price and stock. What all sizes share (category, account group, units, VAT, tracking…) is set on the product and copied to its variants; options can gain values, but a value in use cannot be removed. Documents ask which size, never the product.

**Barcodes.** Besides its own barcode an item can have more, each meaning a quantity in a unit (a carton barcode = 1 carton = 12 pieces). A barcode belongs to one item only. Search and scanning match all of them.

**Stock checker.** Scan or type a code (`GET /v1/inventory/stock/check?code=`): the item, its price, the stock in this store and others, what is on the way, its batches, and for a product every size and colour in a grid (stock here, elsewhere). Stores outside the user's scope show only "in stock" or not.

**When sold (sale modes).** A finished item sold from a store either takes its own stock (made beforehand), or takes its own stock and makes the rest from its recipe when short (bakery), or always takes the recipe (made to order). The item says which by default (*make when short*, also on the category); each store can override it (Reorder › When sold). Items *made when sold* always use the recipe.

**Business type.** Set at setup or later under Units & stores: pharmacy, restaurant, bar, retail, manufacturing or general. It adds the units that trade uses (strip, vial, sachet; plate, portion; peg, large peg, case; roll, drum) and sets defaults for new items (a pharmacy's items have batch and expiry).

**Item kinds.** *Kept in stock* (the default); *made when sold*: a dish, a peg or a cocktail has no stock of its own, and a stock out of it takes its recipe's components instead, scaled and up to four levels deep; *service*: never in stock. Items can carry a generic name (the active ingredient of a medicine), which search also matches.

**Transfers in transit.** Under the `transfer_receipt` setting (default: between branches; or always, or never) a posted transfer leaves the sending store at once but waits *in transit* until someone at the receiving store receives it (`POST /v1/inventory/documents/:id/receive`), saying how much arrived and which serials are missing. Anything short is recorded as lost on the way with its value. Stock on the way shows in reports but cannot be used.

**Stock requests.** A store asks another for items (`/v1/inventory/requests`). The supplying store fills it with one or more transfers made from the request; the request closes itself once everything has been sent and reopens if a transfer is cancelled. The supplier can refuse or close it with a reason; the asker can withdraw it.

**Stock counts.** A count sheet takes each item in up to three units (case + bottle + ml) and compares it with the books on the count date (`/v1/inventory/counts`). Posting books the difference: an excess as an adjustment in; a shortage as loss (adjustment), consumption (kitchen) or sale (a bar's daily register).

**Per-store levels.** Each store can have its own reorder level, reorder quantity, maximum and shelf/bin. The reorder list shows what is at or below level, counting stock already on its way, and turns a selection into a request.

**Stock in the books.** Every posted stock document is booked by Accounting on its own, perpetually, as a stock journal (series SJ, branch-wise if the book numbers by branch), one book per company and lines per branch:

| Document | Debit | Credit |
|---|---|---|
| Opening stock | Inventory | Opening balance equity |
| Stock in (GRN) | Inventory | Goods received, not invoiced (cleared by the supplier's bill) |
| Stock out | Cost of sales / consumption / damage / GRNI (return) / adjustment, by purpose | Inventory |
| Adjustment, count | Inventory or count differences | the other |
| Production | Inventory (finished) | Inventory (components); extra cost to production overhead absorbed |
| Transfer between branches | Inventory at the receiving branch (at dispatch, so stock on the way stays in the ledger) | Inventory at the sending branch |
| Received short | Stock lost in transit | Inventory at the receiving branch |
| Cancelled document | the reversal of its journal, on its own date if that month is open | |

Which account is used comes from **Accounting › Settings › Item accounts**: a grid of account groups × roles (inventory, cost of sales, sales, returns, purchases, consumption, damage, count differences), with book defaults for anything left blank and four book-level accounts (GRNI, transit loss, production absorbed, opening). "Fill standard accounts" creates any missing standard account (1140, 5100, 2145…). A document that cannot be booked (closed month, inactive account, stock moving between companies) is not lost: it waits on **Accounting › Unposted stock** with the reason, to be booked again once fixed or dismissed with a note.

**Roles.** Inventory Manager (everything), Storekeeper (stock in/out, transfers, production, requests, counts), Outlet / Branch Manager (requests, receiving, counting and posting counts, given for one branch or location) and Inventory Viewer. Posting a count (`inventory.count:post`) is a sensitive permission, as are cancelling documents.

**Reports.** Stock by location (items × stores grouped by company and branch, with stock on the way). Stock on hand or as of a date with value and average cost, the stock card (item ledger with running balance), batches and expiry, and serial lookup (where a piece is, who it went to, its history).


## Point of sale

**Registers.** A register is a till selling from one store (**Sales › Registers**): its payment methods (cash, card, mobile wallet, bank, on account) and the account each lands in, reasons for cash in/out with their accounts, whether shelf prices include VAT (shops) or VAT is added (restaurants), service charge, cash rounding, the discount a cashier may give, the categories on its screen, and receipt header and footer. Cashiers get the *Cashier* role for a shop or branch and sell on its registers; *Sales / Shop Manager* also takes returns, gives bigger discounts and closes others' shifts.

**The till** (`/pos`, full screen, phone or desktop). Tiles by category with stock, scan (USB/Bluetooth scanner or the camera), a size/colour picker for products, quantity, price and discount per line, discount on the bill, customer, split payments with change, hold and recall bills, an 80 mm receipt, cash in/out, returns against a receipt, and closing the shift with a cash count and X/Z report. Keys: F2 search, F4 hold, F9 pay.

**Offline.** The till keeps its register, catalog (prices, VAT, stock in its store), the open shift and its receipts on the device (IndexedDB), and the app is cached by the service worker, so it opens and sells without a connection. Its work goes to `POST /v1/sales/sync` as ops (open shift, sale, cash move, close shift) in order, with ids made on the device, so sending twice keeps each once. Receipt numbers are made on the device (`MRP1-261215-0042`); if two devices on one register give the same number, the later gets the device added. What the server refuses (paid short, shift already closed) is kept under **Shifts › Refused from tills** for a manager. Try it with `vite preview` (the dev server has no service worker).

**Prices.** `priceSale()` in `@erp/sales-contracts` works out a bill (VAT in or on top, line and bill discounts spread by value, service charge taxed at the bill's top rate, cash rounding) and runs on the till and the server alike, so both get the same totals. A return pays back what was paid for each piece, never more than was sold less what came back.

**Stock.** Each sale is posted as a stock out (purpose sale) in the register's store through `INVENTORY_API`, using the item's sale mode; a return comes back in at the cost it went out. If stock is short the sale is still kept: it is marked *stock not taken*, and a manager tries again once the goods are in.

**In the books.** Closing a shift emits `sales.shift.closed.v1`; Accounting books one sales journal for it (series PS): Dr cash (takings), card/wallet/bank accounts, customers on account (their group's control account); Cr sales by item account group, service charge, output VAT by code, rounding; and the cash count against *Cash over / short*, cash in/out against their accounts. Cost of sales comes from the stock documents. What cannot be booked waits in Unposted like stock documents.

## Purchase

**Flow.** A purchase order (`PO-2026-000001`) is written for a supplier and a store and sent. If an approval workflow for `purchase.order` matches it (amount, net, supplier, branch, company, store are in the snapshot), it waits as *pending approval* until approved in **Approvals**; otherwise it opens at once. Goods are received against it, in one or more lots (`GRN`). Each receipt is an Inventory receipt at the order price before VAT, through `INVENTORY_API`, so stock and GRNI are booked as for any receipt. Goods rejected before they are billed are sent back from the receipt (stock goes out, nothing is claimed from the supplier, the order expects them again). A receipt nothing has happened to yet can be cancelled.

**Bills** (`PB`) take three kinds of line:
- *goods received*: a receipt line, quantity and the supplier's price. If the billed price differs from the receipt's, the difference restates the cost: on what is still on hand (also after a transfer to another store) through stock, on what is already sold through cost of sales. This is done by a cost-adjustment document in Inventory (`CA`), which moves value without moving quantity.
- *landed cost*: freight, duty, C&F, LC charges, on this supplier's bill or another's (a C&F agent, a transporter). The amount is spread over chosen receipts by value, quantity or item weight and raises their cost the same way.
- *expense / service*: straight to an account.

Posting books one journal (series PB, type purchase): Dr GRNI for goods and landed costs at the billed amount (the cost document books the difference from receipt value as Dr stock or cost of sales / Cr GRNI, so GRNI clears), Dr expense accounts, Dr input VAT by code; Cr the supplier's control account for what is payable, Cr *TDS / VDS payable* for what is withheld. The payable is gross less VDS and TDS.

**Debit notes** (`DN`) are for goods sent back *after* billing (stock leaves at its cost; charging back at another value goes to *Purchase price differences*, 5140) and for price allowances (cost comes down like a lower bill price). They may name the bill they correct.

**VDS and TDS.** Codes live in Accounting (**Settings › VDS & TDS**): kind, rate, base (value before VAT, the VAT, or both) and the law section. VDS is never more than the line's VAT, and TDS is never on the VAT alone. Each supplier can carry a default VDS and TDS code, and each bill line can change it. Posting a bill issues one certificate per kind (`VDS-2026-000001`, printed as Mushak 6.6, and `TDS-2026-000001`). The register (**Purchase › VDS & TDS withheld**) records the treasury challan for a batch of certificates. The starter rates are examples: check them against the current Finance Act.

**Cancelling.** A bill is cancelled by reversing its journal, undoing its cost changes and returns, and voiding its certificates. This is refused once a certificate has been deposited or a debit note was raised against the bill. A stock document whose lots were revalued later can no longer be cancelled, and cost cannot be adjusted while goods are in transit.

## Using IAM from a new module

```ts
// modules/accounting/src/manifest.ts
export const accountingManifest: PermissionManifest = {
  module: 'accounting',
  permissions: [{ key: 'accounting.journal:post', description: 'Post journals', sensitive: true }],
  roleTemplates: [{ code: 'accountant', name: 'Accountant', description: '...', permissions: ['accounting.*'] }],
};

// controller
@Post(':id/post') @RequirePermission('accounting.journal:post')
post(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, ...) {
  if (!canOn(ability, 'accounting.journal:post', { branch_id, amount, date })) throw new ForbiddenException();
  const r = await this.approvals.submit(ctx, { documentType: 'accounting.journal', documentId, snapshot: { amount, branch_id } });
  // r.required ? mark "pending approval" and wait for iam.approval.decided.v1 : post now
}
```

Then add `accountingManifest` to `IamModule.forRoot({ manifests })` in `apps/api/src/app.module.ts`.

## Not built yet

- OpenAPI document generated from the zod contracts
- Office sales (quotes, invoices, deliveries); barcode label printing
- Purchase: requisitions and quotation comparison, foreign-currency (LC) bills, withholding on debit notes, TDS slabs by yearly amount
- POS: kitchen tickets and table orders, loyalty, gift cards, serial numbers at the till
- Accounting: multi-currency, bank reconciliation, invoice-by-invoice settlement (ageing is FIFO), budgets, year-end closing entry
- NATS JetStream transport (the in-process bus has the same interface)
- Organization: scope ids in IAM are not validated against the org tree yet
- Translating policy conditions to SQL for list filtering (currently checked per document)
- Delegation and out-of-office handling, approval SLA escalation
