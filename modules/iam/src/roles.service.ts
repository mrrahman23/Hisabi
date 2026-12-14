import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { asc, count, eq } from 'drizzle-orm';
import type { AppAbility } from '@erp/authz';
import { DATABASE, type Db, newId, type RequestContext, type Tx, writeOutbox } from '@erp/platform';
import { type CreateRoleInput, IamTopics, type RoleChangedV1, type UpdateRoleInput } from '@erp/iam-contracts';
import { AbilityService } from './ability.service.js';
import { AuditService } from './audit.service.js';
import { CatalogService } from './catalog.service.js';
import { roleAssignments, rolePermissions, roles } from './db/schema.js';

export interface RoleDto {
  id: string;
  code: string | null;
  name: string;
  description: string;
  isSystem: boolean;
  permissions: string[];
}

@Injectable()
export class RolesService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    private readonly catalog: CatalogService,
    private readonly audit: AuditService,
    private readonly abilities: AbilityService,
  ) {}

  list(ctx: RequestContext): Promise<RoleDto[]> {
    return this.db.withTenant(ctx, async (tx) => {
      const rs = await tx.select().from(roles).orderBy(asc(roles.isSystem), asc(roles.name));
      const ps = await tx.select().from(rolePermissions);
      return rs.map((r) => toDto(r, ps.filter((p) => p.roleId === r.id).map((p) => p.permission)));
    });
  }

  get(ctx: RequestContext, id: string): Promise<RoleDto> {
    return this.db.withTenant(ctx, (tx) => this.load(tx, id));
  }

  create(ctx: RequestContext, ability: AppAbility, input: CreateRoleInput): Promise<RoleDto> {
    this.catalog.validatePatterns(input.permissions);
    return this.abilities.refreshAfter(ctx.tenantId, this.db.withTenant(ctx, async (tx) => {
      this.catalog.assertCanDelegate(ability, input.permissions, await this.abilities.heldPatterns(tx, ctx.userId));
      const id = newId();
      await tx.insert(roles).values({ id, tenantId: ctx.tenantId, name: input.name, description: input.description, isSystem: false });
      await setPermissions(tx, id, input.permissions);
      const role = await this.load(tx, id);
      await this.audit.record(tx, ctx, { action: 'role.created', entityType: 'iam.role', entityId: id, after: role });
      await emit(tx, ctx, { roleId: id, change: 'created' });
      return role;
    }));
  }

  update(ctx: RequestContext, ability: AppAbility, id: string, input: UpdateRoleInput): Promise<RoleDto> {
    if (input.permissions) this.catalog.validatePatterns(input.permissions);
    return this.abilities.refreshAfter(ctx.tenantId, this.db.withTenant(ctx, async (tx) => {
      if (input.permissions) {
        this.catalog.assertCanDelegate(ability, input.permissions, await this.abilities.heldPatterns(tx, ctx.userId));
      }
      const before = await this.load(tx, id);
      if (before.isSystem) throw new ForbiddenException('System roles cannot be edited. Create a copy instead.');
      const patch: Partial<typeof roles.$inferInsert> = { updatedAt: new Date() };
      if (input.name !== undefined) patch.name = input.name;
      if (input.description !== undefined) patch.description = input.description;
      await tx.update(roles).set(patch).where(eq(roles.id, id));
      if (input.permissions) await setPermissions(tx, id, input.permissions);
      const after = await this.load(tx, id);
      await this.audit.record(tx, ctx, { action: 'role.updated', entityType: 'iam.role', entityId: id, before, after });
      await emit(tx, ctx, { roleId: id, change: 'updated' });
      return after;
    }));
  }

  remove(ctx: RequestContext, id: string): Promise<void> {
    return this.abilities.refreshAfter(ctx.tenantId, this.db.withTenant(ctx, async (tx) => {
      const before = await this.load(tx, id);
      if (before.isSystem) throw new ForbiddenException('System roles cannot be deleted');
      const [used] = await tx.select({ n: count() }).from(roleAssignments).where(eq(roleAssignments.roleId, id));
      if (used && used.n > 0) throw new ConflictException(`Role is assigned to ${used.n} user(s); remove those assignments first`);
      await tx.delete(roles).where(eq(roles.id, id));
      await this.audit.record(tx, ctx, { action: 'role.deleted', entityType: 'iam.role', entityId: id, before });
      await emit(tx, ctx, { roleId: id, change: 'deleted' });
    }));
  }

  /** Role visible to this tenant (own or system template), with permissions. */
  async load(tx: Tx, id: string): Promise<RoleDto> {
    // RLS limits this to the tenant's own roles plus system templates.
    const [r] = await tx.select().from(roles).where(eq(roles.id, id));
    if (!r) throw new NotFoundException('Role not found');
    const ps = await tx.select().from(rolePermissions).where(eq(rolePermissions.roleId, id));
    return toDto(r, ps.map((p) => p.permission));
  }
}

async function setPermissions(tx: Tx, roleId: string, permissions: string[]): Promise<void> {
  await tx.delete(rolePermissions).where(eq(rolePermissions.roleId, roleId));
  const unique = [...new Set(permissions)];
  if (unique.length) await tx.insert(rolePermissions).values(unique.map((permission) => ({ roleId, permission })));
}

function emit(tx: Tx, ctx: RequestContext, payload: RoleChangedV1) {
  return writeOutbox(tx, 'iam', { tenantId: ctx.tenantId, topic: IamTopics.RoleChanged, payload });
}

function toDto(r: typeof roles.$inferSelect, permissions: string[]): RoleDto {
  return { id: r.id, code: r.code, name: r.name, description: r.description, isSystem: r.isSystem, permissions: permissions.sort() };
}
