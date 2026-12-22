import { AbilityBuilder, createMongoAbility, subject as asSubject, type MongoAbility, type RawRuleOf } from '@casl/ability';
import { type PermissionCatalog, parsePermissionKey, SCOPE_TYPES, type ScopeType } from './permissions.js';
import { resolvePlaceholders, type PlaceholderContext } from './placeholders.js';

export type AppAbility = MongoAbility<[string, string | Record<string, unknown>]>;
export type AppRule = RawRuleOf<AppAbility>;

export interface AssignmentGrant {
  scopeType: ScopeType;
  /** null for tenant-wide assignments. */
  scopeId: string | null;
  /** Exact keys or patterns held by the assigned role. */
  permissions: string[];
}

export interface PolicyGrant {
  effect: 'allow' | 'deny';
  /** Exact key or pattern. */
  permission: string;
  conditions?: Record<string, unknown> | null;
  /** For deny: fields hidden/forbidden (field-level security). For allow: fields granted. */
  fields?: string[] | null;
}

export interface AbilityInput extends PlaceholderContext {
  assignments: AssignmentGrant[];
  policies: PolicyGrant[];
}

/**
 * Build a user's ability.
 *  1. Role assignments grant permissions. A non-tenant scope adds a condition, so the user
 *     can only act on documents of that company/branch/location (`branch_id` etc.).
 *  2. "allow" policies add extra, optionally conditional, grants.
 *  3. "deny" policies are applied last and override: amount limits, backdate windows,
 *     restricted cost centers, hidden fields.
 */
export function buildAbility(catalog: PermissionCatalog, input: AbilityInput): AppAbility {
  const { can, cannot, build } = new AbilityBuilder<AppAbility>(createMongoAbility);

  for (const a of input.assignments) {
    for (const def of catalog.expand(a.permissions)) {
      const allowed = def.scopes ?? SCOPE_TYPES;
      if (!allowed.includes(a.scopeType)) continue;
      const { action, subject } = parsePermissionKey(def.key);
      if (a.scopeType === 'tenant') can(action, subject);
      else can(action, subject, { [`${a.scopeType}_id`]: a.scopeId });
    }
  }

  const ordered = [...input.policies.filter((p) => p.effect === 'allow'), ...input.policies.filter((p) => p.effect === 'deny')];
  for (const p of ordered) {
    const conditions = p.conditions ? resolvePlaceholders(p.conditions, input) : undefined;
    const fields = p.fields?.length ? p.fields : undefined;
    const apply = p.effect === 'allow' ? can : cannot;
    for (const def of catalog.expand([p.permission])) {
      const { action, subject } = parsePermissionKey(def.key);
      if (fields && conditions) apply(action, subject, fields, conditions);
      else if (fields) apply(action, subject, fields);
      else if (conditions) apply(action, subject, conditions);
      else apply(action, subject);
    }
  }

  return build();
}

/** Can the user use this permission at all (ignores document conditions)? Used for routes and menus. */
export function canUse(ability: AppAbility, key: string): boolean {
  const { action, subject } = parsePermissionKey(key);
  return ability.can(action, subject);
}

/** Can the user perform `key` on this specific document (conditions evaluated)? */
export function canOn(ability: AppAbility, key: string, doc: Record<string, unknown>, field?: string): boolean {
  const { action, subject } = parsePermissionKey(key);
  return ability.can(action, asSubject(subject, { ...doc }), field);
}

/** Remove fields the user may not see (e.g. cost price for a cashier). */
export function redact<T extends Record<string, unknown>>(ability: AppAbility, key: string, doc: T): Partial<T> {
  const { action, subject } = parsePermissionKey(key);
  const typed = asSubject(subject, { ...doc });
  const out: Partial<T> = {};
  for (const [k, v] of Object.entries(doc)) {
    if (ability.can(action, typed, k)) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

/** Where a user's roles apply: everywhere, or only in these companies, branches and locations. */
export interface ScopeReach { all: boolean; company: string[]; branch: string[]; location: string[] }

/**
 * Read the places out of an ability: a role given for the whole organization means `all`; a role given
 * for one company, branch or location adds that id. Deny rules and non-scope conditions are ignored:
 * this drives what a user can switch to and look at, not what they may do.
 */
export function scopeReach(ability: AppAbility): ScopeReach {
  const r: ScopeReach = { all: false, company: [], branch: [], location: [] };
  for (const rule of ability.rules) {
    if (rule.inverted) continue;
    const c = rule.conditions as Record<string, unknown> | undefined;
    if (!c || !Object.keys(c).length) { r.all = true; continue; }
    for (const t of ['company', 'branch', 'location'] as const) {
      const v = c[`${t}_id`];
      if (typeof v === 'string' && !r[t].includes(v)) r[t].push(v);
    }
  }
  return r;
}
