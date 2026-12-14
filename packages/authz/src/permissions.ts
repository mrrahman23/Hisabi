/**
 * Permission keys are defined in code by each module, never derived from URLs:
 *   <module>.<resource>:<action>     e.g. accounting.journal:post
 * Roles may hold exact keys or patterns: "*", "accounting.*", "*:read", "inventory.item:*".
 */
export const SCOPE_TYPES = ['tenant', 'company', 'branch', 'location'] as const;
export type ScopeType = (typeof SCOPE_TYPES)[number];

export interface PermissionDef {
  key: string;
  description: string;
  /** Scopes at which a role assignment may grant this. IAM admin permissions are tenant-only. */
  scopes?: readonly ScopeType[];
  /** Highlighted in the admin UI; e.g. posting journals, managing roles. */
  sensitive?: boolean;
}

export interface RoleTemplate {
  code: string;
  name: string;
  description: string;
  permissions: string[];
}

/** What each module publishes: its permissions and its starter roles. */
export interface PermissionManifest {
  module: string;
  permissions: PermissionDef[];
  roleTemplates?: RoleTemplate[];
}

export const PERMISSION_KEY_RE = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*:[a-z][a-z0-9_]*$/;
const SEG = '[a-z][a-z0-9_]*';
/** Allowed: "*", "*:read", "accounting.*", "accounting.*:read", "accounting.journal:*", exact keys. */
export const PERMISSION_PATTERN_RE = new RegExp(
  `^(\\*|\\*:${SEG}|${SEG}\\.\\*|${SEG}\\.\\*:${SEG}|${SEG}\\.${SEG}:(\\*|${SEG}))$`,
);

export interface ParsedPermission {
  module: string;
  resource: string;
  action: string;
  /** CASL subject type, e.g. "accounting.journal". */
  subject: string;
}

export function parsePermissionKey(key: string): ParsedPermission {
  if (!PERMISSION_KEY_RE.test(key)) throw new Error(`Invalid permission key "${key}"`);
  const [subject, action] = key.split(':') as [string, string];
  const [module, resource] = subject.split('.') as [string, string];
  return { module, resource, action, subject };
}

export function isValidPattern(pattern: string): boolean {
  return PERMISSION_PATTERN_RE.test(pattern);
}

/** Does a role pattern grant this exact key? `*` matches within the whole key. */
export function matchesPattern(pattern: string, key: string): boolean {
  if (pattern === '*' || pattern === key) return true;
  const re = new RegExp('^' + pattern.split('*').map(escapeRe).join('[a-z0-9_.:]*') + '$');
  return re.test(key);
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Does holding pattern `held` include everything `granted` could ever match, including
 * permissions of modules added later? `iam.*` covers `iam.role:*` but not `*`.
 * Used to stop privilege escalation through wildcard grants.
 */
export function patternCovers(held: string, granted: string): boolean {
  if (held === '*' || held === granted) return true;
  const re = new RegExp('^' + held.split('*').map(escapeRe).join('[a-z0-9_.:*]*') + '$');
  return re.test(granted);
}

/** A lookup of all known permission definitions, built from every module's manifest. */
export class PermissionCatalog {
  private readonly defs = new Map<string, PermissionDef>();
  private readonly templates = new Map<string, RoleTemplate>();

  constructor(manifests: PermissionManifest[] = []) {
    for (const m of manifests) this.add(m);
  }

  add(manifest: PermissionManifest): void {
    for (const def of manifest.permissions) {
      const parsed = parsePermissionKey(def.key);
      if (parsed.module !== manifest.module) {
        throw new Error(`Permission "${def.key}" does not belong to module "${manifest.module}"`);
      }
      if (this.defs.has(def.key)) throw new Error(`Duplicate permission "${def.key}"`);
      this.defs.set(def.key, def);
    }
    for (const t of manifest.roleTemplates ?? []) {
      if (this.templates.has(t.code)) throw new Error(`Duplicate role template "${t.code}"`);
      for (const p of t.permissions) {
        if (!isValidPattern(p)) throw new Error(`Role template "${t.code}" has invalid permission "${p}"`);
      }
      this.templates.set(t.code, t);
    }
  }

  get(key: string): PermissionDef | undefined {
    return this.defs.get(key);
  }

  all(): PermissionDef[] {
    return [...this.defs.values()];
  }

  roleTemplates(): RoleTemplate[] {
    return [...this.templates.values()];
  }

  /** Expand patterns into concrete definitions. Unknown exact keys are ignored. */
  expand(patterns: Iterable<string>): PermissionDef[] {
    const out = new Map<string, PermissionDef>();
    for (const p of patterns) {
      if (!p.includes('*')) {
        const d = this.defs.get(p);
        if (d) out.set(d.key, d);
        continue;
      }
      for (const d of this.defs.values()) if (matchesPattern(p, d.key)) out.set(d.key, d);
    }
    return [...out.values()];
  }
}
