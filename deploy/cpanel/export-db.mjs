// Exports the local database (schema + data) as one SQL file that loads into a cPanel PostgreSQL database:
//   node deploy/cpanel/export-db.mjs <server app user> <server owner user>
//   e.g. node deploy/cpanel/export-db.mjs CPUSER_hisabi_app CPUSER_hisabi_owner
// Writes deploy/cpanel/out/hisabi-data.sql.gz. On the server (replaces everything Hisabi has in that database):
//   gunzip -c hisabi-data.sql.gz | psql "$MIGRATION_DATABASE_URL" -v ON_ERROR_STOP=1 --single-transaction
// Loads into PostgreSQL 13 or newer. Needs pg_dump 17 (brew install postgresql@17). Reads MIGRATION_DATABASE_URL from .env.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import pg from 'pg';

const root = join(dirname(fileURLToPath(import.meta.url)), '../..');
process.loadEnvFile(join(root, '.env'));
const [appRole, ownerRole] = process.argv.slice(2);
const name = /^[a-z_][a-z0-9_]*$/;
if (!name.test(appRole ?? '') || !name.test(ownerRole ?? '')) {
  console.error('usage: node deploy/cpanel/export-db.mjs <server app user> <server owner user>');
  process.exit(1);
}
const url = process.env.MIGRATION_DATABASE_URL;
const pgDump = process.env.PG_DUMP || '/opt/homebrew/opt/postgresql@17/bin/pg_dump';
const META = 'hisabi_meta'; // where migrate.mjs keeps its bookkeeping on the server (MIGRATIONS_SCHEMA)

const db = new pg.Client({ connectionString: url });
await db.connect();
const schemas = (await db.query(`select nspname from pg_namespace where nspname not in ('public', 'information_schema') and nspname not like 'pg\\_%' order by 1`)).rows.map((r) => r.nspname);
const applied = (await db.query('select module, name, checksum, applied_at from public.schema_migrations order by module, name')).rows;
await db.end();

// Our schemas only: the extensions and the bookkeeping table (which lives in public locally) are written by hand below.
let sql = execFileSync(pgDump, [url, '--no-owner', '--no-comments', '--clean', '--if-exists', '--quote-all-identifiers',
  ...schemas.flatMap((s) => ['--schema', s])], { maxBuffer: 1 << 30, encoding: 'utf8' });

sql = sql.split('\n')
  // psql meta-commands from newer pg_dump releases, and a setting older servers reject
  .filter((l) => !/^\\(un)?restrict\b/.test(l) && !/^SET transaction_timeout\b/.test(l))
  // local role names → the server's (only in privilege statements, never in data)
  .map((l) => (/^(GRANT|REVOKE|ALTER DEFAULT PRIVILEGES)\b/.test(l) ? l.replace(/"?erp_app"?/g, `"${appRole}"`).replace(/"?erp_owner"?/g, `"${ownerRole}"`) : l))
  .join('\n');

// PostgreSQL 13/14 lack UNIQUE NULLS NOT DISTINCT: the same rule as a unique index (works on every version)
const nnd = /ALTER TABLE ONLY "iam"\."role_assignments"\s+ADD CONSTRAINT "(role_assignments_user_id_role_id_scope_type_scope_id_key)" UNIQUE NULLS NOT DISTINCT \("user_id", "role_id", "scope_type", "scope_id"\);/;
if (!nnd.test(sql)) throw new Error('expected the role_assignments NULLS NOT DISTINCT constraint in the dump');
sql = sql.replace(nnd, `CREATE UNIQUE INDEX "$1" ON "iam"."role_assignments" ("user_id", "role_id", "scope_type", COALESCE("scope_id", '00000000-0000-0000-0000-000000000000'::uuid));`);
if (/NULLS NOT DISTINCT/i.test(sql)) throw new Error('another NULLS NOT DISTINCT is in the dump: PostgreSQL 13 cannot load it');

const lit = (v) => `'${String(v).replace(/'/g, "''")}'`;
const head = `-- Hisabi database export (${new Date().toISOString()}). Loads into an empty or older Hisabi database, replacing it.
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS btree_gist;
`;
const tail = `
-- migrate.mjs bookkeeping, so later migrations start after these
DROP SCHEMA IF EXISTS ${META} CASCADE;
CREATE SCHEMA ${META};
CREATE TABLE ${META}.schema_migrations (module text NOT NULL, name text NOT NULL, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (module, name));
INSERT INTO ${META}.schema_migrations (module, name, checksum, applied_at) VALUES
${applied.map((r) => `  (${lit(r.module)}, ${lit(r.name)}, ${lit(r.checksum)}, ${lit(r.applied_at.toISOString())})`).join(',\n')};
`;

const out = join(root, 'deploy/cpanel/out');
mkdirSync(out, { recursive: true });
const file = join(out, 'hisabi-data.sql.gz');
writeFileSync(file, gzipSync(head + sql + tail));
console.log(`schemas: ${schemas.join(', ')} | migrations: ${applied.length}`);
console.log(`done: ${file} (${(readFileSync(file).length / 1048576).toFixed(1)} MB)`);
