import { BadRequestException, ForbiddenException, Inject, Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { type AppAbility, canUse, isValidPattern, PermissionCatalog, patternCovers, SCOPE_TYPES } from '@erp/authz';
import { DATABASE, type Db, newId } from '@erp/platform';
import { iamManifest } from './manifest.js';
import { IAM_OPTIONS, type IamOptions } from './tokens.js';

/** The permission catalog from all module manifests, synced to the database at boot. */
@Injectable()
export class CatalogService implements OnApplicationBootstrap {
  private readonly log = new Logger('IAM');
  readonly catalog: PermissionCatalog;

  constructor(
    @Inject(IAM_OPTIONS) opts: IamOptions,
    @Inject(DATABASE) private readonly db: Db,
  ) {
    this.catalog = new PermissionCatalog([iamManifest, ...opts.manifests.filter((m) => m.module !== 'iam')]);
  }

  async onApplicationBootstrap(): Promise<void> {
    const defs = this.catalog.all();
    await this.db.system(async (tx) => {
      for (const d of defs) {
        const module = d.key.split('.')[0]!;
        const scopes = `{${(d.scopes ?? SCOPE_TYPES).join(',')}}`;
        await tx.execute(sql`
          insert into iam.permissions (key, module, description, scopes, is_sensitive, deprecated_at, updated_at)
          values (${d.key}, ${module}, ${d.description}, ${scopes}::text[], ${d.sensitive ?? false}, null, now())
          on conflict (key) do update set module = excluded.module, description = excluded.description,
            scopes = excluded.scopes, is_sensitive = excluded.is_sensitive, deprecated_at = null, updated_at = now()`);
      }
      const keys = JSON.stringify(defs.map((d) => d.key));
      await tx.execute(sql`
        update iam.permissions set deprecated_at = now()
         where deprecated_at is null and key <> all (array(select jsonb_array_elements_text(${keys}::jsonb)))`);
      for (const t of this.catalog.roleTemplates()) {
        const perms = JSON.stringify(t.permissions);
        await tx.execute(sql`
          select iam.sync_system_role(${newId()}, ${t.code}, ${t.name}, ${t.description},
            array(select jsonb_array_elements_text(${perms}::jsonb)))`);
      }
    });
    this.log.log(`Synced ${defs.length} permissions and ${this.catalog.roleTemplates().length} role templates`);
  }

  /** Reject typos: every entry must be a valid pattern that matches at least one known permission. */
  validatePatterns(patterns: string[]): void {
    const bad = patterns.filter((p) => !isValidPattern(p) || this.catalog.expand([p]).length === 0);
    if (bad.length) throw new BadRequestException(`Unknown permissions: ${bad.join(', ')}`);
  }

  /**
   * Anti-escalation: you may only grant (via role edit, role assignment or allow-policy)
   * what you hold yourself. Exact keys are checked against your ability; wildcard patterns
   * must be covered by a pattern you hold tenant-wide, because they also grant permissions
   * of modules added in the future.
   */
  assertCanDelegate(ability: AppAbility, patterns: string[], heldPatterns: string[]): void {
    const missing = this.catalog.expand(patterns).filter((d) => !canUse(ability, d.key)).map((d) => d.key);
    const uncovered = patterns.filter((p) => p.includes('*') && !heldPatterns.some((h) => patternCovers(h, p)));
    const problems = [...uncovered, ...missing];
    if (problems.length) {
      const shown = problems.slice(0, 10).join(', ') + (problems.length > 10 ? ` (+${problems.length - 10} more)` : '');
      throw new ForbiddenException(`You cannot grant permissions you do not hold: ${shown}`);
    }
  }
}
