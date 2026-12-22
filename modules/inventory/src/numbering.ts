import { sql } from 'drizzle-orm';
import type { Tx } from '@erp/platform';

/** Next number in a yearly sequence: PREFIX-2026-000001. Gap-free per tenant, prefix and year. */
export async function nextNumber(tx: Tx, tenantId: string, prefix: string, date: string): Promise<string> {
  const year = Number(date.slice(0, 4));
  const seq = await tx.execute<{ n: string }>(sql`
    insert into inventory.number_sequences as s (tenant_id, prefix, year, next_value) values (${tenantId}, ${prefix}, ${year}, 2)
    on conflict (tenant_id, prefix, year) do update set next_value = s.next_value + 1
    returning s.next_value - 1 as n`);
  return `${prefix}-${year}-${String(seq.rows[0]!.n).padStart(6, '0')}`;
}
