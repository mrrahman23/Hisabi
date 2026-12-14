import { BadRequestException, ConflictException, ForbiddenException, type HttpException, UnprocessableEntityException } from '@nestjs/common';

interface PgLikeError { code?: string; constraint?: string; message?: string; cause?: unknown }

function pgError(err: unknown): PgLikeError | undefined {
  let e: unknown = err;
  for (let i = 0; i < 5 && e && typeof e === 'object'; i++) {
    const c = (e as PgLikeError).code;
    if (typeof c === 'string' && /^[0-9A-Z]{5}$/.test(c)) return e as PgLikeError;
    e = (e as PgLikeError).cause;
  }
  return undefined;
}

/** Map Postgres errors to HTTP errors without leaking SQL or internals to clients. */
export function toHttpError(err: unknown): HttpException | undefined {
  const pg = pgError(err);
  if (!pg) return undefined;
  switch (pg.code) {
    case '23505': return new ConflictException(`Already exists (${pg.constraint ?? 'unique'})`);
    case '23503': return new ConflictException('Referenced record is missing or still in use');
    case '23514': return new BadRequestException(`Value not allowed (${pg.constraint ?? 'check'})`);
    case '23502': return new BadRequestException('A required value is missing');
    case '22P02': return new BadRequestException('Malformed value');
    case '42501': return new ForbiddenException('Not allowed');
    case '23P01': return new ConflictException('Overlaps an existing record');
    // RAISE EXCEPTION from our own triggers/functions: messages are written for users.
    case 'P0001': return new UnprocessableEntityException(pg.message ?? 'Rule violated');
    default: return undefined;
  }
}
