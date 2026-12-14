import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq, type SQL } from 'drizzle-orm';
import type { AppAbility } from '@erp/authz';
import { DATABASE, type Db, newId, type RequestContext, type Tx, writeOutbox } from '@erp/platform';
import { type CreatePolicyInput, IamTopics, type PolicyChangedV1 } from '@erp/iam-contracts';
import { AbilityService } from './ability.service.js';
import { AuditService } from './audit.service.js';
import { CatalogService } from './catalog.service.js';
import { accessPolicies, roles, users } from './db/schema.js';

type PolicyRow = typeof accessPolicies.$inferSelect;

@Injectable()
export class PoliciesService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    private readonly catalog: CatalogService,
    private readonly audit: AuditService,
    private readonly abilities: AbilityService,
  ) {}

  list(ctx: RequestContext, f: { subjectType?: 'user' | 'role' | undefined; subjectId?: string | undefined }): Promise<Omit<PolicyRow, 'tenantId'>[]> {
    return this.db.withTenant(ctx, async (tx) => {
      const conds: SQL[] = [];
      if (f.subjectType) conds.push(eq(accessPolicies.subjectType, f.subjectType));
      if (f.subjectId) conds.push(eq(accessPolicies.subjectId, f.subjectId));
      const rows = await tx.select().from(accessPolicies).where(and(...conds)).orderBy(desc(accessPolicies.createdAt));
      return rows.map(({ tenantId: _t, ...r }) => r);
    });
  }

  create(ctx: RequestContext, ability: AppAbility, input: CreatePolicyInput) {
    this.catalog.validatePatterns([input.permission]);
    return this.abilities.refreshAfter(ctx.tenantId, this.db.withTenant(ctx, async (tx) => {
      // An allow-policy grants access, so the same anti-escalation rule as roles applies.
      if (input.effect === 'allow') {
        this.catalog.assertCanDelegate(ability, [input.permission], await this.abilities.heldPatterns(tx, ctx.userId));
      }
      await this.assertSubjectExists(tx, input.subjectType, input.subjectId);
      const id = newId();
      const row = {
        id,
        tenantId: ctx.tenantId,
        subjectType: input.subjectType,
        subjectId: input.subjectId,
        effect: input.effect,
        permission: input.permission,
        conditions: (input.conditions ?? null) as Record<string, unknown> | null,
        fields: input.fields ?? null,
        description: input.description,
        createdBy: ctx.userId,
      };
      await tx.insert(accessPolicies).values(row);
      await this.audit.record(tx, ctx, { action: 'policy.created', entityType: 'iam.policy', entityId: id, after: row });
      await emit(tx, ctx, { policyId: id, subjectType: input.subjectType, subjectId: input.subjectId, change: 'created' });
      const { tenantId: _t, ...dto } = row;
      return dto;
    }));
  }

  remove(ctx: RequestContext, id: string): Promise<void> {
    return this.abilities.refreshAfter(ctx.tenantId, this.db.withTenant(ctx, async (tx) => {
      const [before] = await tx.select().from(accessPolicies).where(eq(accessPolicies.id, id));
      if (!before) throw new NotFoundException('Policy not found');
      await tx.delete(accessPolicies).where(eq(accessPolicies.id, id));
      await this.audit.record(tx, ctx, { action: 'policy.deleted', entityType: 'iam.policy', entityId: id, before });
      await emit(tx, ctx, { policyId: id, subjectType: before.subjectType, subjectId: before.subjectId, change: 'deleted' });
    }));
  }

  private async assertSubjectExists(tx: Tx, type: 'user' | 'role', id: string): Promise<void> {
    const table = type === 'user' ? users : roles;
    const [found] = await tx.select({ id: table.id }).from(table).where(eq(table.id, id));
    if (!found) throw new BadRequestException(`${type} ${id} not found`);
  }
}

function emit(tx: Tx, ctx: RequestContext, payload: PolicyChangedV1) {
  return writeOutbox(tx, 'iam', { tenantId: ctx.tenantId, topic: IamTopics.PolicyChanged, payload });
}
