// End-to-end checks against a running API and database (dev only).
//   pnpm db:up && pnpm db:migrate && pnpm db:seed && pnpm build && pnpm start   (another terminal)
//   pnpm smoke
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import pg from 'pg';

if (process.env.NODE_ENV === 'production') throw new Error('smoke tests are dev-only');
const BASE = process.env.SMOKE_BASE_URL ?? `http://localhost:${process.env.PORT ?? 3000}`;
const TENANT_A = '01930000-0000-7000-8000-00000000000a';
const TENANT_B = '01930000-0000-7000-8000-00000000000b';
const run = Date.now().toString(36);

const token = (sub) =>
  new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject(sub).setIssuer('erp-dev').setAudience('erp-api')
    .setIssuedAt().setExpirationTime('10m').sign(new TextEncoder().encode(process.env.DEV_JWT_SECRET));

const T = { owner: await token('dev-owner'), clerk: await token('dev-clerk'), other: await token('dev-other-owner') };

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
const ids = Object.fromEntries(
  (await ownerDb.query(`select idp_subject, id from iam.users where idp_subject like 'dev-%'`)).rows.map((r) => [r.idp_subject, r.id]),
);
// make the run repeatable: clear assignments/policies on the clerk left by earlier runs
// (assignments are removed through the API so the server's permission cache is invalidated too)
await ownerDb.query(`delete from iam.access_policies where subject_id = $1`, [ids['dev-clerk']]);
for (const a of (await call('owner', 'GET', `/v1/iam/users/${ids['dev-clerk']}`)).body.assignments ?? []) {
  await call('owner', 'DELETE', `/v1/iam/users/${ids['dev-clerk']}/assignments/${a.id}`);
}

console.log(`Smoke tests against ${BASE}\n`);

console.log('Authentication');
await check('health is public', async () => expectStatus(await call(null, 'GET', '/health'), 200));
await check('API requires a token', async () => expectStatus(await call(null, 'GET', '/v1/iam/me'), 401));
await check('forged token is rejected', async () => {
  const bad = await new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject('dev-owner').setIssuer('erp-dev')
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

await ownerDb.end();
await appDb.end();
console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);
