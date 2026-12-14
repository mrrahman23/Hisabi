# Hisabi

Hisabi is a modular ERP for accounting, inventory and business management. This repo holds a modular-monolith backend in TypeScript (NestJS 12, PostgreSQL 17), built so any module can later be split out into its own service.

Built so far:

- **Platform foundation**: config, tenant-aware DB access, outbox, event bus.
- **IAM**: users, roles, permissions, data scopes, access policies, approval workflows and a tamper-evident audit log.
- **Accounting**: books, chart of accounts, fiscal periods, double-entry journals, posting rules for integrations, and a dynamic report engine.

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
pnpm smoke                    # end-to-end checks (IAM + accounting) against the running API + DB
```

Seeded logins (dev tokens): `dev-owner` (Owner, tenant A), `dev-clerk` (no roles, tenant A), `dev-other-owner` (Owner, tenant B).

## Layout

```
apps/api              Deployable host. The only place allowed to use @nestjs/core.
apps/web              React PWA (phone + desktop): admin (IAM) and accounting screens. See apps/web/README.md.
modules/iam           IAM module: its own Postgres schema `iam`, services, HTTP API.
modules/accounting    Accounting module: schema `accounting`, journals, posting rules, report engine.
packages/iam-contracts  What other modules may use from IAM: zod schemas, events, ApprovalsApi.
packages/accounting-contracts  Accounting zod schemas, report definition format, events.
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
- **Approvals**: versioned workflows per document type with conditions, ordered steps, N-of-M approvals, no self-approval by default, and a comment required to reject.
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
- Accounting: multi-currency, bank reconciliation, parties (customer/supplier sub-ledgers), budgets, year-end closing entry
- NATS JetStream transport (the in-process bus has the same interface)
- Org module (companies, branches, locations); scope ids are not validated against it yet
- Translating policy conditions to SQL for list filtering (currently checked per document)
- Delegation and out-of-office handling, approval SLA escalation
