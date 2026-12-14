import { sql } from 'drizzle-orm';
import type { Db, Tx } from './db.js';
import type { DomainEvent, EventBus } from './events.js';
import { newId } from './ids.js';

/**
 * Transactional outbox. The event row is written in the SAME transaction as the
 * business change, so an event is never lost and never sent for a rolled-back change.
 * Each module owns `<schema>.outbox` plus `<schema>.outbox_claim(n)` and
 * `<schema>.outbox_done(ids)` SECURITY DEFINER functions (see migrations).
 */
export async function writeOutbox(
  tx: Tx,
  schema: string,
  e: { tenantId: string; topic: string; payload: unknown },
): Promise<string> {
  const id = newId();
  await tx.execute(
    sql`insert into ${sql.identifier(schema)}.outbox (id, tenant_id, topic, payload)
        values (${id}, ${e.tenantId}, ${e.topic}, ${JSON.stringify(e.payload)}::jsonb)`,
  );
  return id;
}

interface OutboxRow {
  id: string;
  tenant_id: string;
  topic: string;
  payload: unknown;
  created_at: string | Date;
  [key: string]: unknown;
}

/** Polls one module's outbox and publishes to the bus. At-least-once delivery. */
export class OutboxRelay {
  private timer: NodeJS.Timeout | undefined;
  private running = false;

  constructor(
    private readonly db: Db,
    private readonly schema: string,
    private readonly bus: EventBus,
    private readonly intervalMs = 1000,
    private readonly onError: (err: unknown) => void = (err) => console.error('[outbox]', err),
  ) {}

  start(): void {
    this.timer = setInterval(() => void this.tick(), this.intervalMs);
    this.timer.unref();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Publish one batch; returns the number of events delivered. */
  async tick(batch = 100): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      return await this.db.system(async (tx) => {
        const s = sql.identifier(this.schema);
        const res = await tx.execute<OutboxRow>(sql`select * from ${s}.outbox_claim(${batch})`);
        const done: string[] = [];
        for (const row of res.rows) {
          const event: DomainEvent = {
            id: row.id,
            topic: row.topic,
            tenantId: row.tenant_id,
            occurredAt: new Date(row.created_at).toISOString(),
            payload: row.payload,
          };
          try {
            await this.bus.publish(event);
            done.push(row.id);
          } catch (err) {
            this.onError(err);
          }
        }
        if (done.length) {
          await tx.execute(
            sql`select ${s}.outbox_done(array(select jsonb_array_elements_text(${JSON.stringify(done)}::jsonb)::uuid))`,
          );
        }
        return done.length;
      });
    } catch (err) {
      this.onError(err);
      return 0;
    } finally {
      this.running = false;
    }
  }
}
