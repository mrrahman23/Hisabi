import { describe, expect, it } from 'vitest';
import { approverRejection, evaluateStep } from './approval-engine.js';

const steps = [{ seq: 1, requiredApprovals: 1 }, { seq: 2, requiredApprovals: 2 }];

describe('evaluateStep', () => {
  it('rejects immediately on reject', () => expect(evaluateStep(steps, 1, 'reject', 0)).toEqual({ kind: 'rejected' }));
  it('advances when a step is satisfied', () => expect(evaluateStep(steps, 1, 'approve', 1)).toEqual({ kind: 'advance', nextSeq: 2 }));
  it('waits for the required number of approvals', () => expect(evaluateStep(steps, 2, 'approve', 1)).toEqual({ kind: 'waiting', remaining: 1 }));
  it('approves after the last step', () => expect(evaluateStep(steps, 2, 'approve', 2)).toEqual({ kind: 'approved' }));
  it('throws on an unknown step', () => expect(() => evaluateStep(steps, 9, 'approve', 1)).toThrow());
});

describe('approverRejection', () => {
  const base = {
    actorId: 'a', requestedBy: 'r', allowSelfApproval: false, alreadyActedInStep: false,
    approverType: 'role' as const, approverRef: 'role-mgr', actorRoleIds: ['role-mgr'],
  };
  it('allows an eligible approver', () => expect(approverRejection(base)).toBeNull());
  it('blocks self-approval (segregation of duties)', () => expect(approverRejection({ ...base, actorId: 'r' })).toMatch(/own request/));
  it('allows self-approval only when the workflow permits it', () => expect(approverRejection({ ...base, actorId: 'r', allowSelfApproval: true })).toBeNull());
  it('blocks a second action by the same person', () => expect(approverRejection({ ...base, alreadyActedInStep: true })).toMatch(/already acted/));
  it('requires the role', () => expect(approverRejection({ ...base, actorRoleIds: [] })).toMatch(/approver role/));
  it('requires the named user', () => expect(approverRejection({ ...base, approverType: 'user', approverRef: 'someone' })).toMatch(/not the approver/));
});
