import {
  BadRequestException,
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { createRemoteJWKSet, type JWTPayload, jwtVerify } from 'jose';
import { sql } from 'drizzle-orm';
import { type AuthedRequest, isPublicRoute } from '@erp/authz/nest';
import { DATABASE, type Db, ENV, type Env, newId } from '@erp/platform';

interface HttpRequest extends AuthedRequest {
  headers: Record<string, string | string[] | undefined>;
  ip?: string;
}
interface HttpResponse { setHeader(name: string, value: string): void }

export const DEV_ISSUER = 'erp-dev';
export const DEV_AUDIENCE = 'erp-api';
const ASYMMETRIC_ALGS = ['RS256', 'PS256', 'ES256', 'ES384', 'EdDSA'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REQUEST_ID_RE = /^[A-Za-z0-9._-]{1,100}$/;

/**
 * Verifies the bearer token from the OIDC provider (Zitadel/Keycloak), then maps the token
 * subject to an IAM user and tenant. Business data never trusts tenant/user ids from the client.
 */
@Injectable()
export class AuthenticationGuard implements CanActivate {
  private jwks: ReturnType<typeof createRemoteJWKSet> | undefined;

  constructor(
    @Inject(ENV) private readonly env: Env,
    @Inject(DATABASE) private readonly db: Db,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<HttpRequest>();
    const res = context.switchToHttp().getResponse<HttpResponse>();
    const incoming = header(req, 'x-request-id');
    const requestId = incoming && REQUEST_ID_RE.test(incoming) ? incoming : newId();
    res.setHeader('x-request-id', requestId);

    if (isPublicRoute(context)) return true;

    const authz = header(req, 'authorization');
    const token = authz?.startsWith('Bearer ') ? authz.slice(7).trim() : undefined;
    if (!token) throw new UnauthorizedException('Missing bearer token');

    const claims = await this.verify(token);
    if (!claims.sub) throw new UnauthorizedException('Token has no subject');

    const identities = await this.db.system(async (tx) => {
      const r = await tx.execute<{ user_id: string; tenant_id: string; status: string }>(
        sql`select * from iam.resolve_identity(${claims.sub})`,
      );
      return r.rows;
    });
    if (identities.length === 0) throw new ForbiddenException('This account is not linked to any organization');

    // A person can belong to several tenants; they choose one with X-Tenant-Id (validated against memberships).
    let identity = identities[0]!;
    if (identities.length > 1) {
      const wanted = header(req, 'x-tenant-id');
      if (!wanted || !UUID_RE.test(wanted)) throw new BadRequestException('X-Tenant-Id header required: account belongs to several organizations');
      const match = identities.find((i) => i.tenant_id === wanted);
      if (!match) throw new ForbiddenException('Not a member of that organization');
      identity = match;
    }
    if (identity.status !== 'active') throw new ForbiddenException('Account suspended');

    req.auth = { tenantId: identity.tenant_id, userId: identity.user_id, requestId, ip: req.ip };
    return true;
  }

  private async verify(token: string): Promise<JWTPayload> {
    try {
      if (this.env.DEV_AUTH) {
        const key = new TextEncoder().encode(this.env.DEV_JWT_SECRET);
        const { payload } = await jwtVerify(token, key, { issuer: DEV_ISSUER, audience: DEV_AUDIENCE, algorithms: ['HS256'] });
        return payload;
      }
      this.jwks ??= createRemoteJWKSet(await this.discoverJwksUri());
      const { payload } = await jwtVerify(token, this.jwks, {
        issuer: this.env.OIDC_ISSUER,
        ...(this.env.OIDC_AUDIENCE ? { audience: this.env.OIDC_AUDIENCE } : {}),
        algorithms: ASYMMETRIC_ALGS,
      });
      return payload;
    } catch {
      throw new UnauthorizedException('Invalid or expired token');
    }
  }

  /** Standard OIDC discovery; works for Zitadel, Keycloak, Auth0, Entra ID. */
  private async discoverJwksUri(): Promise<URL> {
    const issuer = this.env.OIDC_ISSUER.replace(/\/$/, '');
    const res = await fetch(`${issuer}/.well-known/openid-configuration`);
    if (!res.ok) throw new Error(`OIDC discovery failed: ${res.status}`);
    const doc = (await res.json()) as { jwks_uri?: string; issuer?: string };
    if (!doc.jwks_uri) throw new Error('OIDC discovery document has no jwks_uri');
    return new URL(doc.jwks_uri);
  }
}

function header(req: HttpRequest, name: string): string | undefined {
  const v = req.headers[name];
  return Array.isArray(v) ? v[0] : v;
}
