import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { newId, type RequestContext, type Tx } from '@erp/platform';

export interface AuditEntry {
  action: string;
  entityType: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
}

/** Writes to the hash-chained audit log inside the caller's transaction. */
@Injectable()
export class AuditService {
  async record(tx: Tx, ctx: RequestContext, e: AuditEntry): Promise<void> {
    const json = (v: unknown) => (v === undefined || v === null ? null : JSON.stringify(v));
    await tx.execute(sql`
      insert into iam.audit_log (id, tenant_id, actor_id, action, entity_type, entity_id, before, after, ip, request_id, hash)
      values (${newId()}, ${ctx.tenantId}, ${ctx.userId}, ${e.action}, ${e.entityType}, ${e.entityId ?? null},
              ${json(e.before)}::jsonb, ${json(e.after)}::jsonb, ${ctx.ip ?? null}::inet, ${ctx.requestId}, ''::bytea)`);
  }
}
