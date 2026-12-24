// Applies modules/*/migrations/*.sql in order, once each, as the schema owner.
// Applied files are checksummed: editing a migration after it ran is an error, add a new file instead.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const url = process.env.MIGRATION_DATABASE_URL;
if (!url) throw new Error('MIGRATION_DATABASE_URL is not set');

// Hosts that prefix user names (cPanel: "cpuser_app") set APP_ROLE; the migrations grant to erp_app by that name.
const appRole = process.env.APP_ROLE || 'erp_app';
if (!/^[a-z_][a-z0-9_]*$/i.test(appRole)) throw new Error('APP_ROLE must be a plain role name');
// Where the bookkeeping table lives: hosts whose migration user cannot create tables in public set a schema it owns.
const meta = process.env.MIGRATIONS_SCHEMA || 'public';
if (!/^[a-z_][a-z0-9_]*$/.test(meta)) throw new Error('MIGRATIONS_SCHEMA must be a plain schema name');

// PostgreSQL 13/14 (common on shared hosting) lack UNIQUE NULLS NOT DISTINCT: there the same rule becomes a unique
// index with the nullable column coalesced. The checksum stays on the file as written.
const COMPAT_PRE15 = [{
  file: 'iam/0001_iam_core.sql',
  from: ',\n  unique nulls not distinct (user_id, role_id, scope_type, scope_id)\n);',
  to: "\n);\ncreate unique index role_assignments_user_id_role_id_scope_type_scope_id_key on iam.role_assignments (user_id, role_id, scope_type, coalesce(scope_id, '00000000-0000-0000-0000-000000000000'::uuid));",
}];

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  if (meta !== 'public') await client.query(`create schema if not exists ${meta}`);
  await client.query(`create table if not exists ${meta}.schema_migrations (
    module text not null, name text not null, checksum text not null,
    applied_at timestamptz not null default now(), primary key (module, name))`);
  await client.query(`select pg_advisory_lock(hashtext('erp.migrations'))`);
  const pre15 = Number((await client.query('show server_version_num')).rows[0].server_version_num) < 150000;

  const modulesDir = join(root, 'modules');
  let applied = 0;
  for (const mod of readdirSync(modulesDir).sort()) {
    const dir = join(modulesDir, mod, 'migrations');
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
      const body = readFileSync(join(dir, file), 'utf8');
      const sum = createHash('sha256').update(body).digest('hex');
      const { rows } = await client.query(`select checksum from ${meta}.schema_migrations where module = $1 and name = $2`, [mod, file]);
      if (rows[0]) {
        if (rows[0].checksum !== sum) throw new Error(`${mod}/${file} was modified after being applied`);
        continue;
      }
      await client.query('begin');
      try {
        // the checksum stays on the file as written; only what runs gets the host's role name
        let sql = appRole === 'erp_app' ? body : body.replace(/\berp_app\b/g, appRole);
        for (const c of pre15 ? COMPAT_PRE15.filter((c) => c.file === `${mod}/${file}`) : []) {
          if (!sql.includes(c.from)) throw new Error(`${mod}/${file}: compatibility rewrite no longer matches`);
          sql = sql.replace(c.from, c.to);
        }
        await client.query(sql);
        await client.query(`insert into ${meta}.schema_migrations (module, name, checksum) values ($1, $2, $3)`, [mod, file, sum]);
        await client.query('commit');
        console.log(`applied ${mod}/${file}`);
        applied++;
      } catch (err) {
        await client.query('rollback');
        throw new Error(`${mod}/${file} failed: ${err.message}`, { cause: err });
      }
    }
  }
  console.log(applied ? `${applied} migration(s) applied` : 'database is up to date');
} finally {
  await client.end();
}
