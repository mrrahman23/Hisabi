import { Body, Controller, Delete, Get, HttpCode, Inject, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { type AppAbility } from '@erp/authz';
import { Auth, Authenticated, CurrentAbility, RequirePermission } from '@erp/authz/nest';
import { DATABASE, type Db, type RequestContext, ZodPipe } from '@erp/platform';
import {
  CreateAssignmentInput,
  CreatePolicyInput,
  CreateRoleInput,
  CreateUserInput,
  CreateWorkflowInput,
  DecisionInput,
  DocumentType,
  ListQuery,
  SubmitForApprovalInput,
  UpdatePreferencesInput,
  UpdateRoleInput,
  UpdateUserInput,
} from '@erp/iam-contracts';
import { ApprovalsService } from '../approvals.service.js';
import { CatalogService } from '../catalog.service.js';
import { PoliciesService } from '../policies.service.js';
import { RolesService } from '../roles.service.js';
import { describeAbility, UsersService } from '../users.service.js';
import { WorkflowsService } from '../workflows.service.js';

const anyUuid = new ParseUUIDPipe();

@Controller('v1/iam/me')
export class MeController {
  constructor(
    private readonly users: UsersService,
    private readonly catalog: CatalogService,
    @Inject(DATABASE) private readonly db: Db,
  ) {}

  /** Profile + what the user can do. The frontend uses `rules` with CASL to show/hide UI. */
  @Get()
  @Authenticated()
  async me(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility) {
    const { user, preferences } = await this.db.withTenant(ctx, async (tx) => ({
      user: { ...(await this.users.load(tx, ctx.userId)), assignments: await this.users.assignmentsOf(tx, ctx.userId) },
      preferences: await this.users.preferencesOf(tx, ctx.userId),
    }));
    return { user, preferences, tenantId: ctx.tenantId, ...describeAbility(this.catalog, ability) };
  }

  /** Shallow-merge the user's own UI preferences (e.g. guided tours seen); `null` removes a key. */
  @Patch('preferences')
  @Authenticated()
  updatePreferences(@Auth() ctx: RequestContext, @Body(new ZodPipe(UpdatePreferencesInput)) body: UpdatePreferencesInput) {
    return this.db.withTenant(ctx, (tx) => this.users.mergePreferences(tx, ctx.userId, body));
  }
}

@Controller('v1/iam/permissions')
export class PermissionsController {
  constructor(private readonly catalog: CatalogService) {}

  @Get()
  @RequirePermission('iam.permission:read')
  list() {
    const byModule: Record<string, { key: string; description: string; scopes: readonly string[]; sensitive: boolean }[]> = {};
    for (const d of this.catalog.catalog.all()) {
      const m = d.key.split('.')[0]!;
      (byModule[m] ??= []).push({ key: d.key, description: d.description, scopes: d.scopes ?? ['tenant', 'company', 'branch', 'location'], sensitive: !!d.sensitive });
    }
    return { modules: byModule, roleTemplates: this.catalog.catalog.roleTemplates() };
  }
}

@Controller('v1/iam/roles')
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Get()
  @RequirePermission('iam.role:read')
  list(@Auth() ctx: RequestContext) {
    return this.roles.list(ctx);
  }

  @Get(':id')
  @RequirePermission('iam.role:read')
  get(@Auth() ctx: RequestContext, @Param('id', anyUuid) id: string) {
    return this.roles.get(ctx, id);
  }

  @Post()
  @RequirePermission('iam.role:create')
  create(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Body(new ZodPipe(CreateRoleInput)) body: CreateRoleInput) {
    return this.roles.create(ctx, ability, body);
  }

  @Patch(':id')
  @RequirePermission('iam.role:update')
  update(
    @Auth() ctx: RequestContext,
    @CurrentAbility() ability: AppAbility,
    @Param('id', anyUuid) id: string,
    @Body(new ZodPipe(UpdateRoleInput)) body: UpdateRoleInput,
  ) {
    return this.roles.update(ctx, ability, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('iam.role:delete')
  remove(@Auth() ctx: RequestContext, @Param('id', anyUuid) id: string) {
    return this.roles.remove(ctx, id);
  }
}

const UserListQuery = ListQuery.extend({ search: z.string().max(100).optional() });

@Controller('v1/iam/users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @RequirePermission('iam.user:read')
  list(@Auth() ctx: RequestContext, @Query(new ZodPipe(UserListQuery)) q: z.infer<typeof UserListQuery>) {
    return this.users.list(ctx, q);
  }

  @Get(':id')
  @RequirePermission('iam.user:read')
  get(@Auth() ctx: RequestContext, @Param('id', anyUuid) id: string) {
    return this.users.get(ctx, id);
  }

  /** "View as this user": effective permissions after roles, scopes and policies. */
  @Get(':id/access')
  @RequirePermission('iam.user:read')
  access(@Auth() ctx: RequestContext, @Param('id', anyUuid) id: string) {
    return this.users.effectiveAccess(ctx, id);
  }

  @Post()
  @RequirePermission('iam.user:create')
  create(@Auth() ctx: RequestContext, @Body(new ZodPipe(CreateUserInput)) body: CreateUserInput) {
    return this.users.create(ctx, body);
  }

  @Patch(':id')
  @RequirePermission('iam.user:update')
  update(@Auth() ctx: RequestContext, @Param('id', anyUuid) id: string, @Body(new ZodPipe(UpdateUserInput)) body: UpdateUserInput) {
    return this.users.update(ctx, id, body);
  }

  @Post(':id/assignments')
  @RequirePermission('iam.assignment:manage')
  assign(
    @Auth() ctx: RequestContext,
    @CurrentAbility() ability: AppAbility,
    @Param('id', anyUuid) id: string,
    @Body(new ZodPipe(CreateAssignmentInput)) body: CreateAssignmentInput,
  ) {
    return this.users.addAssignment(ctx, ability, id, body);
  }

  @Delete(':id/assignments/:assignmentId')
  @HttpCode(204)
  @RequirePermission('iam.assignment:manage')
  unassign(@Auth() ctx: RequestContext, @Param('id', anyUuid) id: string, @Param('assignmentId', anyUuid) assignmentId: string) {
    return this.users.removeAssignment(ctx, id, assignmentId);
  }
}

const PolicyQuery = z.object({ subjectType: z.enum(['user', 'role']).optional(), subjectId: z.string().uuid().optional() });

@Controller('v1/iam/policies')
export class PoliciesController {
  constructor(private readonly policies: PoliciesService) {}

  @Get()
  @RequirePermission('iam.policy:read')
  list(@Auth() ctx: RequestContext, @Query(new ZodPipe(PolicyQuery)) q: z.infer<typeof PolicyQuery>) {
    return this.policies.list(ctx, q);
  }

  @Post()
  @RequirePermission('iam.policy:manage')
  create(@Auth() ctx: RequestContext, @CurrentAbility() ability: AppAbility, @Body(new ZodPipe(CreatePolicyInput)) body: CreatePolicyInput) {
    return this.policies.create(ctx, ability, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @RequirePermission('iam.policy:manage')
  remove(@Auth() ctx: RequestContext, @Param('id', anyUuid) id: string) {
    return this.policies.remove(ctx, id);
  }
}

const WorkflowQuery = z.object({ documentType: DocumentType.optional() });

@Controller('v1/iam/workflows')
export class WorkflowsController {
  constructor(private readonly workflows: WorkflowsService) {}

  @Get()
  @RequirePermission('iam.workflow:read')
  list(@Auth() ctx: RequestContext, @Query(new ZodPipe(WorkflowQuery)) q: z.infer<typeof WorkflowQuery>) {
    return this.workflows.list(ctx, q.documentType);
  }

  @Post()
  @RequirePermission('iam.workflow:manage')
  create(@Auth() ctx: RequestContext, @Body(new ZodPipe(CreateWorkflowInput)) body: CreateWorkflowInput) {
    return this.workflows.create(ctx, body);
  }

  @Delete(':code')
  @HttpCode(204)
  @RequirePermission('iam.workflow:manage')
  retire(@Auth() ctx: RequestContext, @Param('code') code: string) {
    return this.workflows.retire(ctx, code);
  }
}

const ApprovalQuery = ListQuery.extend({
  status: z.enum(['pending', 'approved', 'rejected', 'cancelled']).optional(),
  mine: z.enum(['true', 'false']).default('false').transform((v) => v === 'true'),
});

@Controller('v1/iam/approvals')
export class ApprovalsController {
  constructor(private readonly approvals: ApprovalsService) {}

  @Get()
  @RequirePermission('iam.approval:read')
  list(@Auth() ctx: RequestContext, @Query(new ZodPipe(ApprovalQuery)) q: z.infer<typeof ApprovalQuery>) {
    return this.approvals.list(ctx, q);
  }

  @Get(':id')
  @RequirePermission('iam.approval:read')
  get(@Auth() ctx: RequestContext, @Param('id', anyUuid) id: string) {
    return this.approvals.get(ctx, id);
  }

  /** For external software integrating over HTTP; in-process modules call ApprovalsApi.submit. */
  @Post()
  @RequirePermission('iam.approval:submit')
  submit(@Auth() ctx: RequestContext, @Body(new ZodPipe(SubmitForApprovalInput)) body: SubmitForApprovalInput) {
    return this.approvals.submit(ctx, body);
  }

  /** Eligibility is decided by the workflow step (approver role/user), not by a route permission. */
  @Post(':id/decision')
  @HttpCode(200)
  @Authenticated()
  decide(@Auth() ctx: RequestContext, @Param('id', anyUuid) id: string, @Body(new ZodPipe(DecisionInput)) body: DecisionInput) {
    return this.approvals.decide(ctx, id, body);
  }
}

const AuditQuery = ListQuery.extend({ entityType: z.string().max(100).optional(), entityId: z.string().max(100).optional() });

@Controller('v1/iam/audit')
export class AuditController {
  constructor(@Inject(DATABASE) private readonly db: Db) {}

  @Get()
  @RequirePermission('iam.audit:read')
  list(@Auth() ctx: RequestContext, @Query(new ZodPipe(AuditQuery)) q: z.infer<typeof AuditQuery>) {
    return this.db.withTenant(ctx, async (tx) => {
      const r = await tx.execute(sql`
        select seq, id, actor_id, action, entity_type, entity_id, before, after, host(ip) as ip, request_id, created_at,
               encode(hash, 'hex') as hash
          from iam.audit_log
         where (${q.entityType ?? null}::text is null or entity_type = ${q.entityType ?? null})
           and (${q.entityId ?? null}::text is null or entity_id = ${q.entityId ?? null})
         order by seq desc limit ${q.limit} offset ${q.offset}`);
      return r.rows;
    });
  }

  /** Recomputes the hash chain; `intact: false` means a row was altered or removed outside the API. */
  @Get('verify')
  @RequirePermission('iam.audit:read')
  verify(@Auth() ctx: RequestContext) {
    return this.db.withTenant(ctx, async (tx) => {
      const r = await tx.execute<{ broken_at: string | null }>(sql`select iam.verify_audit_chain() as broken_at`);
      const brokenAt = r.rows[0]?.broken_at ?? null;
      return { intact: brokenAt === null, brokenAtSeq: brokenAt };
    });
  }
}

export const IAM_CONTROLLERS = [
  MeController,
  PermissionsController,
  RolesController,
  UsersController,
  PoliciesController,
  WorkflowsController,
  ApprovalsController,
  AuditController,
];
