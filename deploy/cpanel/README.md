# Deploy Hisabi to cPanel (client demo)

One cPanel **Node.js app** (cPanel → Setup Node.js App) runs the API and serves the web app from the same address. It uses a cPanel **PostgreSQL** database and has demo sign-in switched on, so it is for showing demo data only.

You need: PostgreSQL **15 or newer**, Node.js **22.12 or newer** (Setup Node.js App offers 22.24.0), and Terminal or SSH access.
Below, `CPUSER` is your cPanel user name and `demo.example.com` is the address you choose.

## 1. Subdomain and HTTPS
cPanel → **Domains** → Create a new domain, e.g. `demo.example.com`. Wait for **SSL/TLS Status** to show an AutoSSL certificate.

## 2. Database
cPanel → **PostgreSQL Databases**:
1. Create a database named `hisabi`. It becomes `CPUSER_hisabi`.
2. Create two users, `owner` and `app`. They become `CPUSER_owner` and `CPUSER_app`.
   Use long passwords made of **letters and digits only**, because they go into a URL.
3. Under "Add user to database", add **both** users to `CPUSER_hisabi`.

Check the server version in **Terminal**. If it is below 15, stop here and ask your host to upgrade it.
```
psql -h localhost -U CPUSER_owner CPUSER_hisabi -c 'show server_version'
```

## 3. Node.js app
cPanel → **Setup Node.js App** → **Create Application**. Fill in:

| Field | Value |
|---|---|
| Node.js version | 22.24.0 (or any 22.12+) |
| Application mode | **Development**. It sets `NODE_ENV`, and demo sign-in refuses to run in Production. |
| Application root | `hisabi-app` (becomes `/home/CPUSER/hisabi-app`) |
| Application URL | `demo.example.com`, path left empty |
| Application startup file | `app.js` |
| Environment variables | none (the settings file in step 5 holds them) |

Click **Create**. At the top of the app's page, copy the **"Enter to the virtual environment"** command. It looks like
`source /home/CPUSER/nodevenv/hisabi-app/22/bin/activate && cd /home/CPUSER/hisabi-app`.
Don't click "Run NPM Install"; the code has its own setup (step 4).

## 4. Get the code and build it (Terminal)
```
source ~/nodevenv/hisabi-app/22/bin/activate     # the command from step 3, without the "cd" part
node -v                                          # should print v22.12 or newer
cd ~
git clone -b feature/insights-and-restyle https://github.com/mrrahman23/Hisabi.git hisabi
cd ~/hisabi
npx -y pnpm@12.29.0 install --frozen-lockfile
npx -y pnpm@12.29.0 run build                        # API and modules
npx -y pnpm@12.29.0 --filter @erp/web run build      # web app → apps/web/dist
cp deploy/cpanel/app.cjs ~/hisabi-app/app.js         # replaces cPanel's sample app.js
echo '{"name":"hisabi-app","private":true,"type":"commonjs"}' > ~/hisabi-app/package.json
```
The code is cloned to `~/hisabi`, outside the app root, on purpose: CloudLinux manages `node_modules` in the app root itself.
The app root only holds the start file, which loads the code from `~/hisabi`.

If the web build is killed for using too much memory, build it on your own computer instead:
run `cd apps/web && npx vite build`, zip `apps/web/dist`, and upload and extract it to `~/hisabi/apps/web/dist` with File Manager.

## 5. Settings file
Create `~/hisabi/.env`. You can generate the secret with `openssl rand -hex 32`.
```
NODE_ENV=development
PORT=3000
DATABASE_URL=postgres://CPUSER_app:APP_PASSWORD@localhost:5432/CPUSER_hisabi
MIGRATION_DATABASE_URL=postgres://CPUSER_owner:OWNER_PASSWORD@localhost:5432/CPUSER_hisabi
APP_ROLE=CPUSER_app
MIGRATIONS_SCHEMA=hisabi_meta
CORS_ORIGINS=https://demo.example.com
DEV_AUTH=true
DEV_JWT_SECRET=PASTE_64_HEX_CHARACTERS
```
- `APP_ROLE` lets the database setup grant access to cPanel's prefixed user name.
- `MIGRATIONS_SCHEMA` is needed because cPanel users may not create tables in the `public` schema.

## 6. Create the tables and the starting users
```
source ~/nodevenv/hisabi-app/22/bin/activate
cd ~/hisabi
node --env-file=.env scripts/migrate.mjs
node --env-file=.env scripts/seed.mjs
```

## 7. Start it
In cPanel → **Setup Node.js App**, click the **restart** icon on the app's row (or **Restart** on its page).
- Open `https://demo.example.com/health`; it should answer `{"status":"ok"…}`.
- Then open `https://demo.example.com`.

## 8. Demo data
```
cd ~/hisabi
SMOKE_BASE_URL=https://demo.example.com node --env-file=.env scripts/demo.mjs
```
Sign in by clicking **Nusrat Jahan** (Owner). The other demo users show other roles.

## Updating later
```
source ~/nodevenv/hisabi-app/22/bin/activate && cd ~/hisabi
git pull
npx -y pnpm@12.29.0 install --frozen-lockfile
npx -y pnpm@12.29.0 run build && npx -y pnpm@12.29.0 --filter @erp/web run build
node --env-file=.env scripts/migrate.mjs
```
Then click **restart** in cPanel → Setup Node.js App.

## Good to know
- **Anyone with the address can sign in as any demo user.** Share it only with the client, keep demo data only, and delete the app when the demo is over.
- Don't put cPanel "Directory Privacy" (a password prompt) on this site. It uses the same Authorization header as the app's sign-in, so the app stops working.
- If start-up fails, Development mode shows the error in the browser. To test it from Terminal: `cd ~ && node ~/hisabi-app/app.js` (press Ctrl+C after it says "API listening").
- Leave your other Node.js apps alone; this one has its own folder, database and settings.
- The GitHub repository is public, so anyone can read the code.
