import { ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, count, desc, eq, inArray, sql } from 'drizzle-orm';
import { guard } from '@ucast/mongo2js';
import { DATABASE, type Db, newId, type RequestContext, type Tx, writeOutbox } from '@erp/platform';
import {
  type ApprovalDecidedV1,
  type ApprovalRequestedV1,
  type ApprovalsApi,
  type DecisionInput,
  IamTopics,
  type SubmitForApprovalInput,
  type SubmitResult,
} from '@erp/iam-contracts';
import { approverRejection, evaluateStep } from './approval-engine.js';
import { AuditService } from './audit.service.js';
import { approvalActions, approvalRequests, roles, users, workflowDefinitions, workflowSteps } from './db/schema.js';

type RequestRow = typeof approvalRequests.$inferSelect;

/**
 * SQL: role ids the user holds that apply to a request's document. A tenant-wide assignment
 * always applies; a branch/company/location assignment applies only when the snapshot's
 * matching *_id field equals the assignment's scope.
 */
const applicableRoleIds = (userId: string, snapshotExpr: ReturnType<typeof sql>) => sql`
  select ra.role_id from iam.role_assignments ra
   where ra.user_id = ${userId}
     and (ra.valid_from is null or ra.valid_from <= now())
     and (ra.valid_to is null or ra.valid_to > now())
     and (ra.scope_type = 'tenant' or (${snapshotExpr}) ->> (ra.scope_type || '_id') = ra.scope_id::text)`;

@Injectable()
export class ApprovalsService implements ApprovalsApi {
  constructor(
    @Inject(DATABASE) private readonly db: Db,
    private readonly audit: AuditService,
  ) {}

  /** Called by owning modules (in-process now, over the network later). */
  submit(ctx: RequestContext, input: SubmitForApprovalInput): Promise<SubmitResult> {
    return this.db.withTenant(ctx, async (tx) => {
      const defs = await tx
        .select()
        .from(workflowDefinitions)
        .where(and(eq(workflowDefinitions.documentType, input.documentType), eq(workflowDefinitions.isActive, true)))
        .orderBy(asc(workflowDefinitions.priority), desc(workflowDefinitions.createdAt));
      const def = defs.find((d) => !d.condition || guard(d.condition as Record<string, unknown>)(input.snapshot));
      if (!def) return { required: false } as const;

      const [first] = await tx
        .select({ seq: workflowSteps.seq })
        .from(workflowSteps)
        .where(eq(workflowSteps.definitionId, def.id))
        .orderBy(asc(workflowSteps.seq))
        .limit(1);
      if (!first) throw new ConflictException(`Workflow ${def.code} has no steps`);

      const id = newId();
      await tx.insert(approvalRequests).values({
        id,
        tenantId: ctx.tenantId,
        documentType: input.documentType,
        documentId: input.documentId,
        definitionId: def.id,
        snapshot: input.snapshot,
        requestedBy: ctx.userId,
        currentSeq: first.seq,
        status: 'pending',
      });
      await this.audit.record(tx, ctx, { action: 'approval.requested', entityType: input.documentType, entityId: input.documentId, after: { requestId: id, workflow: def.code, version: def.version } });
      const payload: ApprovalRequestedV1 = { requestId: id, documentType: input.documentType, documentId: input.documentId, requestedBy: ctx.userId, currentStep: first.seq };
      await writeOutbox(tx, 'iam', { tenantId: ctx.tenantId, topic: IamTopics.ApprovalRequested, payload });
      return { required: true, requestId: id, status: 'pending' } as const;
    });
  }

  /** Requests; with `mine`, only pending ones where the caller is an approver of the current step. */
  list(ctx: RequestContext, q: { status?: RequestRow['status'] | undefined; mine: boolean; limit: number; offset: number }) {
    return this.db.withTenant(ctx, async (tx) => {
      const conds = [];
      if (q.status) conds.push(eq(approvalRequests.status, q.status));
      if (q.mine) {
        conds.push(eq(approvalRequests.status, 'pending'));
        conds.push(sql`exists (
          select 1 from iam.workflow_steps s
           where s.definition_id = ${approvalRequests.definitionId} and s.seq = ${approvalRequests.currentSeq}
             and ((s.approver_type = 'user' and s.approver_ref = ${ctx.userId})
               or (s.approver_type = 'role' and s.approver_ref in (${applicableRoleIds(ctx.userId, sql`${approvalRequests.snapshot}`)})))
             and not exists (select 1 from iam.approval_actions a
                              where a.request_id = ${approvalRequests.id} and a.seq = s.seq and a.actor_id = ${ctx.userId}))`);
      }
      const rows = await tx
        .select()
        .from(approvalRequests)
        .where(and(...conds))
        .orderBy(desc(approvalRequests.createdAt))
        .limit(q.limit)
        .offset(q.offset);
      const names = await this.names(tx, rows.map((r) => r.requestedBy), []);
      return rows.map(({ tenantId: _t, ...r }) => ({ ...r, requestedByName: names.get(r.requestedBy) ?? null }));
    });
  }

  /**
   * Display names of the people and roles a request mentions. Approvers often cannot read the user list,
   * so the request carries the names it needs.
   */
  private async names(tx: Tx, userIds: string[], roleIds: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const u = [...new Set(userIds)];
    const r = [...new Set(roleIds)];
    if (u.length) for (const x of await tx.select({ id: users.id, name: users.displayName }).from(users).where(inArray(users.id, u))) out.set(x.id, x.name);
    if (r.length) for (const x of await tx.select({ id: roles.id, name: roles.name }).from(roles).where(inArray(roles.id, r))) out.set(x.id, x.name);
    return out;
  }

  get(ctx: RequestContext, id: string) {
    return this.db.withTenant(ctx, (tx) => this.detail(tx, id));
  }

  decide(ctx: RequestContext, id: string, input: DecisionInput) {
    return this.db.withTenant(ctx, async (tx) => {
      const [req] = await tx.select().from(approvalRequests).where(eq(approvalRequests.id, id)).for('update');
      if (!req) throw new NotFoundException('Approval request not found');
      if (req.status !== 'pending') throw new ConflictException(`Request is already ${req.status}`);

      const [def] = await tx.select().from(workflowDefinitions).where(eq(workflowDefinitions.id, req.definitionId));
      const steps = await tx.select().from(workflowSteps).where(eq(workflowSteps.definitionId, req.definitionId));
      const step = steps.find((s) => s.seq === req.currentSeq);
      if (!def || !step) throw new ConflictException('Workflow definition is incomplete');

      const roleRows = await tx.execute<{ role_id: string }>(
        applicableRoleIds(ctx.userId, sql`${JSON.stringify(req.snapshot)}::jsonb`),
      );
      const [acted] = await tx
        .select({ n: count() })
        .from(approvalActions)
        .where(and(eq(approvalActions.requestId, id), eq(approvalActions.seq, step.seq), eq(approvalActions.actorId, ctx.userId)));

      const reason = approverRejection({
        actorId: ctx.userId,
        requestedBy: req.requestedBy,
        allowSelfApproval: def.allowSelfApproval,
        alreadyActedInStep: (acted?.n ?? 0) > 0,
        approverType: step.approverType,
        approverRef: step.approverRef,
        actorRoleIds: roleRows.rows.map((r) => r.role_id),
      });
      if (reason) throw new ForbiddenException(reason);

      await tx.insert(approvalActions).values({
        id: newId(),
        tenantId: ctx.tenantId,
        requestId: id,
        seq: step.seq,
        actorId: ctx.userId,
        decision: input.decision,
        comment: input.comment ?? null,
      });
      const [approvals] = await tx
        .select({ n: count() })
        .from(approvalActions)
        .where(and(eq(approvalActions.requestId, id), eq(approvalActions.seq, step.seq), eq(approvalActions.decision, 'approve')));

      const outcome = evaluateStep(steps, step.seq, input.decision, approvals?.n ?? 0);
      if (outcome.kind === 'advance') {
        await tx.update(approvalRequests).set({ currentSeq: outcome.nextSeq }).where(eq(approvalRequests.id, id));
      } else if (outcome.kind === 'approved' || outcome.kind === 'rejected') {
        await tx.update(approvalRequests).set({ status: outcome.kind, decidedAt: new Date() }).where(eq(approvalRequests.id, id));
        const payload: ApprovalDecidedV1 = { requestId: id, documentType: req.documentType, documentId: req.documentId, outcome: outcome.kind, decidedBy: ctx.userId };
        await writeOutbox(tx, 'iam', { tenantId: ctx.tenantId, topic: IamTopics.ApprovalDecided, payload });
      }
      await this.audit.record(tx, ctx, {
        action: `approval.${input.decision}`,
        entityType: req.documentType,
        entityId: req.documentId,
        after: { requestId: id, step: step.seq, outcome: outcome.kind, comment: input.comment ?? null },
      });
      return this.detail(tx, id);
    });
  }

  private async detail(tx: Tx, id: string) {
    const [req] = await tx.select().from(approvalRequests).where(eq(approvalRequests.id, id));
    if (!req) throw new NotFoundException('Approval request not found');
    const steps = await tx.select().from(workflowSteps).where(eq(workflowSteps.definitionId, req.definitionId)).orderBy(asc(workflowSteps.seq));
    const actions = await tx.select().from(approvalActions).where(eq(approvalActions.requestId, id)).orderBy(asc(approvalActions.createdAt));
    const { tenantId: _t, ...request } = req;
    const names = await this.names(
      tx,
      [req.requestedBy, ...actions.map((a) => a.actorId), ...steps.filter((s) => s.approverType === 'user').map((s) => s.approverRef)],
      steps.filter((s) => s.approverType === 'role').map((s) => s.approverRef),
    );
    return {
      ...request,
      names: Object.fromEntries(names),
      steps: steps.map(({ tenantId: _x, definitionId: _y, ...s }) => s),
      actions: actions.map(({ tenantId: _x, ...a }) => a),
    };
  }
}
