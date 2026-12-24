# Deploy Hisabi to cPanel (client demo)

You build one zip on your own computer and extract it into a cPanel Node.js app. The server needs no `npm install` and no build.
The app serves the API and the web pages from one address. It has demo sign-in switched on, so it is for showing demo data only.

You need: PostgreSQL **13 or newer**, Node.js **22.12 or newer** (Setup Node.js App offers 22.24.0), and Terminal or SSH access.
Below, `CPUSER` is your cPanel user name, `demo.example.com` is the app's address, and `APPROOT` is the app's Application root folder.

## 1. Build the zip (your computer)
```
node deploy/cpanel/build.mjs
```
This makes `deploy/cpanel/out/hisabi-app.zip` (about 6 MB). It contains:
- `app.js`: the start file
- `server.cjs`: the whole API in one file
- `web/`: the web app
- `scripts/`: database setup and demo data
- `modules/*/migrations/`: the table definitions
- `.env.example`: a settings template

## 2. Database (cPanel → PostgreSQL Databases)
1. Create a database named `hisabi`. It becomes `CPUSER_hisabi`.
2. Create two users, `owner` and `app`. They become `CPUSER_owner` and `CPUSER_app`.
   Use long passwords made of **letters and digits only**, because they go into a URL.
3. Under "Add user to database", add **both** users to the database.

## 3. Node.js app (cPanel → Setup Node.js App → Create Application)

| Field | Value |
|---|---|
| Node.js version | 22.24.0 |
| Application mode | **Development**. Demo sign-in refuses to run in Production. |
| Application root | e.g. `demo.example.com/app` (this is `APPROOT`) |
| Application URL | `demo.example.com`, path left empty |
| Application startup file | `app.js` |
| Environment variables | none (they go in `.env`, step 5) |

If the app already exists, open it with the pencil icon and check these values, especially the mode and the startup file.
Don't click "Run NPM Install"; nothing needs installing.

## 4. Upload (cPanel → File Manager)
1. Open `APPROOT` and delete what cPanel put there (a sample `app.js`, `public`, `tmp`).
2. **Upload** `hisabi-app.zip`, then right-click it → **Extract**, into `APPROOT` itself.
   `app.js` must end up directly in `APPROOT`, not in a subfolder.
3. Delete the zip.

## 5. Settings
In File Manager, turn on "Show Hidden Files" in Settings. Copy `.env.example` to `.env` in `APPROOT` and fill it in:
```
NODE_ENV=development
PORT=3000
DATABASE_URL=postgres://CPUSER_app:APP_PASSWORD@127.0.0.1:5432/CPUSER_hisabi
MIGRATION_DATABASE_URL=postgres://CPUSER_owner:OWNER_PASSWORD@127.0.0.1:5432/CPUSER_hisabi
APP_ROLE=CPUSER_app
MIGRATIONS_SCHEMA=hisabi_meta
CORS_ORIGINS=https://demo.example.com
DEV_AUTH=true
DEV_JWT_SECRET=PASTE_64_HEX_CHARACTERS
```
Use `127.0.0.1`, not `localhost`: `localhost` can resolve to the IPv6 address `::1`, which cPanel's Postgres usually refuses ("no pg_hba.conf entry"). If `127.0.0.1` is refused too, write the URLs as `postgres://USER:PASSWORD@/DBNAME?host=/var/run/postgresql`. Copy the user and database names exactly as cPanel → PostgreSQL Databases lists them, because cPanel adds your account name in front.
For `DEV_JWT_SECRET`, run `openssl rand -hex 32` in Terminal, or type any 64 letters and digits.

## 6. Create the tables and the starting users (Terminal)
On the app's page in Setup Node.js App, copy the **"Enter to the virtual environment"** command and run it. It starts with `source /home/CPUSER/nodevenv/…`.
Then:
```
cd ~/APPROOT
node -v                                         # v22.12 or newer
psql -h 127.0.0.1 -U CPUSER_owner CPUSER_hisabi -c 'show server_version'   # 13 or newer
node --env-file=.env scripts/migrate.mjs        # ends with "27 migration(s) applied"
node --env-file=.env scripts/seed.mjs
```

## 7. Start it
In Setup Node.js App, click **Restart** on the app.
- Open `https://demo.example.com/health`; it should answer `{"status":"ok"}`.
- Then open `https://demo.example.com`.

## 8. Demo data (Terminal, same folder)
```
SMOKE_BASE_URL=https://demo.example.com node --env-file=.env scripts/demo.mjs
```
Sign in by clicking **Nusrat Jahan** (Owner). The other demo users show other roles.

## Instead of steps 6 and 8: copy your local database
This loads an exact copy of your local data, tables included. It **replaces** whatever Hisabi already has in the server database.
1. On your computer (needs `brew install postgresql@17`):
   ```
   node deploy/cpanel/export-db.mjs CPUSER_app CPUSER_owner
   ```
   This makes `deploy/cpanel/out/hisabi-data.sql.gz`.
2. Upload it to `APPROOT` with File Manager.
3. In Terminal, after the virtual-environment command:
   ```
   cd ~/APPROOT
   set -a; . ./.env; set +a
   gunzip -c hisabi-data.sql.gz | psql "$MIGRATION_DATABASE_URL" -q -v ON_ERROR_STOP=1 --single-transaction
   rm hisabi-data.sql.gz
   ```
   It is all or nothing: if any line fails, nothing changes.
4. Click **Restart**. The same demo users sign in, with the same data you see locally.

## Updating later
1. Run `node deploy/cpanel/build.mjs` again.
2. Upload and extract the new zip over `APPROOT`. Your `.env` is kept, because the zip has no `.env`.
3. In Terminal, run `node --env-file=.env scripts/migrate.mjs`.
4. Click **Restart**.

## Good to know
- **Anyone with the address can sign in as any demo user.** Share it only with the client, keep demo data only, and delete the app when the demo is over.
- Don't put cPanel "Directory Privacy" (a password prompt) on this site. It uses the same Authorization header as the app's sign-in, so the app stops working.
- If start-up fails, Development mode shows the error in the browser. To see it in Terminal: `cd ~/APPROOT && node app.js` (press Ctrl+C after it says "API listening").
- `migrate.mjs` refuses to run if a migration file was edited after it ran; add a new file instead.
