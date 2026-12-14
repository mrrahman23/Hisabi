import type { RequestContext } from '@erp/platform';
import type { SubmitForApprovalInput } from './schemas.js';

export type SubmitResult = { required: false } | { required: true; requestId: string; status: 'pending' };

/**
 * How other modules ask for approval. In-process today; becomes a gRPC/HTTP client
 * when IAM is split out, with no change to callers.
 */
export interface ApprovalsApi {
  submit(ctx: RequestContext, input: SubmitForApprovalInput): Promise<SubmitResult>;
}
export const APPROVALS_API = Symbol('APPROVALS_API');
