// Dev-only helpers for the scripts: empty a tenant, and give it login users.
import { randomUUID } from 'node:crypto';

const SCHEMAS = ['iam', 'org', 'parties', 'accounting', 'inventory', 'sales', 'purchase'];

/** Delete every row of these tenants in every module (append-only triggers are skipped while wiping). */
export async function wipeTenants(db, tenantIds) {
  const { rows } = await db.query(
    `select table_schema s, table_name t from information_schema.columns
      where column_name = 'tenant_id' and table_schema = any($1) and table_name in (select table_name from information_schema.tables where table_type = 'BASE TABLE' and table_schema = columns.table_schema)`,
    [SCHEMAS],
  );
  await db.query('begin');
  try {
    await db.query('set local session_replication_role = replica');
    for (const { s, t } of rows) await db.query(`delete from ${s}.${t} where tenant_id = any($1)`, [tenantIds]);
    await db.query('commit');
  } catch (err) {
    await db.query('rollback');
    throw err;
  }
}

/** Create login users (idempotent); `owner: true` gives the built-in Owner role for the whole tenant. */
export async function ensureUsers(db, people) {
  await db.query(`select iam.sync_system_role($1, 'owner', 'Owner', 'Full access to everything', array['*'])`, [randomUUID()]);
  const { rows: [ownerRole] } = await db.query(`select id from iam.roles where code = 'owner' and is_system`);
  const ids = {};
  for (const p of people) {
    let id = (await db.query('select id from iam.users where tenant_id = $1 and idp_subject = $2', [p.tenant, p.subject])).rows[0]?.id;
    if (!id) {
      id = p.id ?? randomUUID();
      await db.query('insert into iam.users (id, tenant_id, idp_subject, email, display_name) values ($1, $2, $3, $4, $5)', [id, p.tenant, p.subject, p.email, p.name]);
    } else {
      await db.query('update iam.users set email = $2, display_name = $3 where id = $1', [id, p.email, p.name]);
    }
    if (p.owner) {
      await db.query(`insert into iam.role_assignments (id, tenant_id, user_id, role_id, scope_type, scope_id) values ($1, $2, $3, $4, 'tenant', null) on conflict do nothing`,
        [randomUUID(), p.tenant, id, ownerRole.id]);
    }
    ids[p.subject] = id;
  }
  return ids;
}
