import { v7 } from 'uuid';

/** Time-ordered UUIDv7: safe to generate in any service or offline client. */
export const newId = (): string => v7();
