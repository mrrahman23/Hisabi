import { BadRequestException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, eq, inArray, max } from 'drizzle-orm';
import { DATABASE, type Db, newId, type RequestContext, type Tx } from '@erp/platform';
import type { CreateWorkflowInput } from '@erp/iam-contracts';
import { AuditService } from './audit.service.js';
import { roles, users, workflowDefinitions, workflowSteps } from './db/schema.js';

type DefRow = typeof workflowDefinitions.$inferSelect;
type StepRow = typeof workflowSteps.$inferSelect;
export type WorkflowDto = Omit<DefRow, 'tenantId'> & { steps: Omit<StepRow, 'tenantId' | 'definitionId'>[] };

@Injectable()
export class WorkflowsService {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  list(ctx: RequestContext, documentType?: string): Promise<WorkflowDto[]> {
    return this.db.withTenant(ctx, async (tx) => {
      const conds = [eq(workflowDefinitions.isActive, true)];
      if (documentType) conds.push(eq(workflowDefinitions.documentType, documentType));
      const defs = await tx
        .select()
        .from(workflowDefinitions)
        .where(and(...conds))
        .orderBy(asc(workflowDefinitions.documentType), asc(workflowDefinitions.priority));
      return this.withSteps(tx, defs);
    });
  }

  /** Create a workflow, or a new version of an existing code (the previous version is retired). */
  create(ctx: RequestContext, input: CreateWorkflowInput): Promise<WorkflowDto> {
    return this.db.withTenant(ctx, async (tx) => {
      await this.assertApproversExist(tx, input);
      const [prev] = await tx
        .select({ version: max(workflowDefinitions.version) })
        .from(workflowDefinitions)
        .where(eq(workflowDefinitions.code, input.code));
      const version = (prev?.version ?? 0) + 1;
      await tx
        .update(workflowDefinitions)
        .set({ isActive: false })
        .where(and(eq(workflowDefinitions.code, input.code), eq(workflowDefinitions.isActive, true)));

      const id = newId();
      await tx.insert(workflowDefinitions).values({
        id,
        tenantId: ctx.tenantId,
        code: input.code,
        version,
        name: input.name,
        documentType: input.documentType,
        condition: (input.condition ?? null) as Record<string, unknown> | null,
        priority: input.priority,
        allowSelfApproval: input.allowSelfApproval,
        isActive: true,
        createdBy: ctx.userId,
      });
      await tx.insert(workflowSteps).values(
        input.steps.map((s, i) => ({
          id: newId(),
          tenantId: ctx.tenantId,
          definitionId: id,
          seq: i + 1,
          name: s.name,
          approverType: s.approverType,
          approverRef: s.approverRef,
          requiredApprovals: s.requiredApprovals,
          slaHours: s.slaHours ?? null,
        })),
      );
      const [created] = await this.withSteps(tx, await tx.select().from(workflowDefinitions).where(eq(workflowDefinitions.id, id)));
      await this.audit.record(tx, ctx, { action: 'workflow.created', entityType: 'iam.workflow', entityId: input.code, after: created });
      return created!;
    });
  }

  retire(ctx: RequestContext, code: string): Promise<void> {
    return this.db.withTenant(ctx, async (tx) => {
      const res = await tx
        .update(workflowDefinitions)
        .set({ isActive: false })
        .where(and(eq(workflowDefinitions.code, code), eq(workflowDefinitions.isActive, true)))
        .returning({ id: workflowDefinitions.id });
      if (res.length === 0) throw new NotFoundException('No active workflow with that code');
      await this.audit.record(tx, ctx, { action: 'workflow.retired', entityType: 'iam.workflow', entityId: code });
    });
  }

  private async withSteps(tx: Tx, defs: DefRow[]): Promise<WorkflowDto[]> {
    if (defs.length === 0) return [];
    const steps = await tx
      .select()
      .from(workflowSteps)
      .where(inArray(workflowSteps.definitionId, defs.map((d) => d.id)))
      .orderBy(asc(workflowSteps.seq));
    return defs.map(({ tenantId: _t, ...d }) => ({
      ...d,
      steps: steps.filter((s) => s.definitionId === d.id).map(({ tenantId: _x, definitionId: _y, ...s }) => s),
    }));
  }

  private async assertApproversExist(tx: Tx, input: CreateWorkflowInput): Promise<void> {
    for (const s of input.steps) {
      const table = s.approverType === 'role' ? roles : users;
      const [found] = await tx.select({ id: table.id }).from(table).where(eq(table.id, s.approverRef));
      if (!found) throw new BadRequestException(`Step "${s.name}": ${s.approverType} ${s.approverRef} not found`);
    }
  }
}

