# Hisabi ERP: notes for Claude

Monorepo. **apps/web**: React 19, Vite 8, Tailwind v4, Radix, react-router, react-query. **apps/api**: NestJS host.
**modules/** (accounting, inventory, iam, org, parties, purchase, sales) are Nest modules. **packages/*-contracts** hold the zod contracts.
Modules talk only through `*_API` contracts (INVENTORY_API, PARTIES_API, …), never another module's tables. Purchase depends on inventory, so inventory must not import purchase.

## Run locally (no Docker)
1. DB: `cd ~/.hisabi-devdb && node start.mjs` (run in background): embedded Postgres 17 on :5433, data in `~/.hisabi-devdb/data`.
   If it prints FRESH DATABASE, run `npm run db:migrate && npm run db:seed`, then start the API and run `npm run demo`.
2. API: `npm run dev` at the repo root (background) on :3000. Running `npx tsc -b` at the root rebuilds dist, and node --watch restarts the API.
3. Web: the user runs Vite on :5173; don't start it. Sign in by clicking "Nusrat Jahan" (Owner) on the login page.

## Deploy
cPanel guide: `deploy/cpanel/README.md`; `node deploy/cpanel/build.mjs` makes the upload zip (API bundled with esbuild, no node_modules needed). With `WEB_DIST` set, the API also serves the built web app (one Node app). `scripts/migrate.mjs` accepts `APP_ROLE` and `MIGRATIONS_SCHEMA` for hosts that prefix user names. Hosts may run PostgreSQL 13: avoid PG14+ SQL (e.g. NULLS NOT DISTINCT, MERGE, any_value); migrate.mjs has a COMPAT_PRE15 rewrite for the one existing case. `deploy/cpanel/export-db.mjs <app> <owner>` dumps the local DB for the server (pg_dump 17 from `brew install postgresql@17`).
## Checks
- Web types: `cd apps/web && npx tsc -p tsconfig.json --noEmit`
- API and modules: `npx tsc -b` at the root
- `npm run smoke` (API must be running; 108 checks)
- Browser: import playwright from `/Users/mrrahman/.npm/_npx/cf99be9577e05ac3/node_modules/playwright/index.mjs` and launch with
  `executablePath: ~/Library/Caches/ms-playwright/chromium_headless_shell-1259/chrome-headless-shell-mac-arm64/chrome-headless-shell`.
  To get the API token, read the `authorization` header from page requests after signing in. Look at every screenshot.

## API conventions
- Wrap DB work in `db.withTenant(ctx, tx => …)`. Row access: `canOn(ability, 'perm', placeOf(row))`. Inventory store scope: `this.stores.ids(tx, ability, perm, p)`.
- Validate with `ZodPipe(schema)`. Declare static routes (`last-prices`, `on-order`, `health`) **before** `:id`.
- Migrations: `modules/*/migrations/NNNN_name.sql`, applied with `npm run db:migrate`. Every new table needs an RLS `tenant_isolation` policy and grants to `erp_app`.
- Items: `salePrice` is per sales unit, so divide by the sales-unit factor to get a base-unit price. `stockMode` is `stocked | made_on_sale | service`.

## Web conventions
- Design tokens are in `src/index.css`: shadow-card, rounded-card, bg-raised, --primary (accent presets via `data-accent`), --series-1/2, --seq-1..5, --success/warning/destructive.
- Charts are hand-built SVG in `src/components/charts.tsx`: ChartCard, BarList, GroupedBars, TrendArea, StripedBars, DailyBars, TickGauge, Sparkline, WeekHeatmap, SegmentBar.
  Charts need a legend when there are 2+ series and a table view; status colours always come with an icon and a label.
- Motion is in `src/lib/motion.ts` (useEntrance with `data-enter`, CountUp) and the `.anim-*` classes. All of it respects prefers-reduced-motion.
- Grids: use `grid-cols-1` / `minmax(0,…)` so 390px phones don't overflow.
- In zsh, quote globs and URLs that contain `?`. macOS has no `timeout` command.
