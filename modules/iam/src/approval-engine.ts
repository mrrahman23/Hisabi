/**
 * Pure approval rules, separate from the database so they are easy to test.
 */
export interface StepState {
  seq: number;
  requiredApprovals: number;
}

export type StepOutcome =
  | { kind: 'rejected' }
  | { kind: 'approved' }               // last step satisfied: request approved
  | { kind: 'advance'; nextSeq: number }
  | { kind: 'waiting'; remaining: number };

/**
 * @param steps all steps of the definition, any order
 * @param currentSeq the step being decided
 * @param approvalsInStep distinct approvals in this step INCLUDING the one being recorded
 */
export function evaluateStep(
  steps: StepState[],
  currentSeq: number,
  decision: 'approve' | 'reject',
  approvalsInStep: number,
): StepOutcome {
  if (decision === 'reject') return { kind: 'rejected' };
  const ordered = [...steps].sort((a, b) => a.seq - b.seq);
  const idx = ordered.findIndex((s) => s.seq === currentSeq);
  const step = ordered[idx];
  if (!step) throw new Error(`Unknown step ${currentSeq}`);
  if (approvalsInStep < step.requiredApprovals) {
    return { kind: 'waiting', remaining: step.requiredApprovals - approvalsInStep };
  }
  const next = ordered[idx + 1];
  return next ? { kind: 'advance', nextSeq: next.seq } : { kind: 'approved' };
}

export interface ApproverCheck {
  actorId: string;
  requestedBy: string;
  allowSelfApproval: boolean;
  alreadyActedInStep: boolean;
  approverType: 'role' | 'user';
  approverRef: string;
  /** Roles the actor holds that apply to this document (tenant-wide or matching its scope). */
  actorRoleIds: string[];
}

/** Returns a reason string if the actor may NOT decide this step, else null. */
export function approverRejection(c: ApproverCheck): string | null {
  if (!c.allowSelfApproval && c.actorId === c.requestedBy) return 'You cannot approve your own request';
  if (c.alreadyActedInStep) return 'You have already acted on this step';
  if (c.approverType === 'user' && c.approverRef !== c.actorId) return 'You are not the approver for this step';
  if (c.approverType === 'role' && !c.actorRoleIds.includes(c.approverRef)) return 'You do not hold the approver role for this step';
  return null;
}
