// End-to-end checks against a running API and database (dev only).
//   pnpm db:up && pnpm db:migrate && pnpm build && pnpm start   (another terminal)
//   pnpm smoke
// The checks run in two tenants of their own ("smoke A" and "smoke B"), emptied at the start of every
// run, so they never touch the Demo organization or the Kashful demo that people browse.
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import pg from 'pg';
import { ensureUsers, wipeTenants } from './lib/dev-tenant.mjs';

if (process.env.NODE_ENV === 'production') throw new Error('smoke tests are dev-only');
const BASE = process.env.SMOKE_BASE_URL ?? `http://localhost:${process.env.PORT ?? 3000}`;
const TENANT_A = '01930000-0000-7000-8000-0000000005a0';
const TENANT_B = '01930000-0000-7000-8000-0000000005b0';
// the logins the checks act as (dev subjects; not offered on the login page)
const SUBJECT = { owner: 'dev-smoke-owner', clerk: 'dev-smoke-clerk', other: 'dev-smoke-other' };
const run = Date.now().toString(36);

const token = (sub) =>
  new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject(sub).setIssuer('erp-dev').setAudience('erp-api')
    .setIssuedAt().setExpirationTime('10m').sign(new TextEncoder().encode(process.env.DEV_JWT_SECRET));

const T = { owner: await token(SUBJECT.owner), clerk: await token(SUBJECT.clerk), other: await token(SUBJECT.other) };

async function call(who, method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { ...(who ? { authorization: `Bearer ${T[who]}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null };
}

let passed = 0;
async function check(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ok   ${name}`);
  } catch (err) {
    console.error(`  FAIL ${name}\n       ${err.message.split('\n').join('\n       ')}`);
    process.exitCode = 1;
  }
}
const expectStatus = (r, s) => assert.equal(r.status, s, `expected ${s}, got ${r.status}: ${JSON.stringify(r.body)}`);

const ownerDb = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
const appDb = new pg.Client({ connectionString: process.env.DATABASE_URL });
await ownerDb.connect();
await appDb.connect();
// a clean start every run: empty both smoke tenants, then their three users
await wipeTenants(ownerDb, [TENANT_A, TENANT_B]);
const made = await ensureUsers(ownerDb, [
  { subject: SUBJECT.owner, tenant: TENANT_A, email: 'owner@smoke.test', name: 'Smoke Owner', owner: true },
  { subject: SUBJECT.clerk, tenant: TENANT_A, email: 'clerk@smoke.test', name: 'Smoke Clerk' },
  { subject: SUBJECT.other, tenant: TENANT_B, email: 'owner@smoke-other.test', name: 'Smoke Other Owner', owner: true },
]);
// the checks below name them by role
const ids = { 'dev-owner': made[SUBJECT.owner], 'dev-clerk': made[SUBJECT.clerk], 'dev-other-owner': made[SUBJECT.other] };

console.log(`Smoke tests against ${BASE}\n`);

console.log('Authentication');
await check('health is public', async () => expectStatus(await call(null, 'GET', '/health'), 200));
await check('API requires a token', async () => expectStatus(await call(null, 'GET', '/v1/iam/me'), 401));
await check('forged token is rejected', async () => {
  const bad = await new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject(SUBJECT.owner).setIssuer('erp-dev')
    .setAudience('erp-api').setExpirationTime('5m').sign(new TextEncoder().encode('x'.repeat(40)));
  const r = await fetch(`${BASE}/v1/iam/me`, { headers: { authorization: `Bearer ${bad}` } });
  assert.equal(r.status, 401);
});

console.log('Authorization');
let me;
await check('owner sees full permissions', async () => {
  me = await call('owner', 'GET', '/v1/iam/me');
  expectStatus(me, 200);
  assert.ok(me.body.permissions.includes('iam.role:create'));
  assert.equal(me.body.tenantId, TENANT_A);
});
await check('user without roles is denied', async () => expectStatus(await call('clerk', 'GET', '/v1/iam/roles'), 403));

let accountant;
await check('owner creates a role', async () => {
  const r = await call('owner', 'POST', '/v1/iam/roles', { name: `Accountant ${run}`, permissions: ['iam.approval:read', 'iam.role:read'] });
  expectStatus(r, 201);
  accountant = r.body;
});
await check('unknown permission is rejected (typo protection)', async () =>
  expectStatus(await call('owner', 'POST', '/v1/iam/roles', { name: `Bad ${run}`, permissions: ['iam.rol:read'] }), 400));
await check('system roles cannot be edited', async () => {
  const roles = (await call('owner', 'GET', '/v1/iam/roles')).body;
  const sys = roles.find((x) => x.code === 'auditor');
  expectStatus(await call('owner', 'PATCH', `/v1/iam/roles/${sys.id}`, { name: 'Hacked' }), 403);
});
await check('assigned role takes effect', async () => {
  expectStatus(await call('owner', 'POST', `/v1/iam/users/${ids['dev-clerk']}/assignments`, { roleId: accountant.id }), 201);
  expectStatus(await call('clerk', 'GET', '/v1/iam/roles'), 200);
  expectStatus(await call('clerk', 'POST', '/v1/iam/roles', { name: `Nope ${run}` }), 403);
});

console.log('Privilege escalation');
await check('admin cannot grant permissions they do not hold', async () => {
  const roles = (await call('owner', 'GET', '/v1/iam/roles')).body;
  const admin = roles.find((x) => x.code === 'administrator');
  expectStatus(await call('owner', 'POST', `/v1/iam/users/${ids['dev-clerk']}/assignments`, { roleId: admin.id }), 201);
  expectStatus(await call('clerk', 'POST', '/v1/iam/roles', { name: `Ok ${run}`, permissions: ['iam.role:read'] }), 201);
  const esc = await call('clerk', 'POST', '/v1/iam/roles', { name: `Esc ${run}`, permissions: ['*'] });
  expectStatus(esc, 403);
  const owner = roles.find((x) => x.code === 'owner');
  expectStatus(await call('clerk', 'POST', `/v1/iam/users/${ids['dev-clerk']}/assignments`, { roleId: owner.id }), 403);
});
await check('deny policy overrides a role grant', async () => {
  expectStatus(await call('clerk', 'GET', '/v1/iam/audit'), 200);
  const p = await call('owner', 'POST', '/v1/iam/policies', { subjectType: 'user', subjectId: ids['dev-clerk'], effect: 'deny', permission: 'iam.audit:read', description: 'smoke' });
  expectStatus(p, 201);
  expectStatus(await call('clerk', 'GET', '/v1/iam/audit'), 403);
});
await check('unsafe condition operators are rejected', async () =>
  expectStatus(await call('owner', 'POST', '/v1/iam/policies', { subjectType: 'user', subjectId: ids['dev-clerk'], effect: 'deny', permission: 'iam.audit:read', conditions: { $where: 'true' } }), 400));
await check('the last Owner cannot be removed or suspended', async () => {
  const ownerAssignment = me.body.user.assignments.find((a) => a.roleName === 'Owner');
  expectStatus(await call('owner', 'DELETE', `/v1/iam/users/${ids['dev-owner']}/assignments/${ownerAssignment.id}`), 409);
  expectStatus(await call('owner', 'PATCH', `/v1/iam/users/${ids['dev-owner']}`, { status: 'suspended' }), 400);
});

console.log('Tenant isolation');
await check('another tenant cannot see or read tenant A users', async () => {
  const list = await call('other', 'GET', '/v1/iam/users');
  expectStatus(list, 200);
  assert.ok(list.body.every((u) => u.id !== ids['dev-clerk']), 'tenant A user leaked');
  expectStatus(await call('other', 'GET', `/v1/iam/users/${ids['dev-clerk']}`), 404);
  expectStatus(await call('other', 'GET', `/v1/iam/roles/${accountant.id}`), 404);
});
await check('another tenant cannot assign tenant A roles', async () =>
  expectStatus(await call('other', 'POST', `/v1/iam/users/${ids['dev-other-owner']}/assignments`, { roleId: accountant.id }), 404));
await check('database RLS hides all rows when no tenant is set', async () => {
  const none = await appDb.query('select count(*)::int as n from iam.users');
  assert.equal(none.rows[0].n, 0);
  await appDb.query('begin');
  await appDb.query(`select set_config('app.tenant_id', $1, true)`, [TENANT_B]);
  const b = await appDb.query('select tenant_id from iam.users');
  await appDb.query('commit');
  assert.ok(b.rows.length > 0 && b.rows.every((r) => r.tenant_id === TENANT_B));
});
await check('app role cannot rewrite the audit log', async () => {
  await assert.rejects(appDb.query(`update iam.audit_log set action = 'x'`), /permission denied|append-only/);
});

console.log('Approval workflow');
const docId = `EXP-${run}`;
await check('workflow applies only when its condition matches', async () => {
  const wf = await call('owner', 'POST', '/v1/iam/workflows', {
    code: 'demo-expense', name: 'Expense over 1,000', documentType: 'demo.expense',
    condition: { amount: { $gt: 1000 } },
    steps: [{ name: 'Owner approval', approverType: 'user', approverRef: ids['dev-owner'] }],
  });
  expectStatus(wf, 201);
  const small = await call('clerk', 'POST', '/v1/iam/approvals', { documentType: 'demo.expense', documentId: `${docId}-small`, snapshot: { amount: 10 } });
  expectStatus(small, 201);
  assert.equal(small.body.required, false);
});
let request;
await check('submitting a large expense creates a pending request', async () => {
  const r = await call('clerk', 'POST', '/v1/iam/approvals', { documentType: 'demo.expense', documentId: docId, snapshot: { amount: 5000 } });
  expectStatus(r, 201);
  assert.equal(r.body.required, true);
  request = r.body;
  expectStatus(await call('clerk', 'POST', '/v1/iam/approvals', { documentType: 'demo.expense', documentId: docId, snapshot: { amount: 5000 } }), 409);
});
await check('the approver sees it in their queue; others do not', async () => {
  const mine = await call('owner', 'GET', '/v1/iam/approvals?mine=true');
  assert.ok(mine.body.some((x) => x.id === request.requestId));
  const theirs = await call('clerk', 'GET', '/v1/iam/approvals?mine=true');
  assert.ok(!theirs.body.some((x) => x.id === request.requestId));
});
await check('a non-approver cannot decide', async () =>
  expectStatus(await call('clerk', 'POST', `/v1/iam/approvals/${request.requestId}/decision`, { decision: 'approve' }), 403));
await check('rejecting requires a comment', async () =>
  expectStatus(await call('owner', 'POST', `/v1/iam/approvals/${request.requestId}/decision`, { decision: 'reject' }), 400));
await check('the approver approves; a second decision is refused', async () => {
  const r = await call('owner', 'POST', `/v1/iam/approvals/${request.requestId}/decision`, { decision: 'approve' });
  expectStatus(r, 200);
  assert.equal(r.body.status, 'approved');
  expectStatus(await call('owner', 'POST', `/v1/iam/approvals/${request.requestId}/decision`, { decision: 'approve' }), 409);
});

console.log('Events and audit');
await check('outbox events are delivered', async () => {
  await new Promise((r) => setTimeout(r, 2500));
  const { rows } = await ownerDb.query('select count(*)::int as n from iam.outbox where published_at is null');
  assert.equal(rows[0].n, 0);
});
await check('audit chain is intact', async () => {
  const v = await call('owner', 'GET', '/v1/iam/audit/verify');
  expectStatus(v, 200);
  assert.equal(v.body.intact, true);
});
await check('tampering with the audit log is detected', async () => {
  // simulate an attacker with superuser access editing history directly, then restore it
  const { rows: [row] } = await ownerDb.query(`select seq, action from iam.audit_log where tenant_id = $1 order by seq limit 1`, [TENANT_A]);
  await ownerDb.query('alter table iam.audit_log disable trigger audit_log_append_only');
  try {
    await ownerDb.query(`update iam.audit_log set action = 'tampered' where seq = $1`, [row.seq]);
    const v = await call('owner', 'GET', '/v1/iam/audit/verify');
    assert.equal(v.body.intact, false);
    assert.equal(String(v.body.brokenAtSeq), String(row.seq));
  } finally {
    await ownerDb.query(`update iam.audit_log set action = $2 where seq = $1`, [row.seq, row.action]);
    await ownerDb.query('alter table iam.audit_log enable trigger audit_log_append_only');
  }
  assert.equal((await call('owner', 'GET', '/v1/iam/audit/verify')).body.intact, true);
});

/* ------------------------------------------------------------------ accounting */

console.log('Accounting: setup and journals');
const books = await call('owner', 'GET', '/v1/accounting/books');
if (!books.body?.length) expectStatus(await call('owner', 'POST', '/v1/accounting/setup', { bookName: 'Main Book' }), 201);
const today = (await call('owner', 'GET', '/v1/accounting/books')).body[0].today;
const acct = Object.fromEntries((await call('owner', 'GET', '/v1/accounting/accounts')).body.map((a) => [a.code, a]));
const ref = `smoke-${run}`;
const jv = (amount, lines = [['1110', amount, 0], ['3100', 0, amount]], extra = {}) => ({
  date: today, memo: `Smoke ${run}`, reference: ref,
  lines: lines.map(([code, debit, credit]) => ({ accountId: acct[code].id, ...(debit ? { debit } : { credit }) })),
  ...extra,
});

await check('setup is refused twice', async () => expectStatus(await call('owner', 'POST', '/v1/accounting/setup', { bookName: 'Again' }), 409));
let capital;
await check('a balanced journal posts and gets a gap-free number', async () => {
  const r = await call('owner', 'POST', '/v1/accounting/journals', jv('50000.00', undefined, { post: true }));
  expectStatus(r, 201);
  assert.equal(r.body.status, 'posted');
  assert.match(r.body.number, /^JV-\d{4}-\d{6}$/);
  capital = r.body;
});
await check('an unbalanced journal is saved as draft but cannot be posted', async () => {
  const d = await call('owner', 'POST', '/v1/accounting/journals', jv('100', [['1110', '100', 0], ['3100', 0, '90']]));
  expectStatus(d, 201);
  assert.equal(d.body.status, 'draft');
  assert.equal(d.body.number, null);
  expectStatus(await call('owner', 'POST', `/v1/accounting/journals/${d.body.id}/post`), 422);
  expectStatus(await call('owner', 'DELETE', `/v1/accounting/journals/${d.body.id}`), 204);
});
await check('group accounts cannot be posted to', async () => {
  const group = Object.values(acct).find((a) => a.isGroup);
  const r = await call('owner', 'POST', '/v1/accounting/journals', { ...jv('10'), lines: [{ accountId: group.id, debit: '10' }, { accountId: acct['3100'].id, credit: '10' }] });
  assert.ok([400, 422].includes(r.status), `got ${r.status}`);
});
await check('posted journals cannot be edited or deleted, even directly in the database', async () => {
  expectStatus(await call('owner', 'PATCH', `/v1/accounting/journals/${capital.id}`, { ...jv('1'), post: undefined, reference: 'x' }), 409);
  expectStatus(await call('owner', 'DELETE', `/v1/accounting/journals/${capital.id}`), 409);
  await assert.rejects(ownerDb.query(`update accounting.journal_lines set debit = 1 where journal_id = $1`, [capital.id]), /posted|immutable/i);
});
await check('a date outside any period, or in a closed period, cannot be posted', async () => {
  expectStatus(await call('owner', 'POST', '/v1/accounting/journals', { ...jv('10'), date: '2031-01-15', post: true }), 422);
  const periods = (await call('owner', 'GET', '/v1/accounting/periods')).body;
  const aug = periods.find((p) => p.startDate.endsWith('-08-01'));
  expectStatus(await call('owner', 'POST', `/v1/accounting/periods/${aug.id}/close`), 200);
  try {
    expectStatus(await call('owner', 'POST', '/v1/accounting/journals', { ...jv('10'), date: aug.startDate, post: true }), 422);
  } finally {
    expectStatus(await call('owner', 'POST', `/v1/accounting/periods/${aug.id}/reopen`), 200);
  }
});
await check('reversal posts an opposite entry and marks the original reversed', async () => {
  const j = (await call('owner', 'POST', '/v1/accounting/journals', jv('700', [['5220', '700', 0], ['1110', 0, '700']], { post: true }))).body;
  const rev = await call('owner', 'POST', `/v1/accounting/journals/${j.id}/reverse`, {});
  expectStatus(rev, 200);
  assert.equal(rev.body.status, 'posted');
  assert.equal(rev.body.reversalOf, j.id);
  assert.equal((await call('owner', 'GET', `/v1/accounting/journals/${j.id}`)).body.status, 'reversed');
  expectStatus(await call('owner', 'POST', `/v1/accounting/journals/${j.id}/reverse`, {}), 409);
});

// refused posts leave their drafts behind; remove them so the books stay tidy
for (const j of (await call('owner', 'GET', `/v1/accounting/journals?status=draft&search=${ref}`)).body.items) {
  await call('owner', 'DELETE', `/v1/accounting/journals/${j.id}`);
}

console.log('Accounting: vouchers');
await check('cash payment voucher with discount posts in its own series', async () => {
  const v = await call('owner', 'POST', '/v1/accounting/vouchers', {
    kind: 'payment', mode: 'cash', date: today, cashAccountId: acct['1110'].id, narration: `Smoke ${run} supplier payment`, reference: ref,
    lines: [{ accountId: acct['2110'].id, amount: '10000', description: 'Settle bill' }, { accountId: acct['5230'].id, amount: '200' }],
    discountAccountId: acct['4900'].id, discountAmount: '500',
  });
  expectStatus(v, 201);
  assert.equal(v.body.status, 'posted');
  assert.match(v.body.number, /^CP-\d{4}-\d{6}$/);
  const line = (code) => v.body.lines.find((l) => l.accountCode === code);
  assert.equal(line('2110').debit, '10000.00');
  assert.equal(line('1110').credit, '9700.00');
  assert.equal(line('4900').credit, '500.00');
});
await check('bank receipt voucher numbers as BR', async () => {
  const v = await call('owner', 'POST', '/v1/accounting/vouchers', {
    kind: 'receipt', mode: 'bank', date: today, cashAccountId: acct['1121'].id, reference: `CHQ-${run}`, narration: `Smoke ${run}`,
    lines: [{ accountId: acct['1130'].id, amount: '3000' }],
  });
  expectStatus(v, 201);
  assert.match(v.body.number, /^BR-/);
  assert.equal(v.body.lines.find((l) => l.accountCode === '1121').debit, '3000.00');
});
await check('a voucher must use the right kind of cash/bank account', async () => {
  const base = { kind: 'payment', date: today, narration: `Smoke ${run}`, lines: [{ accountId: acct['5230'].id, amount: '10' }] };
  expectStatus(await call('owner', 'POST', '/v1/accounting/vouchers', { ...base, mode: 'bank', cashAccountId: acct['1110'].id }), 422);
  expectStatus(await call('owner', 'POST', '/v1/accounting/vouchers', { ...base, mode: 'cash', cashAccountId: acct['5220'].id }), 422);
  expectStatus(await call('owner', 'POST', '/v1/accounting/vouchers', { ...base, mode: 'cash', cashAccountId: acct['1110'].id, lines: [{ accountId: acct['1110'].id, amount: '10' }] }), 400);
});
await check('voucher list filters by series', async () => {
  const r = await call('owner', 'GET', '/v1/accounting/journals?series=CP');
  expectStatus(r, 200);
  assert.ok(r.body.items.length > 0 && r.body.items.every((j) => j.series === 'CP'));
});

console.log('Accounting: settings & account rules');
const settings0 = (await call('owner', 'GET', '/v1/accounting/settings')).body;
await check('settings come with recommended defaults', async () => {
  assert.equal(typeof settings0.showBalances, 'boolean');
  assert.deepEqual(settings0.accountRules.contra, { debit: ['cash', 'bank'], credit: ['cash', 'bank'] });
});
await check('settings refuse a default account of the wrong kind', async () => {
  const bad = { ...settings0, defaults: { ...settings0.defaults, cashAccountId: acct['5220'].id } };
  expectStatus(await call('owner', 'PUT', '/v1/accounting/settings', bad), 422);
  expectStatus(await call('clerk', 'PUT', '/v1/accounting/settings', settings0), 403);
});
await check('journal types limit which accounts each side may use', async () => {
  // a payment may not debit the bank (that is a contra); a contra may not touch expenses
  const pay = await call('owner', 'POST', '/v1/accounting/journals', jv('10', [['1121', '10', 0], ['1110', 0, '10']], { journalType: 'payment' }));
  expectStatus(pay, 422);
  assert.match(JSON.stringify(pay.body), /cannot debit 1121/);
  expectStatus(await call('owner', 'POST', '/v1/accounting/journals', jv('10', [['5220', '10', 0], ['1110', 0, '10']], { journalType: 'contra' })), 422);
  expectStatus(await call('owner', 'POST', '/v1/accounting/journals', jv('10', [['1121', '10', 0], ['1110', 0, '10']], { journalType: 'contra' })), 201);
  // general journals stay open
  expectStatus(await call('owner', 'POST', '/v1/accounting/journals', jv('10', [['1121', '10', 0], ['5220', 0, '10']], { journalType: 'general' })), 201);
});
await check('negative cash can be blocked', async () => {
  expectStatus(await call('owner', 'PUT', '/v1/accounting/settings', { ...settings0, negativeCash: 'block' }), 200);
  try {
    const big = await call('owner', 'POST', '/v1/accounting/vouchers', {
      kind: 'payment', mode: 'cash', date: today, cashAccountId: acct['1110'].id, narration: `Smoke ${run} too much`,
      lines: [{ accountId: acct['5220'].id, amount: '999999999' }],
    });
    expectStatus(big, 422);
    assert.match(JSON.stringify(big.body), /below zero/);
    const left = await call('owner', 'GET', `/v1/accounting/journals?search=${encodeURIComponent(`Smoke ${run} too much`)}`);
    assert.equal(left.body.total, 0, 'a refused save & post leaves no draft');
  } finally {
    expectStatus(await call('owner', 'PUT', '/v1/accounting/settings', settings0), 200);
  }
});

await check('an account set to restrict cannot be taken past zero (plus its limit)', async () => {
  const adv = await call('owner', 'POST', '/v1/accounting/accounts', { code: `ADV-${run}`.slice(0, 20), name: `Smoke advance ${run}`, type: 'asset', balanceSetting: 'hide_restrict' });
  expectStatus(adv, 201);
  assert.equal(adv.body.balanceSetting, 'hide_restrict');
  const voucher = (kind, amount, extra = {}) => call('owner', 'POST', '/v1/accounting/vouchers', {
    kind, mode: 'cash', date: today, cashAccountId: acct['1110'].id, narration: `Smoke ${run} advance`, post: true, lines: [{ accountId: adv.body.id, amount }], ...extra,
  });
  expectStatus(await voucher('payment', '100'), 201); // advance given: 100 Dr
  const over = await voucher('receipt', '150');
  expectStatus(over, 422);
  assert.match(JSON.stringify(over.body), /would go past zero[\s\S]*at most 100\.00/);
  // a journal is held to the same limit when it is posted
  const j = await call('owner', 'POST', '/v1/accounting/journals', {
    date: today, journalType: 'receipt', memo: `Smoke ${run} adv journal`, post: true,
    lines: [{ accountId: acct['1110'].id, debit: '150' }, { accountId: adv.body.id, credit: '150' }],
  });
  expectStatus(j, 422);
  // an allowance past zero (e.g. an overdraft) is honoured
  expectStatus(await call('owner', 'PATCH', `/v1/accounting/accounts/${adv.body.id}`, { balanceLimit: '60' }), 200);
  expectStatus(await voucher('receipt', '150'), 201);
  expectStatus(await voucher('receipt', '20'), 422);
});

console.log('Accounting: receipts & payments');
await check('receipt & payment statement reconciles and shows cash, not discounts', async () => {
  const r = await call('owner', 'GET', `/v1/accounting/reports/receipts-payments?from=${today}&to=${today}`);
  expectStatus(r, 200);
  const n = (x) => Number(x);
  assert.equal((n(r.body.openingTotal) + n(r.body.receiptsTotal)).toFixed(2), (n(r.body.paymentsTotal) + n(r.body.closingTotal)).toFixed(2));
  assert.equal(r.body.grandTotal, (n(r.body.openingTotal) + n(r.body.receiptsTotal)).toFixed(2));
  const paid = r.body.payments.flatMap((g) => g.accounts);
  assert.ok(paid.some((a) => a.code === '2110'), 'supplier payment listed');
  assert.ok(!r.body.receipts.flatMap((g) => g.accounts).some((a) => a.code === '4900' && n(a.amount) === 500), 'discount is not a receipt');
  const csv = await fetch(`${BASE}/v1/accounting/reports/receipts-payments?from=${today}&to=${today}&format=csv`, { headers: { authorization: `Bearer ${T.owner}` } });
  assert.match(await csv.text(), /RECEIPTS[\s\S]*PAYMENTS/);
  expectStatus(await call('owner', 'GET', `/v1/accounting/reports/receipts-payments?from=${today}&to=2000-01-01`), 400);
});

await check('split view: each cash/bank column reconciles on its own', async () => {
  const r = (await call('owner', 'GET', `/v1/accounting/reports/receipts-payments?from=${today}&to=${today}`)).body;
  assert.equal(r.split.length, r.moneyAccounts.length);
  for (const s of r.split) {
    const a = r.moneyAccounts.find((m) => m.id === s.moneyAccountId);
    assert.equal((Number(a.opening) + Number(s.receiptsTotal)).toFixed(2), (Number(s.paymentsTotal) + Number(a.closing)).toFixed(2), `column ${a.code}`);
  }
  const split = await (await fetch(`${BASE}/v1/accounting/reports/receipts-payments?from=${today}&to=${today}&format=csv&view=split`, { headers: { authorization: `Bearer ${T.owner}` } })).text();
  assert.match(split, /Code,Particulars,.*Total/);
  const cont = await (await fetch(`${BASE}/v1/accounting/reports/receipts-payments?from=${today}&to=${today}&format=csv&view=continuous`, { headers: { authorization: `Bearer ${T.owner}` } })).text();
  assert.match(cont, /Section,Code,Account,Amount,Balance/);
});
await check('a cost centre narrows the statement to its own cash lines', async () => {
  const cc = await call('owner', 'POST', '/v1/accounting/cost-centers', { code: `S${run}`.slice(0, 20), name: `Smoke CC ${run}` });
  expectStatus(cc, 201);
  const v = await call('owner', 'POST', '/v1/accounting/vouchers', {
    kind: 'receipt', mode: 'cash', date: today, cashAccountId: acct['1110'].id, costCenterId: cc.body.id, narration: `Smoke ${run} cc`, post: true,
    lines: [{ accountId: acct['4300'].id, amount: '75' }],
  });
  expectStatus(v, 201);
  const r = (await call('owner', 'GET', `/v1/accounting/reports/receipts-payments?from=${today}&to=${today}&costCenterId=${cc.body.id}`)).body;
  assert.equal(r.receiptsTotal, '75.00');
  assert.equal(r.paymentsTotal, '0.00');
  assert.equal(r.openingTotal, '0.00');
  expectStatus(await call('owner', 'GET', `/v1/accounting/reports/receipts-payments?from=${today}&to=${today}&costCenterId=${acct['1110'].id}`), 400);
});
await check('company details for the letterhead are saved with the settings', async () => {
  const company = { name: 'Smoke Trading Ltd', address: 'House 1, Road 2\nDhaka', phone: '+880 1700 000000', email: 'accounts@example.com', taxId: '000000000-0101' };
  expectStatus(await call('owner', 'PUT', '/v1/accounting/settings', { ...settings0, company }), 200);
  try {
    assert.deepEqual((await call('owner', 'GET', '/v1/accounting/settings')).body.company, company);
  } finally {
    expectStatus(await call('owner', 'PUT', '/v1/accounting/settings', settings0), 200);
  }
});
console.log('Accounting: integrations');
await check('external documents are booked once, however often they are sent', async () => {
  const body = jv('250', [['1121', '250', 0], ['4300', 0, '250']], { post: true, externalSystem: 'smoke.pos', externalId: `INV-${run}` });
  const a = await call('owner', 'POST', '/v1/accounting/journals', body);
  const b = await call('owner', 'POST', '/v1/accounting/journals', body);
  expectStatus(a, 201);
  assert.equal(b.body.id, a.body.id);
});
await check('posting rules turn business events into journals, idempotently', async () => {
  const rule = await call('owner', 'POST', '/v1/accounting/posting-rules', {
    eventType: 'sales.invoice_issued', name: 'Sales invoice',
    definition: {
      journalType: 'sales', memo: 'Invoice {{$.number}}', reference: '{{$.number}}', date: '$.date',
      lines: [
        { side: 'debit', account: '1130', amount: '$.total' },
        { side: 'credit', account: '4100', amount: '$.net' },
        { side: 'credit', account: '2120', amount: '$.vat' },
      ],
    },
  });
  expectStatus(rule, 201);
  const ev = { eventType: 'sales.invoice_issued', eventId: `evt-${run}`, sourceSystem: 'smoke', payload: { number: `SI-${run}`, date: today, net: 1000, vat: 150, total: 1150 } };
  const a = await call('owner', 'POST', '/v1/accounting/events', ev);
  expectStatus(a, 201);
  assert.equal(a.body.journal.status, 'posted');
  assert.equal(a.body.journal.total, '1150.00');
  assert.equal(a.body.journal.lines.find((l) => l.accountCode === '2120').credit, '150.00');
  const b = await call('owner', 'POST', '/v1/accounting/events', ev);
  assert.equal(b.body.duplicate, true);
  assert.equal(b.body.journal.id, a.body.journal.id, 'retry booked a second journal');
});
await check('a rule that would not balance is refused', async () => {
  const ev = { eventType: 'sales.invoice_issued', eventId: `evt-bad-${run}`, sourceSystem: 'smoke', payload: { number: 'X', date: today, net: 1000, vat: 150, total: 999 } };
  expectStatus(await call('owner', 'POST', '/v1/accounting/events', ev), 422);
});

console.log('Accounting: permissions and approvals');
await check('users without accounting rights are denied', async () => expectStatus(await call('clerk', 'GET', '/v1/accounting/journals'), 403));
await check('large journals need approval; the approver posts them', async () => {
  const role = await call('owner', 'POST', '/v1/iam/roles', { name: `Smoke Accountant ${run}`, permissions: ['accounting.*'] });
  expectStatus(role, 201);
  expectStatus(await call('owner', 'POST', `/v1/iam/users/${ids['dev-clerk']}/assignments`, { roleId: role.body.id }), 201);
  expectStatus(await call('owner', 'POST', '/v1/iam/workflows', {
    code: 'smoke-large-journal', name: 'Journals over 900,000', documentType: 'accounting.journal',
    condition: { amount: { $gt: 900000 } },
    steps: [{ name: 'Owner approval', approverType: 'user', approverRef: ids['dev-owner'] }],
  }), 201);
  const j = await call('clerk', 'POST', '/v1/accounting/journals', jv('1000000', [['1210', '1000000', 0], ['2210', 0, '1000000']], { post: true }));
  expectStatus(j, 201);
  assert.equal(j.body.status, 'pending_approval');
  assert.equal(j.body.number, null);
  expectStatus(await call('clerk', 'POST', `/v1/iam/approvals/${j.body.approvalRequestId}/decision`, { decision: 'approve' }), 403);
  expectStatus(await call('owner', 'POST', `/v1/iam/approvals/${j.body.approvalRequestId}/decision`, { decision: 'approve' }), 200);
  let status;
  for (let i = 0; i < 20 && status !== 'posted'; i++) {
    await new Promise((r) => setTimeout(r, 300));
    status = (await call('owner', 'GET', `/v1/accounting/journals/${j.body.id}`)).body.status;
  }
  assert.equal(status, 'posted');
});
await check('small journals by the same user post directly', async () => {
  const j = await call('clerk', 'POST', '/v1/accounting/journals', jv('500', [['5230', '500', 0], ['1110', 0, '500']], { post: true }));
  expectStatus(j, 201);
  assert.equal(j.body.status, 'posted');
});

console.log('Accounting: reports');
await check('trial balance balances', async () => {
  const tb = await call('owner', 'GET', '/v1/accounting/reports/trial-balance');
  expectStatus(tb, 200);
  assert.equal(tb.body.balanced, true);
  assert.equal(tb.body.totals.debit, tb.body.totals.credit);
});
await check('balance sheet difference is zero', async () => {
  const bs = await call('owner', 'GET', '/v1/accounting/reports/balance_sheet/run');
  expectStatus(bs, 200);
  const diff = bs.body.rows.find((r) => r.key === 'difference');
  assert.equal(Number(diff.values.current), 0);
  assert.ok(Number(bs.body.rows.find((r) => r.key === 'assets').values.current) > 0);
});
await check('income statement shows revenue and net profit', async () => {
  const pl = await call('owner', 'GET', '/v1/accounting/reports/income_statement/run');
  expectStatus(pl, 200);
  const v = (k) => Number(pl.body.rows.find((r) => r.key === k).values.current);
  assert.ok(v('revenue') >= 1250);
  assert.equal(v('net_profit').toFixed(2), (v('operating_profit') - v('tax')).toFixed(2));
});
await check('ledger shows a running balance', async () => {
  const l = await call('owner', 'GET', `/v1/accounting/reports/ledger?accountId=${acct['1110'].id}`);
  expectStatus(l, 200);
  const last = l.body.entries.at(-1);
  assert.equal(last.balance, l.body.closingBalance);
});
await check('custom reports can be built, saved and exported as CSV', async () => {
  const definition = {
    title: 'Cash position', columns: [{ kind: 'period', key: 'now', period: { preset: 'all_to_date' } }],
    rows: [
      { kind: 'accounts', key: 'cash', label: 'Cash and bank', select: { subtypes: ['cash', 'bank'] }, measure: 'closing', expand: 'leaf' },
      { kind: 'accounts', key: 'ap', label: 'Payables', select: { subtypes: ['payable'] }, measure: 'closing', sign: 'credit' },
      { kind: 'formula', key: 'net', label: 'Net cash after payables', formula: 'cash - ap', emphasis: true },
    ],
  };
  const preview = await call('owner', 'POST', '/v1/accounting/reports/run', { definition });
  expectStatus(preview, 200);
  expectStatus(await call('owner', 'PUT', '/v1/accounting/reports', { code: 'smoke-cash', name: 'Cash position', definition }), 200);
  const res = await fetch(`${BASE}/v1/accounting/reports/smoke-cash/run?format=csv`, { headers: { authorization: `Bearer ${T.owner}` } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/csv/);
  assert.match(await res.text(), /Net cash after payables/);
  expectStatus(await call('owner', 'POST', '/v1/accounting/reports/run', { definition: { ...definition, rows: [{ kind: 'formula', key: 'x', label: 'x', formula: 'nope * 2' }] } }), 400);
});
await check('dashboard summarises cash, receivables and six months', async () => {
  const d = await call('owner', 'GET', '/v1/accounting/reports/dashboard');
  expectStatus(d, 200);
  assert.equal(d.body.months.length, 6);
  // receivables = closing balance of the receivable accounts
  const tb = await call('owner', 'GET', '/v1/accounting/reports/trial-balance?subtypes=receivable');
  const closing = tb.body.rows.reduce((s, r) => s + Number(r.closingDebit) - Number(r.closingCredit), 0);
  assert.equal(Number(d.body.receivables).toFixed(2), closing.toFixed(2));
});

console.log('Accounting: tenant isolation');
await check('another tenant sees none of tenant A books', async () => {
  const j = await call('other', 'GET', `/v1/accounting/journals/${capital.id}`);
  assert.ok([403, 404].includes(j.status), `got ${j.status}`);
  const l = await call('other', 'GET', `/v1/accounting/reports/ledger?accountId=${acct['1110'].id}`);
  assert.ok([403, 404].includes(l.status), `got ${l.status}`);
});
await check('accounting outbox events are delivered', async () => {
  await new Promise((r) => setTimeout(r, 2500));
  const { rows } = await ownerDb.query('select count(*)::int as n from accounting.outbox where published_at is null');
  assert.equal(rows[0].n, 0);
});

console.log('Inventory: units, lots, expiry, serials, production');
const invDay = new Date().toISOString().slice(0, 10);
const inv = {};
await check('setup adds standard units and a main store (idempotent)', async () => {
  expectStatus(await call('owner', 'POST', '/v1/inventory/setup', {}), 201);
  expectStatus(await call('owner', 'POST', '/v1/inventory/setup', {}), 201);
  const u = await call('owner', 'GET', '/v1/inventory/units');
  inv.u = Object.fromEntries(u.body.map((x) => [x.code, x.id]));
  for (const c of ['kg', 'g', 'l', 'ml', 'pcs', 'bottle']) assert.ok(inv.u[c], `unit ${c}`);
  const w = await call('owner', 'GET', '/v1/inventory/warehouses');
  inv.main = w.body.find((x) => x.isDefault).id;
  // stores are the organization's locations: a new branch with a showroom shows up as a store
  const tree = await call('owner', 'GET', '/v1/org/tree');
  expectStatus(tree, 200);
  const co = tree.body[0];
  assert.ok(co.branches.some((x) => x.locations.some((l) => l.id === inv.main)), 'main store adopted as an org location');
  const br = await call('owner', 'POST', '/v1/org/branches', { companyId: co.id, code: `BR${run}`, name: `Branch ${run}` });
  expectStatus(br, 201);
  inv.branch = br.body.id;
  const loc = await call('owner', 'POST', '/v1/org/locations', { branchId: inv.branch, code: `ST${run}`, name: `Shop ${run}`, kind: 'showroom' });
  expectStatus(loc, 201);
  const off = await call('owner', 'POST', '/v1/org/locations', { branchId: inv.branch, code: `OF${run}`, name: `Office ${run}`, kind: 'office' });
  expectStatus(off, 201);
  const w2 = (await call('owner', 'GET', '/v1/inventory/warehouses')).body;
  const shop = w2.find((x) => x.id === loc.body.id);
  assert.ok(shop, 'showroom is a store');
  assert.equal(shop.branchId, inv.branch);
  assert.equal(shop.kind, 'showroom');
  assert.ok(!w2.some((x) => x.id === off.body.id), 'an office holds no stock');
  inv.shop = shop.id;
  expectStatus(await call('owner', 'POST', '/v1/inventory/warehouses', { code: 'X', name: 'X' }), 404);
});
const item = (code, extra) => call('owner', 'POST', '/v1/inventory/items', { code: `${code}${run}`, name: `${code} ${run}`, ...extra });
const doc = (body) => call('owner', 'POST', '/v1/inventory/documents', { date: invDay, warehouseId: inv.main, ...body });
await check('kept in kg, counted in l, ml and bottles through item conversions', async () => {
  const bad = await item('BAD', { baseUnitId: inv.u.kg, conversions: [{ unitId: inv.u.bottle, qty: 750, perUnitId: inv.u.ml }] });
  expectStatus(bad, 422);
  const r = await item('OIL', { baseUnitId: inv.u.kg, tracking: 'batch', hasExpiry: true,
    conversions: [{ unitId: inv.u.l, qty: '0.92', perUnitId: inv.u.kg }, { unitId: inv.u.bottle, qty: 750, perUnitId: inv.u.ml }] });
  expectStatus(r, 201);
  inv.oil = r.body.id;
  const f = Object.fromEntries(r.body.units.map((x) => [x.code, x.factor]));
  assert.equal(f.ml, '0.00092');
  assert.equal(f.bottle, '0.69');
});
await check('stock in by batch; stock out in bottles takes the earliest expiry first', async () => {
  const a = await doc({ docType: 'receipt', partyName: 'Supplier', lines: [
    { itemId: inv.oil, unitId: inv.u.kg, qty: 100, rate: 200, batchNo: 'B1', expiryDate: '2027-06-30' },
    { itemId: inv.oil, unitId: inv.u.kg, qty: 50, rate: 220, batchNo: 'B2', expiryDate: '2027-03-31' }] });
  expectStatus(a, 201);
  assert.match(a.body.number, /^GRN-\d{4}-\d{6}$/);
  inv.grn = a.body.id;
  const noBatch = await doc({ docType: 'receipt', lines: [{ itemId: inv.oil, unitId: inv.u.kg, qty: 1, rate: 1, expiryDate: '2027-01-01' }] });
  expectStatus(noBatch, 422);
  const s = await doc({ docType: 'issue', purpose: 'sale', lines: [{ itemId: inv.oil, unitId: inv.u.bottle, qty: 10 }] });
  expectStatus(s, 201);
  inv.sale = s.body.id;
  const l = s.body.lines[0];
  assert.equal(Number(l.baseQty), 6.9);
  assert.equal(l.lots[0].batchNo, 'B2');
  assert.equal(Number(l.amount), 1518);
  const ml = await doc({ docType: 'issue', purpose: 'consumption', lines: [{ itemId: inv.oil, unitId: inv.u.ml, qty: 500 }] });
  expectStatus(ml, 201);
  assert.equal(Number(ml.body.lines[0].baseQty), 0.46);
});
await check('no negative stock: the message says how much there is', async () => {
  const r = await doc({ docType: 'issue', lines: [{ itemId: inv.oil, unitId: inv.u.kg, qty: 1000 }] });
  expectStatus(r, 422);
  assert.match(r.body.message, /^Only 142\.64 kg/);
  const b = await doc({ docType: 'issue', lines: [{ itemId: inv.oil, unitId: inv.u.kg, qty: 1, batchNo: 'B1' }] });
  expectStatus(b, 201);
  assert.equal(b.body.lines[0].lots[0].batchNo, 'B1');
});
await check('expired stock goes out only as damage', async () => {
  const milk = await item('MILK', { baseUnitId: inv.u.l, hasExpiry: true });
  inv.milk = milk.body.id;
  expectStatus(await doc({ docType: 'adjustment', lines: [{ direction: 'in', itemId: inv.milk, unitId: inv.u.l, qty: 5, rate: 80, expiryDate: '2026-01-01' }] }), 201);
  const sale = await doc({ docType: 'issue', purpose: 'sale', lines: [{ itemId: inv.milk, unitId: inv.u.l, qty: 1 }] });
  expectStatus(sale, 422);
  assert.match(sale.body.message, /expired/);
  expectStatus(await doc({ docType: 'issue', purpose: 'damage', lines: [{ itemId: inv.milk, unitId: inv.u.ml, qty: 1500 }] }), 201);
  const lots = await call('owner', 'GET', `/v1/inventory/stock/lots?itemId=${inv.milk}&expiringWithinDays=0`);
  assert.equal(Number(lots.body[0].qtyLeft), 3.5);
});
await check('serial numbers: each in stock once, sold by number, traceable', async () => {
  const ph = await item('PHONE', { baseUnitId: inv.u.pcs, tracking: 'serial' });
  inv.phone = ph.body.id;
  const r = await doc({ docType: 'receipt', lines: [{ itemId: inv.phone, unitId: inv.u.pcs, qty: 3, rate: 1000, serials: [`S1-${run}`, `S2-${run}`, `S3-${run}`] }] });
  expectStatus(r, 201);
  expectStatus(await doc({ docType: 'receipt', lines: [{ itemId: inv.phone, unitId: inv.u.pcs, qty: 1, rate: 1000, serials: [`S1-${run}`] }] }), 422);
  expectStatus(await doc({ docType: 'issue', lines: [{ itemId: inv.phone, unitId: inv.u.pcs, qty: 2, serials: [`S2-${run}`] }] }), 422);
  const sold = await doc({ docType: 'issue', purpose: 'sale', partyName: 'Rahim', lines: [{ itemId: inv.phone, unitId: inv.u.pcs, qty: 1, price: 1500, serials: [`S2-${run}`] }] });
  expectStatus(sold, 201);
  expectStatus(await doc({ docType: 'issue', lines: [{ itemId: inv.phone, unitId: inv.u.pcs, qty: 1, serials: [`S2-${run}`] }] }), 422);
  const s2 = await call('owner', 'GET', `/v1/inventory/stock/serial?serial=s2-${run}`);
  assert.equal(s2.body[0].inStock, false);
  assert.equal(s2.body[0].lastOut.number, sold.body.number);
  assert.equal(s2.body[0].lastOut.partyName, 'Rahim');
  const s1 = await call('owner', 'GET', `/v1/inventory/stock/serial?serial=S1-${run}`);
  assert.equal(s1.body[0].inStock, true);
});
await check('transfer keeps batch, expiry and cost', async () => {
  // the shop is in another branch: the stock travels and must be received there
  const t = await doc({ docType: 'transfer', toWarehouseId: inv.shop, lines: [{ itemId: inv.oil, unitId: inv.u.kg, qty: 45 }] });
  expectStatus(t, 201);
  assert.equal(t.body.status, 'in_transit');
  assert.equal(Number(t.body.lines[0].inTransitQty), 45);
  const before = await call('owner', 'GET', `/v1/inventory/stock?warehouseId=${inv.shop}`);
  assert.ok(!before.body.rows.some((x) => x.itemId === inv.oil), 'nothing at the shop until it is received');
  const r = await call('owner', 'POST', `/v1/inventory/documents/${t.body.id}/receive`, { lines: [{ lineId: t.body.lines[0].id, qty: 44 }], note: '1 kg leaked' });
  expectStatus(r, 200);
  assert.equal(r.body.status, 'posted');
  assert.equal(Number(r.body.transitLoss), 200);
  const shop = await call('owner', 'GET', `/v1/inventory/stock?warehouseId=${inv.shop}`);
  const row = shop.body.rows.find((x) => x.itemId === inv.oil);
  assert.equal(Number(row.qty), 44);
  assert.equal(Number(row.value), 42.64 * 220 + 1.36 * 200);
  const lots = await call('owner', 'GET', `/v1/inventory/stock/lots?itemId=${inv.oil}&warehouseId=${inv.shop}`);
  assert.deepEqual(lots.body.map((x) => [x.batchNo, x.expiryDate, Number(x.qtyLeft)]), [['B2', '2027-03-31', 42.64], ['B1', '2027-06-30', 1.36]]);
  expectStatus(await call('owner', 'POST', `/v1/inventory/documents/${t.body.id}/receive`, {}), 422);
});
await check('production from a recipe: components out, finished goods in at their cost', async () => {
  const flour = await item('FLOUR', { baseUnitId: inv.u.kg });
  const sugar = await item('SUGAR', { baseUnitId: inv.u.kg });
  const cake = await item('CAKE', { baseUnitId: inv.u.pcs, tracking: 'batch', hasExpiry: true, shelfLifeDays: 5 });
  expectStatus(await doc({ docType: 'receipt', lines: [{ itemId: flour.body.id, unitId: inv.u.kg, qty: 10, rate: 60 }, { itemId: sugar.body.id, unitId: inv.u.kg, qty: 5, rate: 120 }] }), 201);
  const rec = await call('owner', 'POST', '/v1/inventory/recipes', { code: `CAKE${run}`, name: 'Cake', outputItemId: cake.body.id, outputQty: 10, outputUnitId: inv.u.pcs,
    components: [{ itemId: flour.body.id, qty: 1, unitId: inv.u.kg }, { itemId: sugar.body.id, qty: 500, unitId: inv.u.g }] });
  expectStatus(rec, 201);
  const plan = await call('owner', 'GET', `/v1/inventory/recipes/${rec.body.id}/plan?qty=20&warehouseId=${inv.main}`);
  expectStatus(plan, 200);
  assert.deepEqual(plan.body.components.map((c) => [c.qty, c.unitCode]), [['2', 'kg'], ['1000', 'g']]);
  assert.equal(Number(plan.body.estimatedCost), 240);
  const p = await doc({ docType: 'production', recipeId: rec.body.id, extraCost: 100, lines: [
    ...plan.body.components.map((c) => ({ direction: 'out', itemId: c.itemId, unitId: c.unitId, qty: c.qty })),
    { direction: 'in', itemId: cake.body.id, unitId: inv.u.pcs, qty: 20, batchNo: 'C1' }] });
  expectStatus(p, 201);
  const made = p.body.lines.find((l) => l.direction === 'in');
  assert.equal(Number(made.amount), 340);
  assert.equal(made.lots[0].expiryDate, new Date(Date.parse(invDay) + 5 * 86400000).toISOString().slice(0, 10));
  inv.prd = p.body.id;
});
await check('drafts get a number only when posted; posted documents cannot be edited', async () => {
  const d = await doc({ docType: 'receipt', post: false, lines: [{ itemId: inv.oil, unitId: inv.u.kg, qty: 1, rate: 1, batchNo: 'D', expiryDate: '2027-12-31' }] });
  expectStatus(d, 201);
  assert.equal(d.body.number, null);
  const p = await call('owner', 'POST', `/v1/inventory/documents/${d.body.id}/post`);
  expectStatus(p, 200);
  assert.ok(p.body.number);
  expectStatus(await call('owner', 'DELETE', `/v1/inventory/documents/${d.body.id}`), 422);
});
await check('cancel puts stock back; stock that was used blocks cancelling its receipt', async () => {
  const blocked = await call('owner', 'POST', `/v1/inventory/documents/${inv.grn}/cancel`, { reason: 'test' });
  expectStatus(blocked, 422);
  assert.match(blocked.body.message, /already gone out/);
  const before = await call('owner', 'GET', `/v1/inventory/stock?warehouseId=${inv.main}`);
  const c = await call('owner', 'POST', `/v1/inventory/documents/${inv.sale}/cancel`, { reason: 'wrong customer' });
  expectStatus(c, 200);
  assert.equal(c.body.status, 'cancelled');
  const after = await call('owner', 'GET', `/v1/inventory/stock?warehouseId=${inv.main}`);
  const q = (r) => Number(r.body.rows.find((x) => x.itemId === inv.oil).qty);
  assert.equal(+(q(after) - q(before)).toFixed(6), 6.9);
  const led = await call('owner', 'GET', `/v1/inventory/stock/ledger?itemId=${inv.oil}&warehouseId=${inv.main}`);
  assert.equal(Number(led.body.closingQty), q(after));
  assert.ok(!led.body.rows.some((r) => r.documentId === inv.sale));
});
await check('document list filters and finds by item, batch and serial', async () => {
  const all = await call('owner', 'GET', '/v1/inventory/documents?limit=5');
  expectStatus(all, 200);
  assert.ok(all.body.total >= 10 && all.body.rows.length === 5);
  const bySerial = await call('owner', 'GET', `/v1/inventory/documents?search=s2-${run}`);
  assert.equal(bySerial.body.rows.length, 2);
  const byBatch = await call('owner', 'GET', '/v1/inventory/documents?search=b1&docType=receipt');
  assert.ok(byBatch.body.rows.some((r) => r.id === inv.grn));
  const drafts = await call('owner', 'GET', '/v1/inventory/documents?status=cancelled');
  assert.ok(drafts.body.rows.some((r) => r.id === inv.sale));
});
console.log('Inventory: business flows (bar, restaurant, requests, counts, reorder)');
await check('business type adds its units (bar: peg, case)', async () => {
  const r = await call('owner', 'PATCH', '/v1/inventory/settings', { businessType: 'bar' });
  expectStatus(r, 200);
  assert.equal(r.body.businessType, 'bar');
  const u = await call('owner', 'GET', '/v1/inventory/units');
  inv.u = Object.fromEntries(u.body.map((x) => [x.code, x.id]));
  assert.ok(inv.u.peg && inv.u.case && inv.u.lpeg);
});
await check('an item made when sold: selling 10 pegs takes 300 ml of whisky out at its cost', async () => {
  const w = await item('WHISKY', { baseUnitId: inv.u.l, conversions: [{ unitId: inv.u.bottle, qty: 750, perUnitId: inv.u.ml }, { unitId: inv.u.case, qty: 12, perUnitId: inv.u.bottle }] });
  expectStatus(w, 201);
  inv.whisky = w.body.id;
  expectStatus(await doc({ docType: 'receipt', lines: [{ itemId: inv.whisky, unitId: inv.u.case, qty: 2, rate: 24000 }] }), 201);
  const peg = await item('PEG', { baseUnitId: inv.u.pcs, stockMode: 'made_on_sale' });
  expectStatus(peg, 201);
  inv.peg = peg.body.id;
  expectStatus(await doc({ docType: 'receipt', lines: [{ itemId: inv.peg, unitId: inv.u.pcs, qty: 1, rate: 1 }] }), 422);
  const none = await doc({ docType: 'issue', purpose: 'sale', lines: [{ itemId: inv.peg, unitId: inv.u.pcs, qty: 1 }] });
  expectStatus(none, 422);
  assert.match(none.body.message, /no active recipe/);
  expectStatus(await call('owner', 'POST', '/v1/inventory/recipes', { code: `PEG${run}`, name: 'Whisky peg', outputItemId: inv.peg, outputQty: 1, outputUnitId: inv.u.pcs,
    components: [{ itemId: inv.whisky, qty: 1, unitId: inv.u.peg }] }), 201);
  const sale = await doc({ docType: 'issue', purpose: 'sale', lines: [{ itemId: inv.peg, unitId: inv.u.pcs, qty: 10, price: 450 }] });
  expectStatus(sale, 201);
  assert.equal(Number(sale.body.valueOut), 800);
  assert.equal(sale.body.lines[0].lots[0].itemName, `WHISKY ${run}`);
  const st = await call('owner', 'GET', `/v1/inventory/stock?warehouseId=${inv.main}`);
  assert.equal(Number(st.body.rows.find((x) => x.itemId === inv.whisky).qty), 17.7);
  assert.ok(!st.body.rows.some((x) => x.itemId === inv.peg), 'made-on-sale items have no stock line');
  const big = await doc({ docType: 'issue', purpose: 'sale', lines: [{ itemId: inv.peg, unitId: inv.u.pcs, qty: 1000 }] });
  expectStatus(big, 422);
  assert.match(big.body.message, /Not enough WHISKY .* for 1000 pcs of PEG/);
});
await check('daily register: count in case + bottle + ml, shortage posted as sales', async () => {
  const c = await call('owner', 'POST', '/v1/inventory/counts', { date: invDay, warehouseId: inv.main, shortageAs: 'sale',
    lines: [{ itemId: inv.whisky, entries: [{ unitId: inv.u.case, qty: 1 }, { unitId: inv.u.bottle, qty: 5 }, { unitId: inv.u.ml, qty: 300 }] }] });
  expectStatus(c, 201);
  assert.equal(c.body.status, 'draft');
  assert.equal(Number(c.body.lines[0].countedQty), 13.05);
  assert.equal(Number(c.body.lines[0].difference), -4.65);
  const p = await call('owner', 'POST', `/v1/inventory/counts/${c.body.id}/post`);
  expectStatus(p, 200);
  assert.match(p.body.number, /^CNT-/);
  assert.equal(p.body.documents.length, 1);
  assert.equal(p.body.documents[0].purpose, 'sale');
  assert.equal(Number(p.body.valueShort), 12400);
  const st = await call('owner', 'GET', `/v1/inventory/stock?warehouseId=${inv.main}`);
  assert.equal(Number(st.body.rows.find((x) => x.itemId === inv.whisky).qty), 13.05);
  expectStatus(await call('owner', 'POST', `/v1/inventory/counts/${c.body.id}/post`), 422);
});
await check('stock request from a shop, filled by transfers in transit; closes when all is sent', async () => {
  const r = await call('owner', 'POST', '/v1/inventory/requests', { date: invDay, warehouseId: inv.shop, fromWarehouseId: inv.main,
    lines: [{ itemId: inv.whisky, unitId: inv.u.l, qty: 5 }] });
  expectStatus(r, 201);
  assert.equal(r.body.status, 'open');
  assert.match(r.body.number, /^REQ-/);
  const t1 = await doc({ docType: 'transfer', toWarehouseId: inv.shop, requestId: r.body.id, lines: [{ itemId: inv.whisky, unitId: inv.u.l, qty: 3 }] });
  expectStatus(t1, 201);
  let g = await call('owner', 'GET', `/v1/inventory/requests/${r.body.id}`);
  assert.equal(g.body.status, 'open');
  assert.deepEqual([g.body.lines[0].sentQty, g.body.lines[0].outstandingQty], ['3', '2']);
  const wrong = await doc({ docType: 'transfer', warehouseId: inv.shop, toWarehouseId: inv.main, requestId: r.body.id, lines: [{ itemId: inv.oil, unitId: inv.u.kg, qty: 1 }] });
  expectStatus(wrong, 422);
  const t2 = await doc({ docType: 'transfer', toWarehouseId: inv.shop, requestId: r.body.id, lines: [{ itemId: inv.whisky, unitId: inv.u.l, qty: 2 }] });
  expectStatus(t2, 201);
  g = await call('owner', 'GET', `/v1/inventory/requests/${r.body.id}`);
  assert.equal(g.body.status, 'closed');
  assert.equal(g.body.transfers.length, 2);
  // cancelling one of them reopens it; the stock in transit goes back
  expectStatus(await call('owner', 'POST', `/v1/inventory/documents/${t2.body.id}/cancel`, { reason: 'wrong van' }), 200);
  g = await call('owner', 'GET', `/v1/inventory/requests/${r.body.id}`);
  assert.equal(g.body.status, 'open');
  const st = await call('owner', 'GET', `/v1/inventory/stock?warehouseId=${inv.main}`);
  assert.equal(Number(st.body.rows.find((x) => x.itemId === inv.whisky).qty), 10.05);
  expectStatus(await call('owner', 'POST', `/v1/inventory/documents/${t1.body.id}/receive`, {}), 200);
  const shop = await call('owner', 'GET', `/v1/inventory/stock?warehouseId=${inv.shop}`);
  assert.equal(Number(shop.body.rows.find((x) => x.itemId === inv.whisky).qty), 3);
  const rej = await call('owner', 'POST', `/v1/inventory/requests/${r.body.id}/reject`, { note: 'No more stock this week' });
  expectStatus(rej, 200);
  assert.equal(rej.body.status, 'closed');
});
await check('per-store reorder level: the shop sees what to ask for; stock by location matrix', async () => {
  expectStatus(await call('owner', 'PUT', `/v1/inventory/stock/stores/${inv.shop}/items`, { items: [{ itemId: inv.whisky, reorderLevel: 6, reorderQty: 9, binLocation: 'Bar shelf A' }] }), 200);
  const ro = await call('owner', 'GET', `/v1/inventory/stock/reorder?warehouseId=${inv.shop}`);
  expectStatus(ro, 200);
  const row = ro.body.rows.find((x) => x.itemId === inv.whisky);
  assert.ok(row && row.low);
  assert.deepEqual([Number(row.onHand), Number(row.suggestedQty), row.binLocation], [3, 9, 'Bar shelf A']);
  const m = await call('owner', 'GET', `/v1/inventory/stock/matrix?search=WHISKY ${run}`);
  expectStatus(m, 200);
  const w = m.body.rows.find((x) => x.itemId === inv.whisky);
  assert.deepEqual([Number(w.cells[inv.main].qty), Number(w.cells[inv.shop].qty), Number(w.total)], [10.05, 3, 13.05]);
});

await check('a role for one branch sees and moves stock only in that branch', async () => {
  for (const x of (await call('owner', 'GET', `/v1/iam/users/${ids['dev-clerk']}`)).body.assignments ?? []) {
    await call('owner', 'DELETE', `/v1/iam/users/${ids['dev-clerk']}/assignments/${x.id}`);
  }
  const roles = (await call('owner', 'GET', '/v1/iam/roles')).body;
  const sk = roles.find((x) => x.code === 'storekeeper');
  expectStatus(await call('owner', 'POST', `/v1/iam/users/${ids['dev-clerk']}/assignments`, { roleId: sk.id, scopeType: 'branch', scopeId: inv.branch }), 201);
  const mine = await call('clerk', 'GET', '/v1/inventory/documents?limit=100');
  expectStatus(mine, 200);
  assert.ok(mine.body.rows.length > 0 && mine.body.rows.every((r) => r.warehouseId === inv.shop || r.toWarehouseId === inv.shop), 'only documents touching the branch');
  expectStatus(await call('clerk', 'GET', `/v1/inventory/documents/${inv.grn}`), 404);
  const out = await call('clerk', 'POST', '/v1/inventory/documents', { docType: 'issue', date: invDay, warehouseId: inv.main, purpose: 'sale', lines: [{ itemId: inv.oil, unitId: inv.u.kg, qty: 1 }] });
  expectStatus(out, 403);
  const stock = await call('clerk', 'GET', '/v1/inventory/stock');
  expectStatus(stock, 200);
  const shopOil = await call('owner', 'GET', `/v1/inventory/stock?warehouseId=${inv.shop}`);
  assert.deepEqual(stock.body.rows.map((r) => [r.itemId, r.qty]), shopOil.body.rows.map((r) => [r.itemId, r.qty]));
  const lots = await call('clerk', 'GET', '/v1/inventory/stock/lots');
  assert.ok(lots.body.every((l) => l.warehouseId === inv.shop));
  // branch switcher: only that branch is offered, its company shown but not selectable
  const places = await call('clerk', 'GET', '/v1/org/places');
  expectStatus(places, 200);
  assert.equal(places.body.all, false);
  assert.deepEqual(places.body.companies.map((c) => c.selectable), [false]);
  assert.deepEqual(places.body.companies[0].branches.map((b) => [b.id, b.selectable]), [[inv.branch, true]]);
  const ownerPlaces = await call('owner', 'GET', '/v1/org/places');
  assert.equal(ownerPlaces.body.all, true);
  assert.ok(ownerPlaces.body.companies[0].branches.length > 1);
  for (const x of (await call('owner', 'GET', `/v1/iam/users/${ids['dev-clerk']}`)).body.assignments ?? []) {
    await call('owner', 'DELETE', `/v1/iam/users/${ids['dev-clerk']}/assignments/${x.id}`);
  }
});
console.log('Inventory: variants, barcodes, stock checker, sale modes');
const stockOf = async (itemId, warehouseId = inv.main) => Number((await call('owner', 'GET', `/v1/inventory/stock?warehouseId=${warehouseId}`)).body.rows.find((x) => x.itemId === itemId)?.qty ?? 0);
await check('a product\'s sizes and colours are items of their own; shared fields follow the product', async () => {
  const p = await item('POLO', { baseUnitId: inv.u.pcs, salePrice: 500, variantOptions: [{ name: 'Size', values: ['S', 'M'] }, { name: 'Colour', values: ['Red', 'Blue'] }] });
  expectStatus(p, 201);
  inv.polo = p.body.id;
  assert.equal(p.body.hasVariants, true);
  const v = await call('owner', 'POST', `/v1/inventory/items/${inv.polo}/variants`, { variants: [
    { values: { Size: 'S', Colour: 'Red' } }, { values: { size: 'm', colour: 'red' }, barcode: `890${run}1`, salePrice: 550 },
    { values: { Size: 'S', Colour: 'Blue' } }, { values: { Size: 'M', Colour: 'Blue' }, barcode: `890${run}2` }] });
  expectStatus(v, 201);
  inv.poloV = Object.fromEntries(v.body.map((x) => [x.variantLabel, x]));
  assert.deepEqual(Object.keys(inv.poloV).sort(), ['M / Blue', 'M / Red', 'S / Blue', 'S / Red']);
  assert.equal(inv.poloV['M / Red'].code, `POLO${run}-M-RED`.toUpperCase());
  assert.equal(Number(inv.poloV['M / Red'].salePrice), 550);
  assert.equal(Number(inv.poloV['S / Red'].salePrice), 500);
  expectStatus(await call('owner', 'POST', `/v1/inventory/items/${inv.polo}/variants`, { variants: [{ values: { Size: 'S', Colour: 'Red' } }] }), 409);
  expectStatus(await call('owner', 'POST', `/v1/inventory/items/${inv.polo}/variants`, { variants: [{ values: { Size: 'XL', Colour: 'Red' } }] }), 422);
  // the product holds no stock: documents ask which size/colour
  const onProduct = await doc({ docType: 'receipt', lines: [{ itemId: inv.polo, unitId: inv.u.pcs, qty: 1, rate: 300 }] });
  expectStatus(onProduct, 422);
  assert.match(onProduct.body.message, /choose which one/);
  expectStatus(await doc({ docType: 'receipt', lines: [{ itemId: inv.poloV['M / Red'].id, unitId: inv.u.pcs, qty: 5, rate: 300 }, { itemId: inv.poloV['S / Blue'].id, unitId: inv.u.pcs, qty: 2, rate: 300 }] }), 201);
  expectStatus(await doc({ docType: 'receipt', warehouseId: inv.shop, lines: [{ itemId: inv.poloV['M / Blue'].id, unitId: inv.u.pcs, qty: 3, rate: 300 }] }), 201);
  assert.equal(Number((await call('owner', 'GET', `/v1/inventory/items/${inv.polo}`)).body.onHand), 10);
  // shared fields: set on the product, copied to each variant; a variant keeps its own price
  expectStatus(await call('owner', 'PATCH', `/v1/inventory/items/${inv.polo}`, { genericName: 'Pique polo', vatCode: 'STD15' }), 200);
  const mr = (await call('owner', 'GET', `/v1/inventory/items/${inv.poloV['M / Red'].id}`)).body;
  assert.equal(mr.genericName, 'Pique polo');
  assert.equal(mr.effectiveVatCode, 'STD15');
  expectStatus(await call('owner', 'PATCH', `/v1/inventory/items/${mr.id}`, { genericName: 'Other' }), 422);
  expectStatus(await call('owner', 'PATCH', `/v1/inventory/items/${mr.id}`, { salePrice: 560 }), 200);
  // options gain values; a value in use can't go
  expectStatus(await call('owner', 'PATCH', `/v1/inventory/items/${inv.polo}`, { variantOptions: [{ name: 'Size', values: ['S'] }, { name: 'Colour', values: ['Red', 'Blue'] }] }), 422);
  expectStatus(await call('owner', 'PATCH', `/v1/inventory/items/${inv.polo}`, { variantOptions: [{ name: 'Size', values: ['S', 'M', 'L'] }, { name: 'Colour', values: ['Red', 'Blue'] }] }), 200);
  expectStatus(await call('owner', 'POST', `/v1/inventory/items/${inv.polo}/variants`, { variants: [{ values: { Size: 'L', Colour: 'Red' } }] }), 201);
  const list = await call('owner', 'GET', `/v1/inventory/items?parentId=${inv.polo}`);
  assert.equal(list.body.length, 5);
  const pick = await call('owner', 'GET', `/v1/inventory/items?search=POLO${run}&products=exclude`);
  assert.ok(pick.body.every((x) => !x.hasVariants) && pick.body.length === 5);
});
await check('extra barcodes: a carton code means 12 pieces; a barcode belongs to one item', async () => {
  const r = await item('SOAP', { baseUnitId: inv.u.pcs, barcode: `SOAP${run}`, conversions: [{ unitId: inv.u.carton, qty: 12, perUnitId: inv.u.pcs }],
    extraBarcodes: [{ barcode: `CTN${run}`, unitId: inv.u.carton, qty: 1 }, { barcode: `MFR${run}` }] });
  expectStatus(r, 201);
  inv.soap = r.body.id;
  assert.equal(r.body.extraBarcodes.length, 2);
  expectStatus(await item('SOAP2', { baseUnitId: inv.u.pcs, barcode: `CTN${run}` }), 409);
  expectStatus(await item('SOAP3', { baseUnitId: inv.u.pcs, extraBarcodes: [{ barcode: `SOAP${run}` }] }), 409);
  const found = await call('owner', 'GET', `/v1/inventory/items?search=MFR${run}`);
  assert.deepEqual(found.body.map((x) => x.id), [inv.soap]);
  const c = await call('owner', 'GET', `/v1/inventory/stock/check?code=CTN${run}`);
  expectStatus(c, 200);
  assert.equal(c.body.item.id, inv.soap);
  assert.deepEqual([c.body.scanned.unitId, c.body.scanned.qty], [inv.u.carton, '1']);
});
await check('stock checker: scan a size, see the others and every store; other branches show only in stock or not', async () => {
  const c = await call('owner', 'GET', `/v1/inventory/stock/check?code=890${run}1&warehouseId=${inv.main}`);
  expectStatus(c, 200);
  assert.equal(c.body.item.id, inv.poloV['M / Red'].id);
  assert.equal(c.body.product.id, inv.polo);
  assert.equal(c.body.variants.length, 5);
  const byLabel = Object.fromEntries(c.body.variants.map((x) => [x.label, x]));
  assert.equal(Number(byLabel['M / Red'].here), 5);
  assert.equal(Number(byLabel['M / Blue'].here), 0);
  assert.equal(Number(byLabel['M / Blue'].total), 3);
  assert.equal(c.body.stores[0].warehouseId, inv.main);
  assert.ok(c.body.stores.some((x) => x.warehouseId === inv.shop && Number(x.qty[inv.poloV['M / Blue'].id]) === 3));
  expectStatus(await call('owner', 'GET', '/v1/inventory/stock/check?code=NOPE-404'), 404);
  // someone in the shop's branch: own store in numbers, head office only "in stock"
  const roles = (await call('owner', 'GET', '/v1/iam/roles')).body;
  const sk = roles.find((x) => x.code === 'storekeeper');
  const a = await call('owner', 'POST', `/v1/iam/users/${ids['dev-clerk']}/assignments`, { roleId: sk.id, scopeType: 'branch', scopeId: inv.branch });
  expectStatus(a, 201);
  try {
    const mine = await call('clerk', 'GET', `/v1/inventory/stock/check?itemId=${inv.poloV['M / Blue'].id}&warehouseId=${inv.shop}`);
    expectStatus(mine, 200);
    const main = mine.body.stores.find((x) => x.warehouseId === inv.main);
    assert.equal(main.visible, false);
    assert.equal(main.qty[inv.poloV['M / Red'].id], true);
    assert.equal(main.qty[inv.poloV['S / Red'].id], false);
    const shop = mine.body.stores.find((x) => x.warehouseId === inv.shop);
    assert.equal(shop.qty[inv.poloV['M / Blue'].id], '3');
    const mr = mine.body.variants.find((x) => x.label === 'M / Red');
    assert.equal(Number(mr.total), 0);
    assert.equal(mr.elsewhere, true);
  } finally {
    await call('owner', 'DELETE', `/v1/iam/users/${ids['dev-clerk']}/assignments/${a.body.id}`);
  }
});
await check('sale modes: made beforehand, made when short, or made on sale in one store', async () => {
  const flour = await item('FLOURX', { baseUnitId: inv.u.kg });
  const cake = await item('TORTE', { baseUnitId: inv.u.pcs, makeIfShort: true });
  expectStatus(cake, 201);
  expectStatus(await item('TORTE2', { baseUnitId: inv.u.pcs, stockMode: 'made_on_sale', makeIfShort: true }), 400);
  expectStatus(await call('owner', 'POST', '/v1/inventory/recipes', { code: `LAYER${run}`, name: 'Torte', outputItemId: cake.body.id, outputQty: 1, outputUnitId: inv.u.pcs,
    components: [{ itemId: flour.body.id, qty: '0.5', unitId: inv.u.kg }] }), 201);
  expectStatus(await doc({ docType: 'receipt', lines: [{ itemId: flour.body.id, unitId: inv.u.kg, qty: 10, rate: 80 }, { itemId: cake.body.id, unitId: inv.u.pcs, qty: 2, rate: 100 }] }), 201);
  // 2 made, 5 sold: 2 from stock, 3 made now from 1.5 kg flour
  const s1 = await doc({ docType: 'issue', purpose: 'sale', lines: [{ itemId: cake.body.id, unitId: inv.u.pcs, qty: 5, price: 300 }] });
  expectStatus(s1, 201);
  assert.equal(await stockOf(cake.body.id), 0);
  assert.equal(await stockOf(flour.body.id), 8.5);
  assert.equal(Number(s1.body.valueOut), 200 + 120);
  // this store sells only what was made
  const put = (saleMode) => call('owner', 'PUT', `/v1/inventory/stock/stores/${inv.main}/items`, { items: [{ itemId: cake.body.id, saleMode }] });
  expectStatus(await put('stock'), 200);
  expectStatus(await doc({ docType: 'issue', purpose: 'sale', lines: [{ itemId: cake.body.id, unitId: inv.u.pcs, qty: 1 }] }), 422);
  // ...or always makes it on sale, even with cakes on the shelf; other documents still take the cake itself
  expectStatus(await put('recipe'), 200);
  expectStatus(await doc({ docType: 'receipt', lines: [{ itemId: cake.body.id, unitId: inv.u.pcs, qty: 1, rate: 100 }] }), 201);
  expectStatus(await doc({ docType: 'issue', purpose: 'sale', lines: [{ itemId: cake.body.id, unitId: inv.u.pcs, qty: 2 }] }), 201);
  assert.equal(await stockOf(cake.body.id), 1);
  assert.equal(await stockOf(flour.body.id), 7.5);
  expectStatus(await doc({ docType: 'issue', purpose: 'damage', lines: [{ itemId: cake.body.id, unitId: inv.u.pcs, qty: 1 }] }), 201);
  assert.equal(await stockOf(cake.body.id), 0);
  // reorder settings keep the mode when saved without it
  expectStatus(await call('owner', 'PUT', `/v1/inventory/stock/stores/${inv.main}/items`, { items: [{ itemId: cake.body.id, reorderLevel: 2 }] }), 200);
  const ro = await call('owner', 'GET', `/v1/inventory/stock/reorder?warehouseId=${inv.main}&all=true`);
  assert.equal(ro.body.rows.find((x) => x.itemId === cake.body.id).saleMode, 'recipe');
});
console.log('Inventory: categories, account groups and automatic posting to the books');
/** Stock journals are booked from events a moment after the document is posted. */
async function stockJournal(number, wait = 8000) {
  for (const end = Date.now() + wait; Date.now() < end; await new Promise((r) => setTimeout(r, 250))) {
    const r = await call('owner', 'GET', `/v1/accounting/journals?search=${encodeURIComponent(number)}&bookId=${inv.bookId}`);
    const j = r.body.items?.find((x) => x.reference === number && x.status !== 'reversed');
    if (j) return (await call('owner', 'GET', `/v1/accounting/journals/${j.id}`)).body;
  }
  return null;
}
async function unpostedFor(number, wait = 8000) {
  for (const end = Date.now() + wait; Date.now() < end; await new Promise((r) => setTimeout(r, 250))) {
    const r = await call('owner', 'GET', '/v1/accounting/unposted?status=open&limit=200');
    const u = r.body.items?.find((x) => x.documentNumber === number);
    if (u) return u;
  }
  return null;
}
await check('categories nest; an item takes its category\'s account group; filters include sub-categories', async () => {
  const g = await call('owner', 'POST', '/v1/inventory/account-groups', { code: `MED${run}`, name: `Medicines ${run}` });
  expectStatus(g, 201);
  inv.group = g.body.id;
  const top = await call('owner', 'POST', '/v1/inventory/categories', { name: `Medicine ${run}`, color: '#059669', accountGroupId: inv.group });
  expectStatus(top, 201);
  const mid = await call('owner', 'POST', '/v1/inventory/categories', { name: 'Tablets', parentId: top.body.id });
  const leaf = await call('owner', 'POST', '/v1/inventory/categories', { name: 'Antibiotics', parentId: mid.body.id });
  expectStatus(leaf, 201);
  expectStatus(await call('owner', 'POST', '/v1/inventory/categories', { name: 'tablets', parentId: top.body.id }), 409);
  expectStatus(await call('owner', 'PATCH', `/v1/inventory/categories/${top.body.id}`, { parentId: leaf.body.id }), 422);
  const it = await item('AMOX', { baseUnitId: inv.u.pcs, categoryId: leaf.body.id });
  expectStatus(it, 201);
  assert.equal(it.body.accountGroupId, inv.group, 'inherits the group from the top category');
  assert.equal(it.body.category, `Medicine ${run} › Tablets › Antibiotics`);
  inv.amox = it.body.id;
  const list = await call('owner', 'GET', `/v1/inventory/items?categoryId=${top.body.id}`);
  assert.deepEqual(list.body.map((x) => x.id), [inv.amox]);
  const cats = await call('owner', 'GET', '/v1/inventory/categories');
  const l = cats.body.find((c) => c.id === leaf.body.id);
  assert.equal(l.depth, 2);
  assert.equal(l.effective.color, '#059669');
  expectStatus(await call('owner', 'DELETE', `/v1/inventory/categories/${leaf.body.id}`), 409);
});
await check('a goods receipt books Dr stock / Cr GRNI to the accounts mapped for its account group', async () => {
  const ws = await call('owner', 'GET', '/v1/inventory/warehouses');
  const company = ws.body.find((w) => w.id === inv.main).companyId;
  inv.bookId = (await call('owner', 'GET', '/v1/accounting/books')).body.find((b) => b.companyId === company).id;
  const acc = await call('owner', 'POST', `/v1/accounting/accounts?bookId=${inv.bookId}`, { code: `1149${run}`.slice(0, 30), name: `Medicine stock ${run}`, type: 'asset', subtype: 'inventory' });
  expectStatus(acc, 201);
  inv.medStock = acc.body.id;
  const put = await call('owner', 'PUT', '/v1/accounting/item-accounts', { bookId: inv.bookId, cells: [{ accountGroupId: inv.group, role: 'inventory', accountId: inv.medStock }] });
  expectStatus(put, 200);
  expectStatus(await call('owner', 'PUT', '/v1/accounting/item-accounts', { bookId: inv.bookId, cells: [{ accountGroupId: inv.group, role: 'grni', accountId: inv.medStock }] }), 422);
  const grn = await doc({ docType: 'receipt', partyName: 'Square Pharma', lines: [{ itemId: inv.amox, unitId: inv.u.pcs, qty: 100, rate: 12.5 }] });
  expectStatus(grn, 201);
  const j = await stockJournal(grn.body.number);
  assert.ok(j, 'the receipt was booked');
  assert.equal(j.status, 'posted');
  assert.match(j.number, /^SJ-/);
  const dr = j.lines.find((x) => Number(x.debit) > 0);
  assert.equal(dr.accountId, inv.medStock);
  assert.equal(Number(dr.debit), 1250);
  assert.equal(j.lines.find((x) => Number(x.credit) > 0).accountCode, '2145');
});
await check('what cannot be booked waits in Unposted and is booked on retry; cancelling reverses it', async () => {
  const exp = await call('owner', 'POST', `/v1/accounting/accounts?bookId=${inv.bookId}`, { code: `5109${run}`.slice(0, 30), name: `Medicine COGS ${run}`, type: 'expense' });
  expectStatus(exp, 201);
  expectStatus(await call('owner', 'PUT', '/v1/accounting/item-accounts', { bookId: inv.bookId, cells: [{ accountGroupId: inv.group, role: 'cogs', accountId: exp.body.id }] }), 200);
  expectStatus(await call('owner', 'PATCH', `/v1/accounting/accounts/${exp.body.id}`, { isActive: false }), 200);
  const sale = await doc({ docType: 'issue', purpose: 'sale', lines: [{ itemId: inv.amox, unitId: inv.u.pcs, qty: 10, price: 20 }] });
  expectStatus(sale, 201);
  const u = await unpostedFor(sale.body.number);
  assert.ok(u, 'parked as unposted');
  assert.match(u.error, /inactive|not active/i);
  expectStatus(await call('owner', 'PATCH', `/v1/accounting/accounts/${exp.body.id}`, { isActive: true }), 200);
  const r = await call('owner', 'POST', `/v1/accounting/unposted/${u.id}/retry`);
  expectStatus(r, 200);
  assert.equal(r.body.ok, true, r.body.error);
  const j = await stockJournal(sale.body.number);
  assert.equal(j.lines.find((x) => Number(x.debit) > 0).accountId, exp.body.id);
  assert.equal(Number(j.total), 125);
  expectStatus(await call('owner', 'POST', `/v1/inventory/documents/${sale.body.id}/cancel`, { reason: 'Keyed twice' }), 200);
  let reversed = false;
  for (const end = Date.now() + 8000; !reversed && Date.now() < end; await new Promise((res) => setTimeout(res, 250))) {
    reversed = (await call('owner', 'GET', `/v1/accounting/journals/${j.id}`)).body.status === 'reversed';
  }
  assert.ok(reversed, 'cancelling the document reversed its journal');
});

console.log('Customers & suppliers, control accounts, VAT codes');
const pt = {};
const daysAgo = (n) => new Date(Date.parse(today) - n * 86400000).toISOString().slice(0, 10);
await check('parties: starter groups, one party with both roles, codes, search and checks', async () => {
  const gs = await call('owner', 'GET', '/v1/parties/groups');
  expectStatus(gs, 200);
  assert.ok(gs.body.some((g) => g.code === 'CUST' && g.kind === 'customer') && gs.body.some((g) => g.code === 'SUPP' && g.kind === 'supplier'));
  const cg = await call('owner', 'POST', '/v1/parties/groups', { code: `DIST${run}`, name: `Distributors ${run}`, kind: 'customer' });
  const sg = await call('owner', 'POST', '/v1/parties/groups', { code: `PACK${run}`, name: `Packaging suppliers ${run}`, kind: 'supplier' });
  expectStatus(cg, 201);
  expectStatus(sg, 201);
  pt.cg = cg.body.id;
  pt.sg = sg.body.id;
  expectStatus(await call('owner', 'POST', '/v1/parties/groups', { code: `dist${run}`, name: 'Again', kind: 'customer' }), 409);
  expectStatus(await call('owner', 'POST', '/v1/parties', { name: 'Nobody' }), 400);
  expectStatus(await call('owner', 'POST', '/v1/parties', { name: 'Wrong group', isCustomer: true, customerGroupId: pt.sg }), 422);
  const both = await call('owner', 'POST', '/v1/parties', {
    name: `Rahman Traders ${run}`, isCustomer: true, isSupplier: true, customerGroupId: pt.cg, supplierGroupId: pt.sg, phone: `01711${run}`, creditDays: 7, creditLimit: '50000', taxId: '000123456-0101',
  });
  expectStatus(both, 201);
  assert.match(both.body.code, /^P-\d{4}$/);
  assert.equal(both.body.customerGroupName, `Distributors ${run}`);
  pt.both = both.body.id;
  const cust = await call('owner', 'POST', '/v1/parties', { name: `Walk-in account ${run}`, isCustomer: true, customerGroupId: pt.cg });
  assert.match(cust.body.code, /^C-\d{4}$/);
  pt.cust = cust.body.id;
  // an update changes only what is sent
  const phone = await call('owner', 'PATCH', `/v1/parties/${pt.cust}`, { phone: `01811${run}`.slice(0, 20) });
  expectStatus(phone, 200);
  assert.deepEqual([phone.body.isCustomer, phone.body.customerGroupId], [true, pt.cg]);
  const found = await call('owner', 'GET', `/v1/parties?search=01711${run}`);
  assert.deepEqual(found.body.items.map((p) => p.id), [pt.both]);
  assert.equal((await call('owner', 'GET', `/v1/parties?kind=supplier&groupId=${pt.sg}`)).body.total, 1);
  expectStatus(await call('owner', 'PATCH', `/v1/parties/groups/${pt.cg}`, { isActive: false }), 409);
  expectStatus(await call('clerk', 'GET', '/v1/parties'), 403);
});
await check('each group has a control account; party lines find it, and a control account needs the party', async () => {
  const ar = await call('owner', 'POST', '/v1/accounting/accounts', { code: `1136${run}`.slice(0, 20), name: `Distributor debtors ${run}`, type: 'asset', subtype: 'receivable' });
  const ap = await call('owner', 'POST', '/v1/accounting/accounts', { code: `2116${run}`.slice(0, 20), name: `Packaging creditors ${run}`, type: 'liability', subtype: 'payable' });
  expectStatus(ar, 201);
  expectStatus(ap, 201);
  pt.ar = ar.body.id;
  pt.ap = ap.body.id;
  expectStatus(await call('owner', 'PUT', '/v1/accounting/party-accounts', { cells: [{ kind: 'customer', groupId: pt.cg, accountId: acct['4100'].id }] }), 422);
  expectStatus(await call('owner', 'PUT', '/v1/accounting/party-accounts', { cells: [{ kind: 'customer', groupId: pt.sg, accountId: pt.ar }] }), 422);
  const put = await call('owner', 'PUT', '/v1/accounting/party-accounts', { cells: [{ kind: 'customer', groupId: pt.cg, accountId: pt.ar }, { kind: 'supplier', groupId: pt.sg, accountId: pt.ap }] });
  expectStatus(put, 200);
  assert.ok(put.body.groups.some((g) => g.id === pt.cg));
  // a sale 40 days ago on 7 days' credit, with no account on the customer line
  const sale = await call('owner', 'POST', '/v1/accounting/journals', {
    journalType: 'sales', date: daysAgo(40), memo: `Smoke ${run} invoice`, post: true,
    lines: [{ partyId: pt.both, debit: '11500' }, { accountId: acct['4100'].id, credit: '10000' }, { accountId: acct['2120'].id, credit: '1500' }],
  });
  expectStatus(sale, 201);
  const drLine = sale.body.lines.find((l) => Number(l.debit) > 0);
  assert.equal(drLine.accountId, pt.ar, 'a party that is both is a customer on a sale');
  assert.equal(drLine.partyId, pt.both);
  // and a recent one, not yet due
  expectStatus(await call('owner', 'POST', '/v1/accounting/journals', {
    journalType: 'sales', date: today, memo: `Smoke ${run} invoice 2`, post: true, lines: [{ partyId: pt.both, debit: '2000' }, { accountId: acct['4100'].id, credit: '2000' }],
  }), 201);
  const noParty = await call('owner', 'POST', '/v1/accounting/journals', {
    journalType: 'sales', date: today, memo: 'x', lines: [{ accountId: pt.ar, debit: '10' }, { accountId: acct['4100'].id, credit: '10' }],
  });
  expectStatus(noParty, 422);
  assert.match(noParty.body.issues.join(' '), /control account; choose the customer/);
  const wrong = await call('owner', 'POST', '/v1/accounting/journals', {
    journalType: 'general', date: today, memo: 'x', lines: [{ accountId: acct['5230'].id, debit: '10', partyId: pt.both }, { accountId: acct['1110'].id, credit: '10' }],
  });
  expectStatus(wrong, 422);
  // the customer pays part by cash: a receipt voucher naming only the customer
  const rv = await call('owner', 'POST', '/v1/accounting/vouchers', {
    kind: 'receipt', mode: 'cash', date: today, cashAccountId: acct['1110'].id, narration: `Smoke ${run} collection`, lines: [{ partyId: pt.both, amount: '1500' }],
  });
  expectStatus(rv, 201);
  assert.equal(rv.body.lines.find((l) => l.partyId === pt.both).accountId, pt.ar);
  // the same party as a supplier: a purchase bill credits the supplier group's account
  const bill = await call('owner', 'POST', '/v1/accounting/journals', {
    journalType: 'purchase', date: today, memo: `Smoke ${run} cartons`, post: true, lines: [{ accountId: acct['5230'].id, debit: '800' }, { partyId: pt.both, credit: '800' }],
  });
  expectStatus(bill, 201);
  assert.equal(bill.body.lines.find((l) => l.partyId === pt.both).accountId, pt.ap);
});
await check('receivables aged by due date; the statement runs the balance', async () => {
  const r = await call('owner', 'GET', `/v1/accounting/party-balances?kind=customer&groupId=${pt.cg}`);
  expectStatus(r, 200);
  const row = r.body.rows.find((x) => x.partyId === pt.both);
  assert.equal(row.balance, '12000.00');
  // 1,500 paid goes against the oldest invoice: 10,000 of it is 33 days past due, 2,000 is not due
  assert.equal(row.ageing.d31_60, '10000.00');
  assert.equal(row.ageing.notDue, '2000.00');
  assert.equal(row.overLimit, false);
  assert.ok(!r.body.rows.some((x) => x.partyId === pt.cust), 'nothing outstanding: left out');
  assert.ok((await call('owner', 'GET', `/v1/accounting/party-balances?kind=customer&groupId=${pt.cg}&all=true`)).body.rows.some((x) => x.partyId === pt.cust));
  const pay = await call('owner', 'GET', `/v1/accounting/party-balances?kind=supplier&groupId=${pt.sg}`);
  assert.equal(pay.body.rows.find((x) => x.partyId === pt.both).balance, '800.00');
  const st = await call('owner', 'GET', `/v1/accounting/parties/${pt.both}/statement?from=${daysAgo(60)}`);
  expectStatus(st, 200);
  assert.equal(st.body.entries.length, 4);
  assert.equal(st.body.openingBalance, '0.00');
  assert.equal(st.body.closingBalance, '11200.00', 'owes 12,000 as a customer, is owed 800 as a supplier');
  assert.equal(st.body.entries[0].balance, '11500.00');
});
await check('VAT codes start with the Bangladesh rates; each code posts to the book\'s VAT accounts', async () => {
  const codes = await call('clerk', 'GET', '/v1/accounting/tax-codes');
  expectStatus(codes, 200);
  const std = codes.body.find((c) => c.code === 'STD15');
  assert.equal(std.rate, '15');
  assert.ok(codes.body.some((c) => c.code === 'EXEMPT' && c.rate === '0'));
  expectStatus(await call('owner', 'POST', '/v1/accounting/tax-codes', { code: `Z${run}`, name: 'Bad', kind: 'zero', rate: '5' }), 400);
  const t = await call('owner', 'POST', '/v1/accounting/tax-codes', { code: `T${run}`, name: `Truncated 4% ${run}`, kind: 'truncated', rate: '4' });
  expectStatus(t, 201);
  expectStatus(await call('owner', 'PATCH', `/v1/accounting/tax-codes/${t.body.id}`, { kind: 'exempt' }), 422);
  const fill = await call('owner', 'POST', '/v1/accounting/tax-codes/accounts/fill-defaults');
  expectStatus(fill, 200);
  assert.equal(fill.body.cells.find((c) => c.role === 'output' && !c.taxCodeId).accountId, acct['2120'].id);
  assert.equal(fill.body.cells.find((c) => c.role === 'input' && !c.taxCodeId).accountId, acct['1160'].id);
  expectStatus(await call('owner', 'PUT', '/v1/accounting/tax-codes/accounts', { cells: [{ taxCodeId: t.body.id, role: 'output', accountId: acct['1160'].id }] }), 422);
});
await check('stock documents name the supplier or customer; the wrong kind is refused', async () => {
  const sup = await call('owner', 'POST', '/v1/parties', { name: `Square Pharma ${run}`, isSupplier: true, supplierGroupId: pt.sg });
  expectStatus(await doc({ docType: 'receipt', partyId: pt.cust, lines: [{ itemId: inv.amox, unitId: inv.u.pcs, qty: 5, rate: 12.5 }] }), 422);
  const grn = await doc({ docType: 'receipt', partyId: sup.body.id, lines: [{ itemId: inv.amox, unitId: inv.u.pcs, qty: 5, rate: 12.5 }] });
  expectStatus(grn, 201);
  assert.equal(grn.body.partyId, sup.body.id);
  assert.equal(grn.body.partyName, `Square Pharma ${run}`);
  const list = await call('owner', 'GET', `/v1/inventory/documents?partyId=${sup.body.id}`);
  assert.deepEqual(list.body.rows.map((d) => d.id), [grn.body.id]);
});

console.log('Point of sale: registers, offline sync, sales, returns, shift journal');
const pos = {};
const PC = `P${run}`.toUpperCase();
const uuid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();
const sync = (who, ops, deviceId = `TILL-${run}`) => call(who, 'POST', '/v1/sales/sync', { deviceId, ops });
const saleOp = (extra) => ({ type: 'sale', data: { id: uuid(), registerId: pos.reg, shiftId: pos.shift, soldAt: nowIso(), businessDate: today, ...extra } });
await check('a register sells from one store; card money needs an account; one cash method', async () => {
  const bank = Object.values(acct).find((a) => a.subtype === 'bank' && !a.isGroup);
  assert.ok(bank, 'a bank account in the chart');
  const tee = await item('TEE', { baseUnitId: inv.u.pcs, salePrice: 1150, vatCode: 'STD15', variantOptions: [{ name: 'Size', values: ['S', 'M'] }] });
  expectStatus(tee, 201);
  const v = await call('owner', 'POST', `/v1/inventory/items/${tee.body.id}/variants`, { variants: [{ values: { Size: 'S' } }, { values: { Size: 'M' } }] });
  expectStatus(v, 201);
  pos.tee = tee.body.id;
  pos.S = v.body.find((x) => x.variantLabel === 'S').id;
  pos.M = v.body.find((x) => x.variantLabel === 'M').id;
  expectStatus(await doc({ docType: 'receipt', lines: [{ itemId: pos.M, unitId: inv.u.pcs, qty: 5, rate: 600 }] }), 201);
  const body = {
    code: PC, name: `Counter ${run}`, warehouseId: inv.main, pricesIncludeVat: true, roundTo: 1, maxDiscountPct: 10,
    paymentMethods: [{ code: 'cash', label: 'Cash', kind: 'cash' }, { code: 'card', label: 'Card', kind: 'card', accountId: bank.id }, { code: 'acc', label: 'On account', kind: 'account' }],
    cashReasons: [{ label: 'Petty expense', accountId: acct['5230'].id }],
  };
  expectStatus(await call('owner', 'POST', '/v1/sales/registers', { ...body, paymentMethods: [{ code: 'card', label: 'Card', kind: 'card' }, { code: 'cash', label: 'Cash', kind: 'cash' }] }), 400);
  expectStatus(await call('owner', 'POST', '/v1/sales/registers', { ...body, paymentMethods: [{ code: 'c1', label: 'Cash', kind: 'cash' }, { code: 'c2', label: 'Cash 2', kind: 'cash' }] }), 400);
  expectStatus(await call('clerk', 'POST', '/v1/sales/registers', body), 403);
  const r = await call('owner', 'POST', '/v1/sales/registers', body);
  expectStatus(r, 201);
  pos.reg = r.body.id;
  expectStatus(await call('owner', 'POST', '/v1/sales/registers', body), 409);
  assert.deepEqual(r.body.categoryIds, []);
  const menu = await call('owner', 'PATCH', `/v1/sales/registers/${pos.reg}`, { categoryIds: [inv.group ? (await call('owner', 'GET', '/v1/inventory/categories')).body[0].id : uuid()] });
  expectStatus(menu, 200);
  assert.equal(menu.body.categoryIds.length, 1);
  const b = await call('owner', 'GET', `/v1/sales/registers/${pos.reg}/bootstrap`);
  expectStatus(b, 200);
  const m = b.body.catalog.items.find((x) => x.id === pos.M);
  assert.equal(Number(m.salePrice), 1150);
  assert.equal(m.vatCode, 'STD15');
  assert.equal(Number(m.onHand), 5);
  assert.equal(m.parentId, pos.tee);
  assert.ok(b.body.taxCodes.some((t) => t.code === 'STD15'));
  assert.equal(b.body.openShift, null);
});
await check('a till syncs its shift and sales; sending again keeps each once; bad work is rejected, not lost', async () => {
  pos.shift = uuid();
  pos.sale1 = saleOp({ number: `${PC}-0001`, lines: [{ itemId: pos.M, unitId: inv.u.pcs, qty: 2, price: 1150 }], discount: 100, payments: [{ method: 'cash', amount: 2500 }] });
  const ops = [
    { type: 'open_shift', data: { id: pos.shift, registerId: pos.reg, openingFloat: 1000, openedAt: nowIso(), businessDate: today } },
    pos.sale1,
    // nothing of size S in the store: the sale is kept, its stock waits
    saleOp({ number: `${PC}-0002`, lines: [{ itemId: pos.S, unitId: inv.u.pcs, qty: 1, price: 1150 }], payments: [{ method: 'card', amount: 1150, reference: '4242' }] }),
    saleOp({ number: `${PC}-0003`, partyId: pt.cust, lines: [{ itemId: pos.M, unitId: inv.u.pcs, qty: 1, price: 1150 }], payments: [{ method: 'acc', amount: 1150 }] }),
    saleOp({ number: `${PC}-0004`, lines: [{ itemId: pos.M, unitId: inv.u.pcs, qty: 1, price: 1150 }], payments: [{ method: 'cash', amount: 1000 }] }),
    saleOp({ number: `${PC}-0005`, lines: [{ itemId: pos.tee, unitId: inv.u.pcs, qty: 1, price: 1150 }], payments: [{ method: 'cash', amount: 1150 }] }),
    { type: 'cash_move', data: { id: uuid(), shiftId: pos.shift, direction: 'out', amount: 200, reason: 'petty expense', note: 'Tea', at: nowIso() } },
  ];
  const r = await sync('owner', ops);
  expectStatus(r, 200);
  const st = r.body.results.map((x) => x.status);
  assert.deepEqual(st, ['done', 'done', 'done', 'done', 'rejected', 'rejected', 'done'], JSON.stringify(r.body.results));
  assert.equal(r.body.results[0].number, `${PC}-S0001`);
  assert.match(r.body.results[4].error, /Paid 1000.00 of 1150.00/);
  assert.match(r.body.results[5].error, /choose the size/);
  pos.short = r.body.results[4].id;
  // sent again (the till never heard back): nothing new
  const again = await sync('owner', ops.slice(0, 4));
  assert.deepEqual(again.body.results.map((x) => x.status), ['done', 'done', 'done', 'done']);
  const list = await call('owner', 'GET', `/v1/sales/sales?shiftId=${pos.shift}`);
  expectStatus(list, 200);
  assert.equal(list.body.total, 3);
  assert.equal(list.body.amount, '4500.00');
  const s1 = await call('owner', 'GET', `/v1/sales/sales/${pos.sale1.data.id}`);
  assert.deepEqual([s1.body.total, s1.body.due, s1.body.change, s1.body.stockStatus], ['2200.00', '2200.00', '300.00', 'posted']);
  assert.equal(s1.body.lines[0].vat, '286.96');
  assert.equal(await stockOf(pos.M), 2);
  // a second device gave the same receipt number: kept, with the device added
  const dup = await sync('owner', [saleOp({ number: `${PC}-0001`, lines: [{ itemId: pos.M, unitId: inv.u.pcs, qty: 1, price: 1150 }], payments: [{ method: 'card', amount: 1150 }] })], 'TAB2');
  assert.equal(dup.body.results[0].number, `${PC}-0001-TAB2`);
  pos.dup = dup.body.results[0].id;
  // what was refused waits for a manager
  const rej = await call('owner', 'GET', '/v1/sales/rejected');
  const mine = rej.body.find((x) => x.opId === pos.short);
  assert.ok(mine, 'kept as rejected');
  expectStatus(await call('owner', 'DELETE', `/v1/sales/rejected/${mine.id}`), 204);
  assert.ok(!(await call('owner', 'GET', '/v1/sales/rejected')).body.some((x) => x.opId === pos.short));
});
await check('stock that failed at the sale is taken out once the goods arrive', async () => {
  const failed = await call('owner', 'GET', `/v1/sales/sales?shiftId=${pos.shift}&stock=failed`);
  assert.equal(failed.body.rows.length, 1);
  const s = failed.body.rows[0];
  assert.equal(s.number, `${PC}-0002`);
  assert.match(s.stockError, /Only 0 pcs/);
  expectStatus(await call('owner', 'POST', `/v1/sales/sales/${s.id}/retry-stock`), 200);
  const still = (await call('owner', 'GET', `/v1/sales/sales/${s.id}`)).body;
  assert.equal(still.stockStatus, 'failed');
  expectStatus(await doc({ docType: 'receipt', lines: [{ itemId: pos.S, unitId: inv.u.pcs, qty: 3, rate: 600 }] }), 201);
  const ok = await call('owner', 'POST', `/v1/sales/sales/${s.id}/retry-stock`);
  expectStatus(ok, 200);
  assert.equal(ok.body.stockStatus, 'posted');
  assert.equal(await stockOf(pos.S), 2);
  expectStatus(await call('owner', 'POST', `/v1/sales/sales/${s.id}/retry-stock`), 409);
});
await check('a cashier keeps to the discount limit; a return pays back what was paid and restocks', async () => {
  const roles = (await call('owner', 'GET', '/v1/iam/roles')).body;
  const cashier = roles.find((x) => x.code === 'cashier');
  assert.ok(cashier, 'cashier role');
  const a = await call('owner', 'POST', `/v1/iam/users/${ids['dev-clerk']}/assignments`, { roleId: cashier.id });
  expectStatus(a, 201);
  try {
    expectStatus(await call('clerk', 'GET', `/v1/sales/registers/${pos.reg}/bootstrap`), 200);
    expectStatus(await call('clerk', 'GET', '/v1/sales/rejected'), 403);
    const big = saleOp({ number: `${PC}-0006`, lines: [{ itemId: pos.M, unitId: inv.u.pcs, qty: 1, price: 1150 }], discount: 230, payments: [{ method: 'cash', amount: 920 }] });
    const r = await sync('clerk', [big]);
    assert.equal(r.body.results[0].status, 'rejected', 'over the discount limit');
    assert.match(r.body.results[0].error, /more than the register allows \(10%\)/);
    const small = saleOp({ number: `${PC}-0007`, lines: [{ itemId: pos.M, unitId: inv.u.pcs, qty: 1, price: 1150 }], discount: 115, payments: [{ method: 'cash', amount: 1035 }] });
    assert.equal((await sync('clerk', [small])).body.results[0].status, 'done');
    // the cashier finds the receipt but may not take goods back
    const found = await call('clerk', 'GET', `/v1/sales/sales/by-number?number=P${run}-0001`);
    expectStatus(found, 200);
    assert.equal(found.body.id, pos.sale1.data.id);
    const ret = saleOp({ number: `${PC}-R001`, kind: 'return', returnOfId: pos.sale1.data.id, lines: [{ itemId: pos.M, unitId: inv.u.pcs, qty: 1, price: 1150 }], payments: [{ method: 'cash', amount: 1100 }] });
    assert.equal((await sync('clerk', [ret])).body.results[0].status, 'rejected', 'a cashier may not take returns');
    // a manager: half of a 2-piece bill with 100 off is 1100 back
    const done = await sync('owner', [{ ...ret, data: { ...ret.data, id: uuid() } }]);
    assert.equal(done.body.results[0].status, 'done', JSON.stringify(done.body.results));
    pos.ret = done.body.results[0].id;
    const back = await call('owner', 'GET', `/v1/sales/sales/${pos.ret}`);
    assert.deepEqual([back.body.due, back.body.stockStatus, back.body.returnOfNumber], ['1100.00', 'posted', `${PC}-0001`]);
    assert.equal((await call('owner', 'GET', `/v1/sales/sales/${pos.sale1.data.id}`)).body.lines[0].returnedQty, '1');
    const more = await sync('owner', [saleOp({ number: `${PC}-R002`, kind: 'return', returnOfId: pos.sale1.data.id, lines: [{ itemId: pos.M, unitId: inv.u.pcs, qty: 2, price: 1150 }], payments: [{ method: 'cash', amount: 2200 }] })]);
    assert.match(more.body.results[0].error, /more than was sold/);
  } finally {
    await call('owner', 'DELETE', `/v1/iam/users/${ids['dev-clerk']}/assignments/${a.body.id}`);
  }
  // 5 received, 2+1 sold, 1 dup, 1 by the cashier, 1 back
  assert.equal(await stockOf(pos.M), 1);
});
await check('closing the shift counts the drawer and books one sales journal for it', async () => {
  const x = await call('owner', 'GET', `/v1/sales/shifts/${pos.shift}`);
  expectStatus(x, 200);
  assert.equal(x.body.status, 'open');
  // float 1000 + cash 2200 + 1035 - refund 1100 - petty 200
  assert.equal(x.body.report.cash.expected, '2935.00');
  const c = await call('owner', 'POST', `/v1/sales/shifts/${pos.shift}/close`, { countedCash: 2885, closedAt: nowIso(), businessDate: today });
  expectStatus(c, 200);
  assert.equal(c.body.status, 'closed');
  assert.equal(c.body.report.cash.variance, '-50.00');
  // the till sends its close too, later: already done
  const late = await sync('owner', [{ type: 'close_shift', data: { shiftId: pos.shift, countedCash: 2885, closedAt: nowIso(), businessDate: today } }]);
  assert.equal(late.body.results[0].status, 'done');
  assert.equal((await sync('owner', [saleOp({ number: `${PC}-0099`, lines: [{ itemId: pos.M, unitId: inv.u.pcs, qty: 1, price: 1150 }], payments: [{ method: 'cash', amount: 1150 }] })])).body.results[0].status, 'rejected');
  const j = await stockJournal(`${PC}-S0001`);
  assert.ok(j, 'the shift was booked');
  assert.equal(j.status, 'posted');
  assert.equal(j.journalType, 'sales');
  assert.match(j.number, /^PS-/);
  const dr = j.lines.reduce((t, l) => t + Number(l.debit), 0);
  const cr = j.lines.reduce((t, l) => t + Number(l.credit), 0);
  assert.equal(dr.toFixed(2), cr.toFixed(2));
  const cust = j.lines.find((l) => l.partyId === pt.cust);
  assert.equal(Number(cust.debit), 1150);
  assert.equal(cust.accountId, pt.ar, 'the customer group\'s control account');
  // card: the S sale and the second device's sale
  const card = j.lines.find((l) => l.description === 'Card');
  assert.equal(Number(card.debit), 2300);
  const short = j.lines.find((l) => l.description === 'Cash short');
  assert.equal(Number(short.debit), 50);
  assert.equal(Number(j.lines.find((l) => l.accountId === acct['5230'].id).debit), 200);
  // sales + VAT = everything sold less returned: 2200 + 1150 + 1150 + 1150 + 1035 - 1100
  const credits = j.lines.filter((l) => Number(l.credit) > 0).reduce((t, l) => t + Number(l.credit), 0);
  assert.equal(credits.toFixed(2), '5585.00');
  assert.ok(j.lines.some((l) => /^VAT/.test(l.description) && Number(l.credit) > 0));
});
console.log('Purchase: orders, approval, receiving, bills with landed cost and withholding, debit notes');
const pu = {};
const linesOn = (j, accountId) => j.lines.filter((l) => l.accountId === accountId);
const net = (ls) => ls.reduce((t, l) => t + Number(l.debit) - Number(l.credit), 0);
const stockAt = async (itemId) => {
  const l = (await call('owner', 'GET', `/v1/inventory/stock/ledger?itemId=${itemId}&warehouseId=${inv.main}`)).body;
  return { qty: Number(l.closingQty), value: Number(l.closingValue) };
};
async function journalFor(reference, wait = 8000) {
  for (const end = Date.now() + wait; Date.now() < end; await new Promise((r) => setTimeout(r, 250))) {
    const r = await call('owner', 'GET', `/v1/accounting/journals?search=${encodeURIComponent(reference)}`);
    const j = r.body.items?.find((x) => x.reference === reference && x.status === 'posted');
    if (j) return (await call('owner', 'GET', `/v1/accounting/journals/${j.id}`)).body;
  }
  return null;
}
await check('withholding codes: VDS and TDS starters; income tax is not withheld from VAT', async () => {
  const w = await call('owner', 'GET', '/v1/accounting/withholding-codes');
  expectStatus(w, 200);
  assert.ok(w.body.some((c) => c.code === 'VDS-ALL' && c.base === 'vat'));
  assert.ok(w.body.some((c) => c.code === 'TDS-SUP' && c.kind === 'tds'));
  expectStatus(await call('owner', 'POST', '/v1/accounting/withholding-codes', { code: `T${run}`.slice(0, 20), name: 'Bad', kind: 'tds', rate: 5, base: 'vat' }), 400);
  expectStatus(await call('clerk', 'POST', '/v1/accounting/withholding-codes', { code: `T${run}`.slice(0, 20), name: 'TDS 2%', kind: 'tds', rate: 2, base: 'net' }), 403);
  const s = await call('owner', 'POST', '/v1/parties', { name: `Delta Imports ${run}`, isSupplier: true, supplierGroupId: pt.sg, creditDays: 30, taxId: '001234567-0202', vdsCode: 'VDS5', tdsCode: 'TDS-SUP' });
  expectStatus(s, 201);
  assert.deepEqual([s.body.vdsCode, s.body.tdsCode], ['VDS5', 'TDS-SUP']);
  pu.supp = s.body.id;
  const a = await item('PUA', { baseUnitId: inv.u.pcs, vatCode: 'STD15', weight: 1 });
  const b = await item('PUB', { baseUnitId: inv.u.pcs, vatCode: 'STD15', weight: 5 });
  expectStatus(a, 201);
  pu.a = a.body.id;
  pu.b = b.body.id;
});
await check('a purchase order opens when no workflow applies; goods arrive against it, never more than ordered', async () => {
  const body = { supplierId: pu.supp, date: invDay, warehouseId: inv.main, lines: [{ itemId: pu.a, unitId: inv.u.pcs, qty: 10, rate: 100 }, { itemId: pu.b, unitId: inv.u.pcs, qty: 4, rate: 625, discountPct: 20 }] };
  expectStatus(await call('clerk', 'POST', '/v1/purchase/orders', body), 403);
  const o = await call('owner', 'POST', '/v1/purchase/orders', body);
  expectStatus(o, 201);
  assert.match(o.body.number, /^PO-\d{4}-\d{6}$/);
  assert.equal(o.body.status, 'draft');
  // 1000 + 4 x 625 less 20%; VAT 15%
  assert.equal(Number(o.body.net).toFixed(2), '3000.00');
  assert.equal(Number(o.body.vat).toFixed(2), '450.00');
  pu.po = o.body.id;
  pu.la = o.body.lines.find((l) => l.itemId === pu.a).id;
  pu.lb = o.body.lines.find((l) => l.itemId === pu.b).id;
  expectStatus(await call('owner', 'POST', `/v1/purchase/orders/${pu.po}/receive`, { date: invDay, lines: [{ orderLineId: pu.la, qty: 1 }] }), 409);
  const s = await call('owner', 'POST', `/v1/purchase/orders/${pu.po}/submit`);
  expectStatus(s, 200);
  assert.equal(s.body.status, 'open');
  expectStatus(await call('owner', 'POST', `/v1/purchase/orders/${pu.po}/receive`, { date: invDay, lines: [{ orderLineId: pu.la, qty: 11 }] }), 422);
  const r = await call('owner', 'POST', `/v1/purchase/orders/${pu.po}/receive`, { date: invDay, reference: 'DC-77', lines: [{ orderLineId: pu.la, qty: 6 }, { orderLineId: pu.lb, qty: 4 }] });
  expectStatus(r, 201);
  assert.match(r.body.number, /^GRN-/);
  pu.grn = r.body;
  pu.rla = r.body.lines.find((l) => l.itemId === pu.a);
  pu.rlb = r.body.lines.find((l) => l.itemId === pu.b);
  assert.equal(Number(pu.rlb.rate), 500);
  assert.equal(Number(pu.rlb.weight), 20);
  assert.equal(Number(r.body.value), 2600);
  const after = await call('owner', 'GET', `/v1/purchase/orders/${pu.po}`);
  assert.equal(after.body.status, 'partly_received');
  assert.equal(Number(after.body.lines.find((l) => l.id === pu.la).remainingQty), 4);
  assert.deepEqual(await stockAt(pu.a), { qty: 6, value: 600 });
  // two of A are sold before the bill comes
  expectStatus(await doc({ docType: 'issue', purpose: 'sale', lines: [{ itemId: pu.a, unitId: inv.u.pcs, qty: 2 }] }), 201);
});
await check('large orders wait for approval; the approver opens them', async () => {
  const role = await call('owner', 'POST', '/v1/iam/roles', { name: `Smoke Buyer ${run}`, permissions: ['purchase.*'] });
  expectStatus(role, 201);
  expectStatus(await call('owner', 'POST', `/v1/iam/users/${ids['dev-clerk']}/assignments`, { roleId: role.body.id }), 201);
  expectStatus(await call('owner', 'POST', '/v1/iam/workflows', {
    code: 'smoke-large-po', name: 'Orders over 5,000,000', documentType: 'purchase.order', condition: { amount: { $gt: 5000000 } },
    steps: [{ name: 'Owner approval', approverType: 'user', approverRef: ids['dev-owner'] }],
  }), 201);
  const o = await call('clerk', 'POST', '/v1/purchase/orders', { supplierId: pu.supp, date: invDay, warehouseId: inv.main, lines: [{ itemId: pu.b, unitId: inv.u.pcs, qty: 10000, rate: 600 }] });
  expectStatus(o, 201);
  const s = await call('clerk', 'POST', `/v1/purchase/orders/${o.body.id}/submit`);
  assert.equal(s.body.status, 'pending_approval');
  expectStatus(await call('clerk', 'POST', `/v1/iam/approvals/${s.body.approvalRequestId}/decision`, { decision: 'approve' }), 403);
  expectStatus(await call('owner', 'POST', `/v1/iam/approvals/${s.body.approvalRequestId}/decision`, { decision: 'approve' }), 200);
  let status;
  for (let i = 0; i < 20 && status !== 'open'; i++) {
    await new Promise((r) => setTimeout(r, 300));
    status = (await call('owner', 'GET', `/v1/purchase/orders/${o.body.id}`)).body.status;
  }
  assert.equal(status, 'open');
  const c = await call('clerk', 'POST', `/v1/purchase/orders/${o.body.id}/cancel`, { reason: 'Too much' });
  assert.equal(c.body.status, 'cancelled');
});
await check('a bill at another price with freight by weight restates stock; what was sold goes to cost of sales', async () => {
  const body = {
    supplierId: pu.supp, date: invDay, supplierInvoiceNo: `INV-${run}`,
    lines: [
      { kind: 'goods', receiptLineId: pu.rla.id, qty: 6, rate: 110, vatCode: 'STD15', vdsCode: 'VDS5', tdsCode: 'TDS-SUP' },
      { kind: 'goods', receiptLineId: pu.rlb.id, qty: 4, rate: 500, vatCode: 'STD15', vdsCode: 'VDS5', tdsCode: 'TDS-SUP' },
      { kind: 'landed', description: 'Carriage', amount: 260, basis: 'weight', receiptIds: [pu.grn.id] },
    ],
  };
  expectStatus(await call('owner', 'POST', '/v1/purchase/bills', { ...body, lines: [{ ...body.lines[0], qty: 7 }] }), 422);
  expectStatus(await call('owner', 'POST', '/v1/purchase/bills', { ...body, kind: 'debit_note' }), 400);
  const d = await call('owner', 'POST', '/v1/purchase/bills', body);
  expectStatus(d, 201);
  assert.equal(d.body.status, 'draft');
  // goods 660 + 2000, carriage 260; VAT 15% of goods 399; VDS 5% of goods 133; TDS 5% of goods 133
  assert.deepEqual([d.body.net, d.body.vat, d.body.vds, d.body.tds].map((x) => Number(x).toFixed(2)), ['2920.00', '399.00', '133.00', '133.00']);
  assert.equal(Number(d.body.payable).toFixed(2), '3053.00');
  assert.equal(d.body.dueDate, new Date(Date.parse(invDay) + 30 * 86400000).toISOString().slice(0, 10));
  expectStatus(await call('owner', 'POST', '/v1/purchase/bills', body), 409);
  const p = await call('owner', 'POST', `/v1/purchase/bills/${d.body.id}/post`);
  expectStatus(p, 200);
  assert.match(p.body.number, /^PB-/);
  assert.match(p.body.costNumber, /^CA-/);
  pu.bill = p.body;
  // A: +60 price difference, +40 carriage (6 of 26 kg) on 6 received; 4 left take 4/6 of it
  const land = p.body.lines.find((l) => l.kind === 'landed');
  assert.equal(Number(land.allocations.find((a) => a.itemName.startsWith('PUA')).amount), 60);
  assert.equal(Number(land.allocations.find((a) => a.itemName.startsWith('PUB')).amount), 200);
  const a = await stockAt(pu.a);
  assert.equal(a.qty, 4);
  assert.equal(a.value.toFixed(2), (400 + 120 * 4 / 6 * 1).toFixed(2), 'on hand: 4 x (100 + 120/6)');
  assert.deepEqual(await stockAt(pu.b), { qty: 4, value: 2200 });
  // certificates: one VDS and one TDS
  assert.deepEqual(p.body.withholdings.map((w) => [w.kind, Number(w.amount)]).sort(), [['tds', 133], ['vds', 133]]);
  assert.match(p.body.withholdings.find((w) => w.kind === 'vds').certificateNo, /^VDS-\d{4}-\d{6}$/);
  // the GRN can't be undone now
  expectStatus(await call('owner', 'POST', `/v1/purchase/receipts/${pu.grn.id}/cancel`, { reason: 'x' }), 409);
});
await check('the bill and its cost change are booked; goods received not invoiced clears to nothing', async () => {
  const jb = await journalFor(`INV-${run}`);
  assert.ok(jb, 'bill journal');
  assert.equal(jb.journalType, 'purchase');
  const sup = jb.lines.find((l) => l.partyId === pu.supp);
  assert.equal(Number(sup.credit), 3053);
  assert.equal(sup.accountId, pt.ap, 'the supplier group\'s control account');
  const ca = await stockJournal(pu.bill.costNumber);
  assert.ok(ca, 'cost adjustment journal');
  const grn = await stockJournal(pu.grn.number);
  const grni = grn.lines.find((l) => Number(l.credit) > 0).accountId;
  assert.equal(Math.round(net([...linesOn(grn, grni), ...linesOn(jb, grni), ...linesOn(ca, grni)]) * 100), 0);
  // 2 of 6 A had gone: a third of A's 120 to cost of sales
  const cogs = ca.lines.filter((l) => Number(l.debit) > 0 && !linesOn(grn, l.accountId).length);
  assert.ok(cogs.some((l) => Number(l.debit).toFixed(2) === '40.00'), 'a third of A\'s change to cost of sales');
  const vdsLine = jb.lines.find((l) => /^VDS/.test(l.description));
  assert.equal(Number(vdsLine.credit), 133);
});
await check('a debit note sends billed goods back and gives an allowance; unbilled goods go back from the receipt', async () => {
  const r = await call('owner', 'GET', `/v1/purchase/bills/returnable?supplierId=${pu.supp}`);
  expectStatus(r, 200);
  assert.equal(Number(r.body.find((x) => x.id === pu.rla.id).returnableQty), 6);
  const dn = await call('owner', 'POST', '/v1/purchase/bills', {
    kind: 'debit_note', supplierId: pu.supp, date: invDay, againstBillId: pu.bill.id, post: true,
    lines: [{ kind: 'return', receiptLineId: pu.rla.id, qty: 1, rate: 110, vatCode: 'STD15' }, { kind: 'price', receiptLineId: pu.rlb.id, amount: 100, vatCode: 'STD15', description: 'Damaged boxes' }],
  });
  expectStatus(dn, 201);
  assert.match(dn.body.number, /^DN-/);
  pu.dn = dn.body;
  assert.equal(Number(dn.body.payable).toFixed(2), '241.50');
  assert.equal((await stockAt(pu.a)).qty, 3);
  assert.equal((await stockAt(pu.b)).value, 2100);
  const j = await journalFor(dn.body.number);
  assert.equal(Number(j.lines.find((l) => l.partyId === pu.supp).debit), 241.5);
  expectStatus(await call('owner', 'POST', `/v1/purchase/bills/${pu.bill.id}/cancel`, { reason: 'x' }), 409);
  // the rest of A arrives; one is rejected at once
  const g2 = await call('owner', 'POST', `/v1/purchase/orders/${pu.po}/receive`, { date: invDay, lines: [{ orderLineId: pu.la, qty: 4 }] });
  expectStatus(g2, 201);
  assert.equal((await call('owner', 'GET', `/v1/purchase/orders/${pu.po}`)).body.status, 'received');
  pu.grn2 = g2.body;
  const back = await call('owner', 'POST', `/v1/purchase/receipts/${g2.body.id}/return`, { date: invDay, reason: 'Broken seal', lines: [{ receiptLineId: g2.body.lines[0].id, qty: 1 }] });
  expectStatus(back, 200);
  assert.equal(back.body.lines[0].billableQty, '3');
  assert.equal((await call('owner', 'GET', `/v1/purchase/orders/${pu.po}`)).body.status, 'partly_received');
  expectStatus(await call('owner', 'POST', '/v1/purchase/bills', { kind: 'debit_note', supplierId: pu.supp, date: invDay, lines: [{ kind: 'return', receiptLineId: g2.body.lines[0].id, qty: 1, rate: 100 }] }), 422);
});
await check('withholding register and challans; cancelling puts stock, cost and books back', async () => {
  const b2 = await call('owner', 'POST', '/v1/purchase/bills', {
    supplierId: pu.supp, date: invDay, supplierInvoiceNo: `INV2-${run}`, post: true,
    lines: [{ kind: 'goods', receiptLineId: pu.grn2.lines[0].id, qty: 3, rate: 100, vatCode: 'STD15', vdsCode: 'VDS-ALL' }],
  });
  expectStatus(b2, 201);
  const vds = b2.body.withholdings.find((w) => w.kind === 'vds');
  assert.equal(Number(vds.amount), 45);
  const reg = await call('owner', 'GET', `/v1/purchase/withholding?kind=vds&supplierId=${pu.supp}`);
  expectStatus(reg, 200);
  assert.equal(reg.body.rows.length, 2);
  const cert = await call('owner', 'GET', `/v1/purchase/bills/${b2.body.id}/certificate?kind=vds`);
  expectStatus(cert, 200);
  assert.equal(cert.body.certificateNo, vds.certificateNo);
  expectStatus(await call('owner', 'POST', '/v1/purchase/withholding/deposit', { ids: [vds.id], challanNo: `CH-${run}`, challanDate: invDay }), 200);
  expectStatus(await call('owner', 'POST', `/v1/purchase/bills/${b2.body.id}/cancel`, { reason: 'x' }), 409);
  // the debit note, then the first bill
  const c1 = await call('owner', 'POST', `/v1/purchase/bills/${pu.dn.id}/cancel`, { reason: 'Entered by mistake' });
  expectStatus(c1, 200);
  assert.equal((await stockAt(pu.a)).qty, 3 + 1 + 3);
  const c2 = await call('owner', 'POST', `/v1/purchase/bills/${pu.bill.id}/cancel`, { reason: 'Wrong supplier invoice' });
  expectStatus(c2, 200);
  assert.equal(c2.body.status, 'cancelled');
  assert.equal(c2.body.withholdings.every((w) => w.status === 'void'), true);
  assert.deepEqual(await stockAt(pu.b), { qty: 4, value: 2000 });
  let gone;
  for (let i = 0; i < 20 && !gone; i++) {
    await new Promise((r) => setTimeout(r, 300));
    const r = await call('owner', 'GET', `/v1/accounting/journals?search=${encodeURIComponent(`INV-${run}`)}`);
    gone = r.body.items?.some((x) => x.status === 'reversed');
  }
  assert.ok(gone, 'the bill journal is reversed');
  const again = await call('owner', 'GET', `/v1/purchase/receipts/${pu.grn.id}`);
  assert.equal(again.body.lines.find((l) => l.id === pu.rla.id).billableQty, '6');
  const o = await call('other', 'GET', `/v1/purchase/bills/${pu.bill.id}`);
  assert.ok([403, 404].includes(o.status), `got ${o.status}`);
});
console.log('Accounting: branches');
const brBook = (await call('owner', 'GET', '/v1/accounting/books')).body.find((b) => b.isDefault);
const ho = brBook.branches[0].id;
await check('the book belongs to the company and lists its branches', async () => {
  assert.ok(brBook.companyId && brBook.companyName);
  assert.ok(brBook.branches.some((b) => b.id === inv.branch) && brBook.allBranches);
});
let brVoucher;
await check('a voucher for a branch is booked in that branch only', async () => {
  const v = await call('owner', 'POST', '/v1/accounting/vouchers', {
    branchId: inv.branch, kind: 'receipt', mode: 'cash', date: today, cashAccountId: acct['1110'].id, narration: `Smoke ${run} branch sale`,
    lines: [{ accountId: acct['4100'].id, amount: '5000' }],
  });
  expectStatus(v, 201);
  brVoucher = v.body;
  assert.equal(v.body.branchId, inv.branch);
  assert.ok(v.body.lines.every((l) => l.branchId === inv.branch));
  const tb = await call('owner', 'GET', `/v1/accounting/reports/trial-balance?branchId=${inv.branch}&from=${today}&to=${today}`);
  expectStatus(tb, 200);
  assert.ok(tb.body.balanced);
  assert.ok(tb.body.rows.some((r) => r.code === '4100' && Number(r.credit) >= 5000));
});
await check('an entry across branches gets inter-branch lines and each branch balances', async () => {
  // the branch pays head office's rent from its cash
  const j = await call('owner', 'POST', '/v1/accounting/journals', {
    branchId: ho, journalType: 'payment', date: today, memo: `Smoke ${run} rent paid by branch`, post: true,
    lines: [{ accountId: acct['5220'].id, debit: '1200' }, { accountId: acct['1110'].id, credit: '1200', branchId: inv.branch }],
  });
  expectStatus(j, 201);
  assert.equal(j.body.status, 'posted');
  assert.equal(j.body.total, '1200.00', 'the total leaves out the balancing lines');
  const ib = j.body.lines.filter((l) => l.description === 'Inter-branch');
  assert.equal(ib.length, 2);
  assert.deepEqual(ib.map((l) => [l.branchId, l.debit, l.credit]).sort(), [[ho, '0.00', '1200.00'], [inv.branch, '1200.00', '0.00']].sort());
  for (const b of [ho, inv.branch]) {
    const tb = await call('owner', 'GET', `/v1/accounting/reports/trial-balance?branchId=${b}`);
    assert.ok(tb.body.balanced, `branch ${b} balances`);
  }
  // for the company as a whole the inter-branch account nets to nil
  const whole = await call('owner', 'GET', '/v1/accounting/reports/trial-balance');
  const ibRow = whole.body.rows.find((r) => r.name === 'Inter-branch Current Account');
  assert.ok(ibRow, 'the inter-branch account was created');
  assert.deepEqual([ibRow.closingDebit, ibRow.closingCredit], ['0.00', '0.00']);
});
await check('numbering per branch puts the branch code in voucher numbers', async () => {
  const before = (await call('owner', 'GET', '/v1/accounting/settings')).body;
  expectStatus(await call('owner', 'PUT', '/v1/accounting/settings', { ...before, numbering: 'branch' }), 200);
  try {
    const v = await call('owner', 'POST', '/v1/accounting/vouchers', {
      branchId: inv.branch, kind: 'payment', mode: 'cash', date: today, cashAccountId: acct['1110'].id, narration: `Smoke ${run} branch numbering`,
      lines: [{ accountId: acct['5220'].id, amount: '10' }],
    });
    expectStatus(v, 201);
    assert.match(v.body.number, /^CP-[A-Z0-9]+-\d{4}-\d{6}$/);
    const h = await call('owner', 'POST', '/v1/accounting/vouchers', {
      branchId: ho, kind: 'payment', mode: 'cash', date: today, cashAccountId: acct['1110'].id, narration: `Smoke ${run} head office numbering`,
      lines: [{ accountId: acct['5220'].id, amount: '10' }],
    });
    expectStatus(h, 201);
    assert.notEqual(h.body.number.split('-')[1], v.body.number.split('-')[1], 'each branch has its own series');
  } finally {
    expectStatus(await call('owner', 'PUT', '/v1/accounting/settings', before), 200);
  }
});
await check('a role for one branch keeps to that branch in accounting', async () => {
  for (const x of (await call('owner', 'GET', `/v1/iam/users/${ids['dev-clerk']}`)).body.assignments ?? []) {
    await call('owner', 'DELETE', `/v1/iam/users/${ids['dev-clerk']}/assignments/${x.id}`);
  }
  const role = (await call('owner', 'GET', '/v1/iam/roles')).body.find((x) => x.code === 'accountant');
  expectStatus(await call('owner', 'POST', `/v1/iam/users/${ids['dev-clerk']}/assignments`, { roleId: role.id, scopeType: 'branch', scopeId: inv.branch }), 201);
  const books = await call('clerk', 'GET', '/v1/accounting/books');
  expectStatus(books, 200);
  assert.deepEqual(books.body.map((b) => [b.allBranches, b.branches.map((x) => x.id)]), [[false, [inv.branch]]]);
  const list = await call('clerk', 'GET', '/v1/accounting/journals?limit=200');
  expectStatus(list, 200);
  assert.ok(list.body.items.some((x) => x.id === brVoucher.id));
  assert.ok(!list.body.items.some((x) => x.id === capital.id), 'head office journals are hidden');
  expectStatus(await call('clerk', 'GET', `/v1/accounting/journals/${capital.id}`), 404);
  expectStatus(await call('clerk', 'GET', `/v1/accounting/reports/trial-balance?branchId=${ho}`), 403);
  const tb = await call('clerk', 'GET', '/v1/accounting/reports/trial-balance');
  expectStatus(tb, 200);
  const own = await call('owner', 'GET', `/v1/accounting/reports/trial-balance?branchId=${inv.branch}`);
  assert.deepEqual(tb.body.totals, own.body.totals);
  // entries default to the user's branch; another branch is refused
  const mine = await call('clerk', 'POST', '/v1/accounting/journals', { date: today, memo: `Smoke ${run} clerk`, lines: [{ accountId: acct['5230'].id, debit: '10' }, { accountId: acct['1110'].id, credit: '10' }] });
  expectStatus(mine, 201);
  assert.equal(mine.body.branchId, inv.branch);
  expectStatus(await call('clerk', 'POST', '/v1/accounting/journals', { branchId: ho, date: today, memo: 'x', lines: [{ accountId: acct['5230'].id, debit: '10' }, { accountId: acct['1110'].id, credit: '10' }] }), 403);
  await call('clerk', 'DELETE', `/v1/accounting/journals/${mine.body.id}`);
  for (const x of (await call('owner', 'GET', `/v1/iam/users/${ids['dev-clerk']}`)).body.assignments ?? []) {
    await call('owner', 'DELETE', `/v1/iam/users/${ids['dev-clerk']}/assignments/${x.id}`);
  }
});
await check('every company gets its own book with the same chart', async () => {
  const c = await call('owner', 'POST', '/v1/org/companies', { code: `C${run.slice(-5)}`.toUpperCase(), name: `Smoke ${run} Ltd` });
  expectStatus(c, 201);
  const books = (await call('owner', 'GET', '/v1/accounting/books')).body;
  const nb = books.find((b) => b.companyId === c.body.id);
  assert.ok(nb, 'book created for the new company');
  assert.ok(!nb.isDefault);
  const accs = (await call('owner', 'GET', `/v1/accounting/accounts?bookId=${nb.id}`)).body;
  assert.ok(accs.some((a) => a.code === '1110') && accs.length >= 40);
  await call('owner', 'PATCH', `/v1/org/companies/${c.body.id}`, { isActive: false });
});

await check('another tenant sees no inventory of tenant A', async () => {
  const r = await call('other', 'GET', `/v1/inventory/items/${inv.oil}`);
  assert.ok([403, 404].includes(r.status), `got ${r.status}`);
  const d = await call('other', 'GET', `/v1/inventory/documents/${inv.grn}`);
  assert.ok([403, 404].includes(d.status), `got ${d.status}`);
});

await ownerDb.end();
await appDb.end();
console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
