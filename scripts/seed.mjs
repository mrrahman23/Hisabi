// Development seed: two tenants and a few users, so you can log in and test isolation.
// Idempotent. Run `pnpm dev:token dev-owner` afterwards to get a token.
import pg from 'pg';
import { v7 as uuid } from 'uuid';

if (process.env.NODE_ENV === 'production') throw new Error('Refusing to seed in production');
const url = process.env.MIGRATION_DATABASE_URL;
if (!url) throw new Error('MIGRATION_DATABASE_URL is not set');

// Fixed ids keep dev tokens and bookmarks stable across re-seeds.
const TENANT_A = '01930000-0000-7000-8000-00000000000a';
const TENANT_B = '01930000-0000-7000-8000-00000000000b';

const people = [
  { subject: 'dev-owner', tenant: TENANT_A, email: 'arif.hossain@shaplamart.example', name: 'Arif Hossain', owner: true },
  { subject: 'dev-clerk', tenant: TENANT_A, email: 'mitu.akter@shaplamart.example', name: 'Mitu Akter', owner: false },
  { subject: 'dev-other-owner', tenant: TENANT_B, email: 'owner@other.example', name: 'Other Organization Owner', owner: true },
];

const client = new pg.Client({ connectionString: url });
await client.connect();
try {
  await client.query('begin');
  // Same definition the API syncs from the IAM manifest at boot.
  await client.query(`select iam.sync_system_role($1, 'owner', 'Owner', 'Full access to everything', array['*'])`, [uuid()]);
  const { rows: [owner] } = await client.query(`select id from iam.roles where code = 'owner' and is_system`);

  for (const p of people) {
    const existing = await client.query('select id from iam.users where tenant_id = $1 and idp_subject = $2', [p.tenant, p.subject]);
    let userId = existing.rows[0]?.id;
    if (!userId) {
      userId = uuid();
      await client.query(
        `insert into iam.users (id, tenant_id, idp_subject, email, display_name) values ($1, $2, $3, $4, $5)`,
        [userId, p.tenant, p.subject, p.email, p.name],
      );
    }
    if (p.owner) {
      await client.query(
        `insert into iam.role_assignments (id, tenant_id, user_id, role_id, scope_type, scope_id)
         values ($1, $2, $3, $4, 'tenant', null) on conflict do nothing`,
        [uuid(), p.tenant, userId, owner.id],
      );
    }
    console.log(`${p.subject.padEnd(16)} tenant=${p.tenant} user=${userId}${p.owner ? '  (Owner)' : ''}`);
  }
  await client.query('commit');
} catch (err) {
  await client.query('rollback');
  throw err;
} finally {
  await client.end();
}
