import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0', ''])
  .default('false')
  .transform((v) => v === 'true' || v === '1');

export const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(3000),
    DATABASE_URL: z.string().url(),
    CORS_ORIGINS: z.string().default(''),
    OIDC_ISSUER: z.string().default(''),
    OIDC_AUDIENCE: z.string().default(''),
    DEV_AUTH: bool,
    DEV_JWT_SECRET: z.string().default(''),
    DEFAULT_TIME_ZONE: z.string().default('UTC'),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && env.DEV_AUTH) {
      ctx.addIssue({ code: 'custom', path: ['DEV_AUTH'], message: 'DEV_AUTH must be false in production' });
    }
    if (env.DEV_AUTH && env.DEV_JWT_SECRET.length < 32) {
      ctx.addIssue({ code: 'custom', path: ['DEV_JWT_SECRET'], message: 'must be at least 32 characters' });
    }
    if (!env.DEV_AUTH && !env.OIDC_ISSUER) {
      ctx.addIssue({ code: 'custom', path: ['OIDC_ISSUER'], message: 'required when DEV_AUTH is off' });
    }
  });

export type Env = z.infer<typeof EnvSchema>;

/** Parse process.env once at startup; fail fast with a readable message. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = EnvSchema.safeParse(source);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n');
    throw new Error(`Invalid environment configuration:\n${issues}`);
  }
  return parsed.data;
}

export const ENV = Symbol('ENV');
