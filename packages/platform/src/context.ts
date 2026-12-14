/** Who is acting, for which tenant. Passed explicitly into every service call. */
export interface RequestContext {
  tenantId: string;
  userId: string;
  requestId: string;
  ip?: string | undefined;
}
