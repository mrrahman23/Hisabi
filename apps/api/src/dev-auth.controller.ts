import { Body, Controller, ForbiddenException, Inject, Post } from '@nestjs/common';
import { SignJWT } from 'jose';
import { z } from 'zod';
import { Public } from '@erp/authz/nest';
import { DEV_AUDIENCE, DEV_ISSUER } from '@erp/iam';
import { ENV, type Env, ZodPipe } from '@erp/platform';

const DevLoginInput = z.object({ subject: z.string().regex(/^dev-[a-z0-9-]{1,60}$/, 'Dev subjects look like dev-owner') });

/**
 * DEVELOPMENT ONLY: issues a token for a seeded dev user, so the web app can log in before
 * an OIDC provider is set up. Mounted only when DEV_AUTH=true, which the config refuses in
 * production; also re-checked on every call.
 */
@Controller('dev')
export class DevAuthController {
  constructor(@Inject(ENV) private readonly env: Env) {}

  @Post('token')
  @Public()
  async token(@Body(new ZodPipe(DevLoginInput)) body: z.infer<typeof DevLoginInput>) {
    if (!this.env.DEV_AUTH || this.env.NODE_ENV === 'production') throw new ForbiddenException();
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(body.subject)
      .setIssuer(DEV_ISSUER)
      .setAudience(DEV_AUDIENCE)
      .setIssuedAt()
      .setExpirationTime('8h')
      .sign(new TextEncoder().encode(this.env.DEV_JWT_SECRET));
    return { accessToken: token, expiresIn: 8 * 3600 };
  }
}
