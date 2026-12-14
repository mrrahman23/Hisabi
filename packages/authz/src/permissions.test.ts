import { describe, expect, it } from 'vitest';
import { isValidPattern, matchesPattern, parsePermissionKey, patternCovers, PermissionCatalog } from './permissions.js';

describe('permission keys and patterns', () => {
  it('parses keys', () => {
    expect(parsePermissionKey('accounting.journal:post')).toEqual({
      module: 'accounting', resource: 'journal', action: 'post', subject: 'accounting.journal',
    });
    expect(() => parsePermissionKey('Accounting.journal:post')).toThrow();
    expect(() => parsePermissionKey('accounting.journal')).toThrow();
  });

  it.each([
    ['*', true], ['*:read', true], ['accounting.*', true], ['accounting.*:read', true],
    ['accounting.journal:*', true], ['accounting.journal:post', true],
    ['accounting.journal', false], ['accounting', false], ['*.*', false], ['acc*', false], ['', false], ['a.b:c;drop', false],
  ])('pattern %j valid=%s', (p, ok) => expect(isValidPattern(p)).toBe(ok));

  it('matches patterns', () => {
    expect(matchesPattern('*', 'inventory.item:create')).toBe(true);
    expect(matchesPattern('inventory.*', 'inventory.item:create')).toBe(true);
    expect(matchesPattern('inventory.*', 'iam.role:create')).toBe(false);
    expect(matchesPattern('*:read', 'iam.role:read')).toBe(true);
    expect(matchesPattern('*:read', 'iam.role:readall')).toBe(false);
    expect(matchesPattern('inventory.item:*', 'inventory.item_group:read')).toBe(false);
  });

  it('expands patterns against the catalog and rejects bad manifests', () => {
    const c = new PermissionCatalog([
      { module: 'inv', permissions: [{ key: 'inv.item:read', description: '' }, { key: 'inv.item:create', description: '' }] },
    ]);
    expect(c.expand(['inv.*']).map((d) => d.key).sort()).toEqual(['inv.item:create', 'inv.item:read']);
    expect(c.expand(['*:read']).map((d) => d.key)).toEqual(['inv.item:read']);
    expect(c.expand(['inv.item:delete'])).toEqual([]);
    expect(() => c.add({ module: 'inv', permissions: [{ key: 'inv.item:read', description: '' }] })).toThrow(/Duplicate/);
    expect(() => c.add({ module: 'x', permissions: [{ key: 'inv.other:read', description: '' }] })).toThrow(/does not belong/);
  });
});

describe('patternCovers (anti-escalation for wildcard grants)', () => {
  it.each([
    ['*', '*', true], ['*', 'iam.*', true], ['iam.*', 'iam.*', true], ['iam.*', 'iam.role:*', true],
    ['iam.*', 'iam.role:read', true], ['iam.*', '*', false], ['iam.*', '*:read', false], ['iam.role:*', 'iam.*', false],
    ['*:read', 'iam.*:read', true], ['*:read', 'iam.role:read', true], ['*:read', 'iam.*', false],
    ['iam.role:read', 'iam.role:*', false],
  ])('%j covers %j = %s', (held, granted, ok) => expect(patternCovers(held, granted)).toBe(ok));
});
