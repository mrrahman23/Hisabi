import { describe, expect, it } from 'vitest';
import { buildAbility, canOn, canUse, redact, scopeReach } from './ability.js';
import { PermissionCatalog } from './permissions.js';
import { resolvePlaceholders } from './placeholders.js';

const catalog = new PermissionCatalog([
  {
    module: 'acc',
    permissions: [
      { key: 'acc.journal:read', description: '' },
      { key: 'acc.journal:post', description: '' },
    ],
  },
  {
    module: 'inv',
    permissions: [{ key: 'inv.item:read', description: '' }],
  },
  {
    module: 'iam',
    permissions: [{ key: 'iam.role:update', description: '', scopes: ['tenant'] }],
  },
]);
const base = { userId: 'u1', now: new Date('2026-12-14T10:00:00Z'), timeZone: 'Asia/Dhaka' };
const BRANCH_A = 'branch-a';
const BRANCH_B = 'branch-b';

describe('buildAbility', () => {
  it('grants tenant-wide permissions without conditions', () => {
    const ab = buildAbility(catalog, { ...base, policies: [], assignments: [{ scopeType: 'tenant', scopeId: null, permissions: ['acc.*'] }] });
    expect(canUse(ab, 'acc.journal:post')).toBe(true);
    expect(canOn(ab, 'acc.journal:post', { branch_id: BRANCH_B })).toBe(true);
    expect(canUse(ab, 'inv.item:read')).toBe(false);
  });

  it('limits branch-scoped assignments to documents of that branch', () => {
    const ab = buildAbility(catalog, { ...base, policies: [], assignments: [{ scopeType: 'branch', scopeId: BRANCH_A, permissions: ['acc.journal:post'] }] });
    expect(canUse(ab, 'acc.journal:post')).toBe(true); // route/menu level
    expect(canOn(ab, 'acc.journal:post', { branch_id: BRANCH_A })).toBe(true);
    expect(canOn(ab, 'acc.journal:post', { branch_id: BRANCH_B })).toBe(false);
    expect(canOn(ab, 'acc.journal:post', {})).toBe(false); // document without branch: denied
  });

  it('combines several scoped assignments', () => {
    const ab = buildAbility(catalog, {
      ...base,
      policies: [],
      assignments: [
        { scopeType: 'branch', scopeId: BRANCH_A, permissions: ['acc.journal:post'] },
        { scopeType: 'branch', scopeId: BRANCH_B, permissions: ['acc.journal:read'] },
      ],
    });
    expect(canOn(ab, 'acc.journal:post', { branch_id: BRANCH_B })).toBe(false);
    expect(canOn(ab, 'acc.journal:read', { branch_id: BRANCH_B })).toBe(true);
  });

  it('ignores tenant-only permissions granted through a branch assignment', () => {
    const ab = buildAbility(catalog, { ...base, policies: [], assignments: [{ scopeType: 'branch', scopeId: BRANCH_A, permissions: ['*'] }] });
    expect(canUse(ab, 'iam.role:update')).toBe(false);
    expect(canUse(ab, 'acc.journal:post')).toBe(true);
  });

  it('applies deny policies over grants: amount limit', () => {
    const ab = buildAbility(catalog, {
      ...base,
      assignments: [{ scopeType: 'tenant', scopeId: null, permissions: ['acc.journal:post'] }],
      policies: [{ effect: 'deny', permission: 'acc.journal:post', conditions: { amount: { $gt: 50000 } } }],
    });
    expect(canUse(ab, 'acc.journal:post')).toBe(true);
    expect(canOn(ab, 'acc.journal:post', { amount: 50000 })).toBe(true);
    expect(canOn(ab, 'acc.journal:post', { amount: 50001 })).toBe(false);
  });

  it('enforces a backdate window in the tenant time zone', () => {
    // 2026-12-14T10:00Z is 16:00 on 14 Dec in Dhaka; 3-day window -> earliest 2026-12-11
    const ab = buildAbility(catalog, {
      ...base,
      assignments: [{ scopeType: 'tenant', scopeId: null, permissions: ['acc.journal:post'] }],
      policies: [{ effect: 'deny', permission: 'acc.journal:post', conditions: { date: { $lt: '$today-3d' } } }],
    });
    expect(canOn(ab, 'acc.journal:post', { date: '2026-12-11' })).toBe(true);
    expect(canOn(ab, 'acc.journal:post', { date: '2026-12-10' })).toBe(false);
  });

  it('hides fields with a field-level deny', () => {
    const ab = buildAbility(catalog, {
      ...base,
      assignments: [{ scopeType: 'tenant', scopeId: null, permissions: ['inv.item:read'] }],
      policies: [{ effect: 'deny', permission: 'inv.item:read', fields: ['cost_price'] }],
    });
    expect(canUse(ab, 'inv.item:read')).toBe(true);
    expect(redact(ab, 'inv.item:read', { name: 'Rice', sell_price: 90, cost_price: 70 })).toEqual({ name: 'Rice', sell_price: 90 });
  });

  it('adds conditional grants through allow policies', () => {
    const ab = buildAbility(catalog, {
      ...base,
      assignments: [],
      policies: [{ effect: 'allow', permission: 'acc.journal:read', conditions: { created_by: '$user.id' } }],
    });
    expect(canOn(ab, 'acc.journal:read', { created_by: 'u1' })).toBe(true);
    expect(canOn(ab, 'acc.journal:read', { created_by: 'u2' })).toBe(false);
  });

  it('grants nothing by default', () => {
    const ab = buildAbility(catalog, { ...base, assignments: [], policies: [] });
    expect(canUse(ab, 'acc.journal:read')).toBe(false);
  });
});

describe('placeholders', () => {
  it('resolves dates in the tenant time zone', () => {
    const ctx = { userId: 'u', now: new Date('2026-12-14T20:00:00Z'), timeZone: 'Asia/Dhaka' }; // 02:00 on 15 Dec in Dhaka
    expect(resolvePlaceholders({ d: '$today', p: '$today+1d', m: '$today-30d', u: '$user.id' }, ctx)).toEqual({
      d: '2026-12-15', p: '2026-12-16', m: '2026-11-15', u: 'u',
    });
    expect(resolvePlaceholders({ d: '$today' }, { ...ctx, timeZone: 'UTC' })).toEqual({ d: '2026-12-14' });
  });
});

describe('scopeReach', () => {
  it('reports the places roles were given for', () => {
    const ab = buildAbility(catalog, { ...base, policies: [], assignments: [
      { scopeType: 'branch', scopeId: BRANCH_A, permissions: ['acc.journal:post'] },
      { scopeType: 'location', scopeId: 'loc-1', permissions: ['inv.item:read'] },
    ] });
    expect(scopeReach(ab)).toEqual({ all: false, company: [], branch: [BRANCH_A], location: ['loc-1'] });
  });
  it('is everywhere for a role given for the whole organization', () => {
    const ab = buildAbility(catalog, { ...base, policies: [], assignments: [{ scopeType: 'tenant', scopeId: null, permissions: ['acc.journal:read'] }] });
    expect(scopeReach(ab).all).toBe(true);
  });
});
