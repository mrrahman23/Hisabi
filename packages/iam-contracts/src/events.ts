/** Topics IAM publishes. Versioned: never change a payload shape, add a new version. */
export const IamTopics = {
  RoleChanged: 'iam.role.changed.v1',
  AssignmentChanged: 'iam.assignment.changed.v1',
  PolicyChanged: 'iam.policy.changed.v1',
  UserChanged: 'iam.user.changed.v1',
  ApprovalRequested: 'iam.approval.requested.v1',
  ApprovalDecided: 'iam.approval.decided.v1',
} as const;

export interface RoleChangedV1 { roleId: string; change: 'created' | 'updated' | 'deleted' }
export interface AssignmentChangedV1 { userId: string; assignmentId: string; change: 'created' | 'deleted' }
export interface PolicyChangedV1 { policyId: string; subjectType: 'user' | 'role'; subjectId: string; change: 'created' | 'deleted' }
export interface UserChangedV1 { userId: string; change: 'created' | 'updated' }

export interface ApprovalRequestedV1 {
  requestId: string;
  documentType: string;
  documentId: string;
  requestedBy: string;
  currentStep: number;
}

/** The owning module listens for this and posts/rejects its document. */
export interface ApprovalDecidedV1 {
  requestId: string;
  documentType: string;
  documentId: string;
  outcome: 'approved' | 'rejected';
  decidedBy: string;
}
