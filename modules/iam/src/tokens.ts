import type { PermissionManifest } from '@erp/authz';

export interface IamOptions {
  /** Every module's permission manifest (IAM adds its own). */
  manifests: PermissionManifest[];
  /** Relay outbox events to the event bus from this process. Default true. */
  runOutboxRelay?: boolean;
  /** Cache a user's computed ability for this long. Default 30s. */
  abilityTtlMs?: number;
}
export const IAM_OPTIONS = Symbol('IAM_OPTIONS');
