# @erp/web

The Hisabi web client: a React 19 single-page app that works on phones and desktops and installs as a PWA. It talks to `apps/api` only through `/v1/*` (and `/dev/token` in development).

## Run

```bash
# API on :3000 (see apps/api), then:
npx -y pnpm@12.29.0 --filter @erp/web dev          # http://localhost:5173
VITE_API_PROXY=http://localhost:3001 npx -y pnpm@12.29.0 --filter @erp/web dev -- --port 5174   # another API
npx -y pnpm@12.29.0 --filter @erp/web build        # tsc --noEmit + vite build + service worker
```

In development you sign in with the seeded users on `/login`: Arif Hossain (owner) and Mitu Akter (cashier) of the Shapla Mart demo shop (`pnpm demo:shop`), or the owner of a second, empty organization.

## Stack

React 19, React Router (data router), TanStack Query, Tailwind 4 with CSS-variable tokens (light and dark), Radix primitives, cmdk, sonner, react-hook-form with zod, CASL for permissions, and decimal.js for money.

## Layout

```
src/
  app/            module registry, router, Guard + lazyPage, shared types
  auth/           AuthStrategy (dev token now, OIDC later), session + CASL ability
  components/ui/  design system (Button, DataTable, Dialog/Sheet, Field, ...)
  components/layout/  AppShell, Sidebar, BottomNav, TopBar, CommandPalette, Breadcrumbs
  lib/            api client, query client, money, i18n (en, bn), theme
  features/<module>/  module.tsx, api.ts, pages
```

## Adding a module's screens (e.g. accounting)

1. **Module definition.** Create `src/features/<module>/module.tsx` that exports an `AppModule`:
   - `nav`: sections of `{ to, label, icon, permission, mobile? }`. Items are hidden when the user lacks the permission. `mobile: true` puts the item in the bottom bar; keep that to 1–2 items per module, since everything else is under "More".
   - `commands`: entries for the ⌘K palette, filtered by permission.
   - `routes`: React Router children of `/`. Give each segment `handle: { crumb: 'Label' }` for breadcrumbs. Wrap every page element in `<Guard permission="…">` and load pages with `lazyPage(() => import('./x/XPage'), 'XPage')`, so each page becomes its own chunk.
   Then add the module to `src/app/modules.ts`.
   `src/features/accounting/module.tsx` is currently a placeholder ("Coming soon") gated by `accounting.account:read`, `accounting.journal:read` and `accounting.report:read`. Replace it.
2. **Data (`api.ts`).**
   - Use `api<T>(path, { method, body, query, signal })` from `@/lib/api`. It adds the bearer token, `X-Tenant-Id` and `X-Request-Id`, and throws `ApiError(status, message, issues)`.
   - Query keys are `['<module>', resource, params?]`.
   - Use `useApiMutation(fn, { invalidate: [['<module>']], success: 'Saved' })` for mutations. It shows a toast on error, unless you pass `meta.silent`.
   - The client never computes balances or reports; it renders what the API returns.
3. **Permissions in the UI.**
   - `useCan('accounting.journal:post')` returns a boolean.
   - `<Can permission="…">…</Can>` renders its children only when allowed.
   - `useSession().canOnDoc(permission, doc)` evaluates document conditions such as amount limits and date windows.
   - The server is still the authority. These checks only hide or disable controls.
4. **Forms.**
   - Import the zod schema from the module's `*-contracts` package and call `useZodForm(Schema, { defaultValues })`. This way the browser validates exactly like the API.
   - Wrap each input in `<Field label error={errors.x?.message} required>`.
   - Field-level `issues` from a 400 `ApiError` can be mapped back with `setError`.
5. **Lists.**
   - Use `DataTable<T>` with `columns: Column<T>[]` (`numeric` right-aligns and uses tabular figures; `hideOnMobile` drops a column from the card view), `rowKey`, `onRowClick` and `rowActions`.
   - It renders a table from `md` up and cards on phones.
   - Put search and filters in `DataToolbar`.
   - Use `ListSkeleton`, `EmptyState` and `ErrorState` for the loading, empty and error states.
6. **Money.**
   - Amounts arrive as decimal strings. Never use `Number()` for arithmetic.
   - `formatMoney(v, { grouping: 'lakh' | 'international', decimals, parentheses, zeroAsDash })` shows negatives as `(1,234.00)`.
   - `sumMoney(values)` adds them up with decimal.js.
   - Give numeric cells the `tabular` class.
7. **Mobile.**
   - Primary actions on long forms go in a sticky bottom bar (`fixed inset-x-0 bottom-16 md:hidden`) and are hidden from the page header on small screens (`hidden md:inline-flex`).
   - Give grid children `min-w-0` and put wide tables inside `overflow-x-auto`.
8. **Strings.** Nav labels use i18n keys (`nav.*`) from `lib/locales/{en,bn}.ts`. Page text is plain English for now.
9. **Guided tours.** `src/components/tour/` (no dependencies), mounted once in `AppShell`.
   - Mark elements with `data-tour="name"`, then `const { start, seen } = useTour('module.page', steps)` with `steps: { target?, title, body, placement? }[]`. A step without `target` is a centred card.
   - With `auto` (the default) a page tour starts on the user's first visit, after the app's `welcome` tour. Steps whose target is missing or hidden (sidebar on phones, the tray below 1360px) are skipped; phones get the card docked as a sheet.
   - Finished or skipped tours are stored in the user's preferences (`toursSeen`, via `PATCH /v1/iam/me/preferences`), so they follow the user across devices. Replay with `start()`, e.g. from `<RightTray footer>`; the welcome tour is in the account menu ("Take the tour").

## Accounting screens

`src/features/accounting/` follows the conventions above. A few things are specific to it:

- **Setup gate.** `WithBook` renders the one-time setup form when no book exists yet; every accounting page is wrapped in it.
- **Shared pieces** (`shared.tsx`):
  - `AccountPicker`: searchable by code or name, ranked so "rent" finds Rent before cuRRENT.
  - `money()` (lakh grouping) and `fmtDate()` (date-only strings with no time-zone shift).
  - `JournalStatusBadge`.
- **Journal entry** keeps its lines in local state and validates with the contracts' `JournalInput` before saving:
  - The balance bar shows the difference live.
  - Auto-balancing, Tally style: the next line carries the remaining amount on the side that balances the entry, shown in italics. It keeps tracking until the user types over it, and a new auto line appears while the entry is still unbalanced (`rebalance()`).
  - "Post" is disabled when `canOnDoc` says the amount or date is outside the user's limits.
- **Payment and receipt vouchers** (`vouchers/`, routes `/accounting/vouchers/payment` and `/receipt`, `?mode=bank` for bank):
  - Cash/bank account with its live balance, a warning if it will go negative, optional payment amount, discount account and amount, and a default cost centre.
  - With a payment amount set, the last line auto-fills the remainder (the same `rebalance` idea as journals). Enter on an amount moves to the next line, adding one at the end.
  - Shortcuts are listed in the right tray (see below); Ctrl+Space jumps to narration, Ctrl+S saves and posts.
  - The recent list below is filtered by series and date range. `VoucherPrintPage` (`/accounting/journals/:id/print`) prints any journal: vouchers in an amount column with the amount in words (Taka/Paisa, crore/lakh) and signature boxes.
- **Book settings** (`settings/SettingsPage.tsx`, `/accounting/settings`) arrive with the book as `book.settings`. Entry screens use the same `allowedOn()` and `accountKind()` from `@erp/accounting-contracts` as the server:
  - Vouchers list only particulars that fit the side (no cash/bank on a payment's debit side) and only discount accounts that fit.
  - Journal entry works out each line's side from its amount, or from what the entry still needs. It lists accounts for that side; an account that breaks the rule is flagged and blocks posting.
  - Balances show only when `showBalances` is on. `negativeCash` warns, or disables posting with `block`.
- **Prefilled on vouchers:** the cash/bank account last used on that screen (`localStorage`), then the book default; the discount account; the last cost centre. The narration is written from the particulars (italic) until the user types; on focus it is selected so typing replaces it. Cost-centre fields are hidden while the book has only one.
- **Receipts & payments** (`reports/ReceiptsPaymentsPage.tsx`): side-by-side on desktop and print, stacked on phones; drills to group views and ledgers; CSV and print.
- **Page tours:** vouchers (`accounting.voucher`) and journal entry (`accounting.journal`) define their steps with `useTour`, against `data-tour` targets. "Take the tour" in the shortcuts tray replays them.
- **Right tray.** `<RightTray title>` (`components/layout/tray.tsx`) portals page help into a panel beside the page on screens ≥1360px, folds to a rail (remembered), and becomes a right sheet behind a floating button on narrower screens; `?` toggles it. List shortcuts with `ShortcutList` / `Kbd` (`Mod` = Ctrl or ⌘, `Alt` = ⌥ on a Mac).
- **Reports.** `ReportTable` renders every report-engine result. The builder edits a `ReportDefinition` and previews it through `POST /reports/run`, debounced. The client never computes figures.
- **Chart colours** are tokens `--series-1/2` in `index.css`. They were validated for colour-blind separation on light and dark surfaces. Charts always have a legend, a hover tooltip and a table view.

## The till (`features/sales/pos`)

- **Outside the shell.** `/pos` and `/pos/:registerId` are top-level routes in `app/router.tsx` with their own gate (`PosGate`): it keeps `/me` in `localStorage` so the till opens offline, and calls the API with `keepSession` so a lapsed sign-in shows "Sign in to send" instead of signing out mid-sale.
- **On the device** (`db.ts`, IndexedDB `hisabi-pos`): `kv` (register bootstrap, open shift, receipt counters, held bills), `outbox` (ops not yet sent, per user), `receipts` (for reprint).
- **Sync** (`sync.ts`): a small store read with `useSyncState()`. It sends pending ops in batches of 50 to `POST /v1/sales/sync`, drops what comes back done, marks what is refused, and stops on network or server errors until the next `online` event or 20 s tick. A malformed op that fails the whole batch is found by sending one at a time.
- **State** (`useTill.ts`): bootstrap (server first, else the device), the shift, the bill and its totals from `priceSale()` (the same function the server uses), hold/recall, and `record()`, which queues a sale, keeps the receipt and takes the stock off the device's catalog.
- **Printing** (`receipt.ts`): receipts and X/Z reports are 80 mm HTML pages printed from a hidden iframe.
- To try it offline, use `vite preview` (the dev server has no service worker).

## Purchase screens (`features/purchase`)

- **Orders** (`OrdersPages.tsx`): list with a *still to receive* filter; the editor works out totals with `lineNet`/`lineTax` from `@erp/purchase-contracts`, the same functions as the server. Detail has send, receive (batch, expiry and serials asked only for items tracked that way), close, cancel, print (A4), and the receipts with *send back* for goods not billed yet.
- **Bills and debit notes** (`BillsPages.tsx`): one editor for both. Goods come from a picker of unbilled receipt lines (or prefilled from `?order=`). Landed cost lines pick receipts from any supplier. VAT, VDS and TDS default from the receipt line and the supplier. A billed rate other than the received one shows how the stock cost will change. A debit note picks billed goods (by default those on the chosen bill) at the billed rate.
- **VDS & TDS** (`WithholdingPage.tsx`): register with filters, select certificates and record the challan; certificates print from `shared.tsx` (Mushak 6.6 layout for VDS).

## Till layout

- **Browsing**: row one is the categories (All, Popular from this device's receipts, then each category in its colour); row two shows the chosen category's sub-categories when it has any; the rest of the screen is the sellable items, everything under the category or narrowed to the sub-category. An item with sizes or colours opens a picker. Esc clears the search, then the sub-category, then the category. Search and scanning find any item. The bill is on the right; on phones a bar at the bottom shows the count and Pay and opens the bill full screen.
- Tiles show price, stock left in the selling unit (amber when low, *Out* when none) and how many are already on the bill. Bill lines have a − / + stepper; tapping the name opens price and discount (a line with no price opens by itself). Lines show qty × price; VAT and service charge are added in the totals.
- Paying: one tap on a cash amount (exact, or the next note up) records it; when paid in full, Enter completes the sale.

## Known gaps

- Only the development sign-in exists. The OIDC (PKCE) strategy will plug into `AuthStrategy`.
- Scope IDs (company, branch or location) on role assignments are typed as free text until the organisation-structure API exists.
- The main vendor chunk is about 675 kB minified (214 kB gzipped). Pages are already lazy, so splitting vendor chunks is the next step.
