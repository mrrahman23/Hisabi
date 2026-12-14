import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { and, eq, gt, inArray, isNull, lte, or } from 'drizzle-orm';
import { type AppAbility, type AssignmentGrant, buildAbility, type PolicyGrant } from '@erp/authz';
import { type AbilityResolver } from '@erp/authz/nest';
import { DATABASE, type Db, ENV, type Env, EVENT_BUS, type EventBus, type RequestContext, type Tx } from '@erp/platform';
import { IamTopics } from '@erp/iam-contracts';
import { CatalogService } from './catalog.service.js';
import { accessPolicies, roleAssignments, rolePermissions } from './db/schema.js';
import { IAM_OPTIONS, type IamOptions } from './tokens.js';

/** Computes a user's ability from roles + policies. Cached briefly; cleared by IAM change events. */
@Injectable()
export class AbilityService implements AbilityResolver, OnModuleInit {
  private readonly cache = new Map<string, { ability: AppAbility; expires: number }>();
  private readonly ttl: number;

  constructor(
    @Inject(DATABASE) private readonly db: Db,
    @Inject(ENV) private readonly env: Env,
    @Inject(EVENT_BUS) private readonly bus: EventBus,
    @Inject(IAM_OPTIONS) opts: IamOptions,
    private readonly catalog: CatalogService,
  ) {
    this.ttl = opts.abilityTtlMs ?? 30_000;
  }

  onModuleInit(): void {
    const clearTenant = (e: { tenantId: string }) => this.invalidateTenant(e.tenantId);
    for (const t of [IamTopics.RoleChanged, IamTopics.AssignmentChanged, IamTopics.PolicyChanged, IamTopics.UserChanged]) {
      this.bus.subscribe(t, clearTenant);
    }
  }

  invalidateTenant(tenantId: string): void {
    for (const k of this.cache.keys()) if (k.startsWith(`${tenantId}:`)) this.cache.delete(k);
  }

  /**
   * Await a write, then drop this tenant's cached abilities so the change applies on the next
   * request in this process. Other instances catch up through the outbox events.
   */
  async refreshAfter<T>(tenantId: string, write: Promise<T>): Promise<T> {
    const result = await write;
    this.invalidateTenant(tenantId);
    return result;
  }

  async resolve(ctx: RequestContext): Promise<AppAbility> {
    const key = `${ctx.tenantId}:${ctx.userId}`;
    const hit = this.cache.get(key);
    if (hit && hit.expires > Date.now()) return hit.ability;
    const ability = await this.db.withTenant(ctx, (tx) => this.compute(tx, ctx.userId));
    this.cache.set(key, { ability, expires: Date.now() + this.ttl });
    return ability;
  }

  /** Permission patterns the user holds through active tenant-wide assignments. */
  async heldPatterns(tx: Tx, userId: string, now = new Date()): Promise<string[]> {
    const rows = await tx
      .selectDistinct({ permission: rolePermissions.permission })
      .from(roleAssignments)
      .innerJoin(rolePermissions, eq(rolePermissions.roleId, roleAssignments.roleId))
      .where(
        and(
          eq(roleAssignments.userId, userId),
          eq(roleAssignments.scopeType, 'tenant'),
          or(isNull(roleAssignments.validFrom), lte(roleAssignments.validFrom, now)),
          or(isNull(roleAssignments.validTo), gt(roleAssignments.validTo, now)),
        ),
      );
    return rows.map((r) => r.permission);
  }

  /** Ability of any user in the current tenant (for "view as user" and approver checks). */
  async compute(tx: Tx, userId: string, now = new Date()): Promise<AppAbility> {
    const rows = await tx
      .select({
        assignmentId: roleAssignments.id,
        roleId: roleAssignments.roleId,
        scopeType: roleAssignments.scopeType,
        scopeId: roleAssignments.scopeId,
        permission: rolePermissions.permission,
      })
      .from(roleAssignments)
      .leftJoin(rolePermissions, eq(rolePermissions.roleId, roleAssignments.roleId))
      .where(
        and(
          eq(roleAssignments.userId, userId),
          or(isNull(roleAssignments.validFrom), lte(roleAssignments.validFrom, now)),
          or(isNull(roleAssignments.validTo), gt(roleAssignments.validTo, now)),
        ),
      );

    const byAssignment = new Map<string, AssignmentGrant>();
    const roleIds = new Set<string>();
    for (const r of rows) {
      roleIds.add(r.roleId);
      const a = byAssignment.get(r.assignmentId) ?? { scopeType: r.scopeType, scopeId: r.scopeId, permissions: [] };
      if (r.permission) a.permissions.push(r.permission);
      byAssignment.set(r.assignmentId, a);
    }

    const subjectFilter = roleIds.size
      ? or(
          and(eq(accessPolicies.subjectType, 'user'), eq(accessPolicies.subjectId, userId)),
          and(eq(accessPolicies.subjectType, 'role'), inArray(accessPolicies.subjectId, [...roleIds])),
        )
      : and(eq(accessPolicies.subjectType, 'user'), eq(accessPolicies.subjectId, userId));
    const policies: PolicyGrant[] = await tx
      .select({
        effect: accessPolicies.effect,
        permission: accessPolicies.permission,
        conditions: accessPolicies.conditions,
        fields: accessPolicies.fields,
      })
      .from(accessPolicies)
      .where(subjectFilter);

    return buildAbility(this.catalog.catalog, {
      userId,
      now,
      timeZone: this.env.DEFAULT_TIME_ZONE,
      assignments: [...byAssignment.values()],
      policies,
    });
  }
}
