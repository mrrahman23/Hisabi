/**
 * Policy conditions are stored as JSON (Mongo-style, as CASL expects) and may use placeholders
 * resolved when the ability is built:
 *   "$user.id"        acting user id
 *   "$now"            current instant, ISO-8601
 *   "$today"          today's date in the tenant time zone, YYYY-MM-DD
 *   "$today-3d"       relative dates, units d (days); e.g. a 3-day backdate window
 * Convention: date fields on checked documents are YYYY-MM-DD strings, so comparison is lexical.
 */
export interface PlaceholderContext {
  userId: string;
  now: Date;
  timeZone: string;
}

const TODAY_RE = /^\$today(?:([+-])(\d{1,4})d)?$/;

export function localDate(d: Date, timeZone: string): string {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

function resolveString(value: string, ctx: PlaceholderContext): unknown {
  if (value === '$user.id') return ctx.userId;
  if (value === '$now') return ctx.now.toISOString();
  const m = TODAY_RE.exec(value);
  if (m) {
    const days = m[1] ? Number(m[2]) * (m[1] === '-' ? -1 : 1) : 0;
    // shift by whole days from the tenant-local calendar date (UTC noon avoids DST edges)
    const base = new Date(`${localDate(ctx.now, ctx.timeZone)}T12:00:00Z`);
    base.setUTCDate(base.getUTCDate() + days);
    return base.toISOString().slice(0, 10);
  }
  return value;
}

export function resolvePlaceholders<T>(value: T, ctx: PlaceholderContext): T {
  if (typeof value === 'string') return resolveString(value, ctx) as T;
  if (Array.isArray(value)) return value.map((v) => resolvePlaceholders(v, ctx)) as T;
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = resolvePlaceholders(v, ctx);
    return out as T;
  }
  return value;
}
