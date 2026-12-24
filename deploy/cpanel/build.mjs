// Builds deploy/cpanel/out/hisabi-app.zip: everything a cPanel Node.js app needs, ready to upload and extract into
// its Application root. No npm install on the server: the API and the scripts are bundled into plain .cjs/.mjs files
// (no native add-ons), so a zip made on a Mac runs on the Linux server.
//   node deploy/cpanel/build.mjs
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
const out = join(root, 'deploy/cpanel/out');
const app = join(out, 'hisabi-app');
const run = (cmd, args, cwd = root) => execFileSync(cmd, args, { cwd, stdio: 'inherit' });

rmSync(out, { recursive: true, force: true });
mkdirSync(join(app, 'scripts'), { recursive: true });

console.log('1/4 compiling the API and modules');
run('npx', ['tsc', '-b']);
console.log('2/4 building the web app');
run('npx', ['vite', 'build'], join(root, 'apps/web'));
cpSync(join(root, 'apps/web/dist'), join(app, 'web'), { recursive: true });

console.log('3/4 bundling the API and scripts');
// Nest loads these only if installed (inside try/catch); pg-native only when asked for. Left out on purpose.
const optional = ['@nestjs/microservices', '@nestjs/microservices/*', '@nestjs/websockets', '@nestjs/websockets/*', 'class-transformer', 'class-transformer/*', 'class-validator', '@fastify/static', '@nestjs/platform-fastify', 'pg-native'];
const esbuild = (entry, outfile, format) => run('npx', ['-y', 'esbuild@0.28.2', entry, '--bundle', '--platform=node', '--target=node22', `--format=${format}`, `--outfile=${outfile}`, '--log-level=warning', '--keep-names',
  ...optional.map((m) => `--external:${m}`),
  ...(format === 'esm' ? ['--banner:js=import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);'] : [])]);
esbuild('apps/api/dist/main.js', join(app, 'server.cjs'), 'cjs');
for (const s of ['migrate', 'seed', 'demo']) esbuild(`scripts/${s}.mjs`, join(app, 'scripts', `${s}.mjs`), 'esm');
for (const mod of readdirSync(join(root, 'modules'))) {
  const dir = join(root, 'modules', mod, 'migrations');
  if (existsSync(dir)) cpSync(dir, join(app, 'modules', mod, 'migrations'), { recursive: true });
}

console.log('4/4 start file, settings template, zip');
writeFileSync(join(app, 'package.json'), JSON.stringify({ name: 'hisabi-app', private: true, type: 'commonjs' }, null, 2) + '\n');
writeFileSync(join(app, 'app.js'), `// cPanel Node.js app start file (Passenger runs app.js). Settings come from .env next to it;
// values set in the cPanel screen win. The API also serves the web app from ./web.
const { existsSync } = require('node:fs');
const { join } = require('node:path');
const env = join(__dirname, '.env');
if (existsSync(env)) process.loadEnvFile(env);
process.env.WEB_DIST ||= join(__dirname, 'web');
require('./server.cjs');
`);
writeFileSync(join(app, '.env.example'), `# Copy to .env and fill in. Passwords: letters and digits only (they go into a URL).
NODE_ENV=development
PORT=3000
DATABASE_URL=postgres://CPUSER_app:APP_PASSWORD@127.0.0.1:5432/CPUSER_hisabi
MIGRATION_DATABASE_URL=postgres://CPUSER_owner:OWNER_PASSWORD@127.0.0.1:5432/CPUSER_hisabi
APP_ROLE=CPUSER_app
MIGRATIONS_SCHEMA=hisabi_meta
CORS_ORIGINS=https://demo.example.com
DEV_AUTH=true
DEV_JWT_SECRET=PASTE_64_HEX_CHARACTERS
`);
run('zip', ['-qr', '../hisabi-app.zip', '.'], app);
console.log(`done: ${join(out, 'hisabi-app.zip')}`);
