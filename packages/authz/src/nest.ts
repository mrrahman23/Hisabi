import 'reflect-metadata';
import {
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  ForbiddenException,
  Inject,
  Injectable,
  SetMetadata,
  UnauthorizedException,
} from '@nestjs/common';
import type { RequestContext } from '@erp/platform';
import { type AppAbility, canUse } from './ability.js';

/** Implemented by IAM in-process today; a cached remote client after a service split. */
export interface AbilityResolver {
  resolve(ctx: RequestContext): Promise<AppAbility>;
}
export const ABILITY_RESOLVER = Symbol('ABILITY_RESOLVER');

const PUBLIC_KEY = 'erp:public';
const PERMISSION_KEY = 'erp:permission';

/** Route needs no authentication (health checks). */
export const Public = () => SetMetadata(PUBLIC_KEY, true);

/**
 * Route requires this permission (or, given several, any one of them). Routes WITHOUT this decorator
 * are denied unless marked @Authenticated().
 */
export const RequirePermission = (key: string, ...alternatives: string[]) =>
  SetMetadata(PERMISSION_KEY, alternatives.length ? [key, ...alternatives] : key);

/** Route only needs a logged-in user (e.g. GET /me). */
export const Authenticated = () => SetMetadata(PERMISSION_KEY, '__authenticated__');

export interface AuthedRequest {
  auth?: RequestContext;
  ability?: AppAbility;
}

/**
 * Read route metadata (handler first, then controller) without Nest's Reflector, so shared
 * packages don't depend on @nestjs/core; only the app host does. SetMetadata stores plain
 * reflect-metadata entries, so this is equivalent to Reflector.getAllAndOverride.
 */
export function routeMetadata<T>(key: string, ctx: ExecutionContext): T | undefined {
  for (const target of [ctx.getHandler(), ctx.getClass()]) {
    const v = Reflect.getMetadata(key, target) as T | undefined;
    if (v !== undefined) return v;
  }
  return undefined;
}

export const isPublicRoute = (ctx: ExecutionContext): boolean => routeMetadata<boolean>(PUBLIC_KEY, ctx) === true;

/**
 * Runs after the authentication guard. Deny-by-default: a route must declare
 * @RequirePermission, @Authenticated or @Public, otherwise it is refused.
 */
@Injectable()
export class PermissionGuard implements CanActivate {
  constructor(@Inject(ABILITY_RESOLVER) private readonly resolver: AbilityResolver) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (isPublicRoute(context)) return true;
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    if (!req.auth) throw new UnauthorizedException();

    const required = routeMetadata<string | string[]>(PERMISSION_KEY, context);
    if (!required) throw new ForbiddenException('Route has no permission declared');

    req.ability = await this.resolver.resolve(req.auth);
    if (required === '__authenticated__') return true;
    const keys = Array.isArray(required) ? required : [required];
    if (!keys.some((k) => canUse(req.ability!, k))) throw new ForbiddenException(`Missing permission ${keys.join(' or ')}`);
    return true;
  }
}

export const Auth = createParamDecorator((_: unknown, ctx: ExecutionContext): RequestContext => {
  const req = ctx.switchToHttp().getRequest<AuthedRequest>();
  if (!req.auth) throw new UnauthorizedException();
  return req.auth;
});

export const CurrentAbility = createParamDecorator((_: unknown, ctx: ExecutionContext): AppAbility => {
  const req = ctx.switchToHttp().getRequest<AuthedRequest>();
  if (!req.ability) throw new UnauthorizedException();
  return req.ability;
});
