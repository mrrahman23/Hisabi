import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, gt, isNull, lte, or, sql } from 'drizzle-orm';
import { packRules } from '@casl/ability/extra';
import { type AppAbility, canUse } from '@erp/authz';
import { DATABASE, type Db, newId, type RequestContext, type Tx, writeOutbox } from '@erp/platform';
import {
  type AssignmentChangedV1,
  type CreateAssignmentInput,
  type CreateUserInput,
  IamTopics,
  type UpdateUserInput,
  type UserChangedV1,
} from '@erp/iam-contracts';
import { AbilityService } from './ability.service.js';
import { AuditService } from './audit.service.js';
import { CatalogService } from './catalog.service.js';
import { roleAssignments, roles, users } from './db/schema.js';
import { RolesService } from './roles.service.js';

type UserRow = typeof users.$inferSelect;
export type UserDto = Omit<UserRow, 'tenantId' | 'preferences'>;

export interface AssignmentDto {
  id: string;
  roleId: string;
  roleName: string;
  scopeType: string;
  scopeId: string | null;
  validFrom: Date | null;
  validTo: Date | null;
}

@Injectable()
export class UsersService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    private readonly audit: AuditService,
    private readonly catalog: CatalogService,
    private readonly rolesSvc: RolesService,
    private readonly abilities: AbilityService,
  ) {}

  list(ctx: RequestContext, q: { limit: number; offset: number; search?: string | undefined }): Promise<UserDto[]> {
    return this.db.withTenant(ctx, async (tx) => {
      const term = q.search?.trim();
      const where = term
        ? or(sql`${users.displayName} ilike ${'%' + term + '%'}`, sql`${users.email} ilike ${'%' + term + '%'}`)
        : undefined;
      const rows = await tx.select().from(users).where(where).orderBy(asc(users.displayName)).limit(q.limit).offset(q.offset);
      return rows.map(toDto);
    });
  }

  get(ctx: RequestContext, id: string): Promise<UserDto & { assignments: AssignmentDto[] }> {
    return this.db.withTenant(ctx, async (tx) => {
      const user = await this.load(tx, id);
      return { ...user, assignments: await this.assignmentsOf(tx, id) };
    });
  }

  create(ctx: RequestContext, input: CreateUserInput): Promise<UserDto> {
    return this.db.withTenant(ctx, async (tx) => {
      const id = newId();
      await tx.insert(users).values({ id, tenantId: ctx.tenantId, ...input, status: 'active' });
      const user = await this.load(tx, id);
      await this.audit.record(tx, ctx, { action: 'user.created', entityType: 'iam.user', entityId: id, after: user });
      await emitUser(tx, ctx, { userId: id, change: 'created' });
      return user;
    });
  }

  update(ctx: RequestContext, id: string, input: UpdateUserInput): Promise<UserDto> {
    return this.abilities.refreshAfter(ctx.tenantId, this.db.withTenant(ctx, async (tx) => {
      const before = await this.load(tx, id);
      if (input.status === 'suspended' && before.status !== 'suspended') {
        if (id === ctx.userId) throw new BadRequestException('You cannot suspend yourself');
        await this.assertOwnerRemains(tx, ctx.tenantId, { userId: id });
      }
      await tx.update(users).set({ ...input, updatedAt: new Date() }).where(eq(users.id, id));
      const after = await this.load(tx, id);
      await this.audit.record(tx, ctx, { action: 'user.updated', entityType: 'iam.user', entityId: id, before, after });
      await emitUser(tx, ctx, { userId: id, change: 'updated' });
      return after;
    }));
  }

  addAssignment(ctx: RequestContext, ability: AppAbility, userId: string, input: CreateAssignmentInput): Promise<AssignmentDto> {
    return this.abilities.refreshAfter(ctx.tenantId, this.db.withTenant(ctx, async (tx) => {
      await this.load(tx, userId);
      const role = await this.rolesSvc.load(tx, input.roleId);
      this.catalog.assertCanDelegate(ability, role.permissions, await this.abilities.heldPatterns(tx, ctx.userId));
      const id = newId();
      await tx.insert(roleAssignments).values({
        id,
        tenantId: ctx.tenantId,
        userId,
        roleId: input.roleId,
        scopeType: input.scopeType,
        scopeId: input.scopeId ?? null,
        validFrom: input.validFrom ?? null,
        validTo: input.validTo ?? null,
        createdBy: ctx.userId,
      });
      const created = (await this.assignmentsOf(tx, userId)).find((a) => a.id === id)!;
      await this.audit.record(tx, ctx, { action: 'assignment.created', entityType: 'iam.user', entityId: userId, after: created });
      await emitAssignment(tx, ctx, { userId, assignmentId: id, change: 'created' });
      return created;
    }));
  }

  removeAssignment(ctx: RequestContext, userId: string, assignmentId: string): Promise<void> {
    return this.abilities.refreshAfter(ctx.tenantId, this.db.withTenant(ctx, async (tx) => {
      const before = (await this.assignmentsOf(tx, userId)).find((a) => a.id === assignmentId);
      if (!before) throw new NotFoundException('Assignment not found');
      await this.assertOwnerRemains(tx, ctx.tenantId, { assignmentId });
      await tx.delete(roleAssignments).where(eq(roleAssignments.id, assignmentId));
      await this.audit.record(tx, ctx, { action: 'assignment.deleted', entityType: 'iam.user', entityId: userId, before });
      await emitAssignment(tx, ctx, { userId, assignmentId, change: 'deleted' });
    }));
  }

  /** "View as user": the permissions another user effectively has. */
  effectiveAccess(ctx: RequestContext, userId: string) {
    return this.db.withTenant(ctx, async (tx) => {
      await this.load(tx, userId);
      const ability = await this.abilities.compute(tx, userId);
      return describeAbility(this.catalog, ability);
    });
  }

  async load(tx: Tx, id: string): Promise<UserDto> {
    const [u] = await tx.select().from(users).where(eq(users.id, id));
    if (!u) throw new NotFoundException('User not found');
    return toDto(u);
  }

  async preferencesOf(tx: Tx, userId: string): Promise<Record<string, unknown>> {
    const [u] = await tx.select({ p: users.preferences }).from(users).where(eq(users.id, userId));
    return u?.p ?? {};
  }

  /** `preferences || patch`, then drop keys patched to null. One statement, so concurrent tabs don't lose keys. */
  async mergePreferences(tx: Tx, userId: string, patch: Record<string, unknown>): Promise<Record<string, unknown>> {
    const removed = Object.entries(patch).filter(([, v]) => v === null).map(([k]) => k);
    const [u] = await tx
      .update(users)
      .set({ preferences: removed.length
        ? sql`(${users.preferences} || ${JSON.stringify(patch)}::jsonb) - array[${sql.join(removed.map((k) => sql`${k}`), sql`, `)}]::text[]`
        : sql`${users.preferences} || ${JSON.stringify(patch)}::jsonb` })
      .where(eq(users.id, userId))
      .returning({ p: users.preferences });
    if (!u) throw new NotFoundException('User not found');
    return u.p;
  }

  async assignmentsOf(tx: Tx, userId: string): Promise<AssignmentDto[]> {
    return tx
      .select({
        id: roleAssignments.id,
        roleId: roleAssignments.roleId,
        roleName: roles.name,
        scopeType: roleAssignments.scopeType,
        scopeId: roleAssignments.scopeId,
        validFrom: roleAssignments.validFrom,
        validTo: roleAssignments.validTo,
      })
      .from(roleAssignments)
      .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
      .where(eq(roleAssignments.userId, userId))
      .orderBy(asc(roles.name));
  }

  /** Never leave a tenant without an active, tenant-wide Owner. */
  private async assertOwnerRemains(tx: Tx, tenantId: string, removing: { userId?: string; assignmentId?: string }): Promise<void> {
    // Serialize owner changes per tenant so two concurrent removals can't both pass this check.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${'iam.owners:' + tenantId}, 0))`);
    const now = new Date();
    const owners = await tx
      .select({ id: roleAssignments.id, userId: roleAssignments.userId })
      .from(roleAssignments)
      .innerJoin(roles, eq(roles.id, roleAssignments.roleId))
      .innerJoin(users, eq(users.id, roleAssignments.userId))
      .where(
        and(
          eq(roles.code, 'owner'),
          eq(roles.isSystem, true),
          eq(roleAssignments.scopeType, 'tenant'),
          eq(users.status, 'active'),
          or(isNull(roleAssignments.validFrom), lte(roleAssignments.validFrom, now)),
          or(isNull(roleAssignments.validTo), gt(roleAssignments.validTo, now)),
        ),
      );
    const remaining = owners.filter((o) => o.id !== removing.assignmentId && o.userId !== removing.userId);
    if (remaining.length < owners.length && remaining.length === 0) {
      throw new ConflictException('This is the last Owner; assign another Owner first');
    }
  }
}

/** Permissions usable at least somewhere, plus CASL rules for the frontend. */
export function describeAbility(catalog: CatalogService, ability: AppAbility) {
  return {
    permissions: catalog.catalog.all().map((d) => d.key).filter((k) => canUse(ability, k)),
    rules: packRules(ability.rules),
  };
}

function toDto(u: UserRow): UserDto {
  const { tenantId: _t, preferences: _p, ...rest } = u;
  return rest;
}
function emitUser(tx: Tx, ctx: RequestContext, payload: UserChangedV1) {
  return writeOutbox(tx, 'iam', { tenantId: ctx.tenantId, topic: IamTopics.UserChanged, payload });
}
function emitAssignment(tx: Tx, ctx: RequestContext, payload: AssignmentChangedV1) {
  return writeOutbox(tx, 'iam', { tenantId: ctx.tenantId, topic: IamTopics.AssignmentChanged, payload });
}
