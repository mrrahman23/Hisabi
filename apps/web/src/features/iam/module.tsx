import { CheckSquare, GitBranch, KeyRound, ScrollText, ShieldCheck, Users } from 'lucide-react';
import { Guard, lazyPage } from '@/app/guard';
import type { AppModule } from '@/app/types';

const ApprovalDetailPage = lazyPage(() => import('./approvals/ApprovalDetailPage'), 'ApprovalDetailPage');
const ApprovalsPage = lazyPage(() => import('./approvals/ApprovalsPage'), 'ApprovalsPage');
const AuditPage = lazyPage(() => import('./audit/AuditPage'), 'AuditPage');
const PoliciesPage = lazyPage(() => import('./policies/PoliciesPage'), 'PoliciesPage');
const RoleEditorPage = lazyPage(() => import('./roles/RoleEditorPage'), 'RoleEditorPage');
const RolesPage = lazyPage(() => import('./roles/RolesPage'), 'RolesPage');
const UserDetailPage = lazyPage(() => import('./users/UserDetailPage'), 'UserDetailPage');
const UsersPage = lazyPage(() => import('./users/UsersPage'), 'UsersPage');
const WorkflowBuilderPage = lazyPage(() => import('./workflows/WorkflowBuilderPage'), 'WorkflowBuilderPage');
const WorkflowsPage = lazyPage(() => import('./workflows/WorkflowsPage'), 'WorkflowsPage');

export const iamModule: AppModule = {
  id: 'iam',
  nav: [
    {
      id: 'work',
      label: 'nav.approvals',
      items: [{ to: '/approvals', label: 'nav.approvals', icon: CheckSquare, permission: 'iam.approval:read', mobile: true }],
    },
    {
      id: 'admin',
      label: 'nav.administration',
      items: [
        { to: '/admin/users', label: 'nav.users', icon: Users, permission: 'iam.user:read', mobile: true },
        { to: '/admin/roles', label: 'nav.roles', icon: ShieldCheck, permission: 'iam.role:read' },
        { to: '/admin/policies', label: 'nav.policies', icon: KeyRound, permission: 'iam.policy:read' },
        { to: '/admin/workflows', label: 'nav.workflows', icon: GitBranch, permission: 'iam.workflow:read' },
        { to: '/admin/audit', label: 'nav.audit', icon: ScrollText, permission: 'iam.audit:read' },
      ],
    },
  ],
  commands: [
    { id: 'iam.new-role', group: 'Actions', label: 'Create role', to: '/admin/roles/new', permission: 'iam.role:create', keywords: ['permission', 'access'] },
    { id: 'iam.new-workflow', group: 'Actions', label: 'Create approval workflow', to: '/admin/workflows/new', permission: 'iam.workflow:manage' },
    { id: 'iam.my-approvals', group: 'Actions', label: 'Approvals waiting for me', to: '/approvals', permission: 'iam.approval:read', keywords: ['inbox', 'pending'] },
  ],
  routes: [
    {
      path: 'approvals',
      handle: { crumb: 'Approvals' },
      children: [
        { index: true, element: <Guard permission="iam.approval:read"><ApprovalsPage /></Guard> },
        { path: ':id', handle: { crumb: 'Request' }, element: <Guard permission="iam.approval:read"><ApprovalDetailPage /></Guard> },
      ],
    },
    {
      path: 'admin',
      handle: { crumb: 'Administration' },
      children: [
        {
          path: 'users',
          handle: { crumb: 'Users' },
          children: [
            { index: true, element: <Guard permission="iam.user:read"><UsersPage /></Guard> },
            { path: ':id', handle: { crumb: 'User' }, element: <Guard permission="iam.user:read"><UserDetailPage /></Guard> },
          ],
        },
        {
          path: 'roles',
          handle: { crumb: 'Roles' },
          children: [
            { index: true, element: <Guard permission="iam.role:read"><RolesPage /></Guard> },
            { path: 'new', handle: { crumb: 'New role' }, element: <Guard permission="iam.role:create"><RoleEditorPage /></Guard> },
            { path: ':id', handle: { crumb: 'Role' }, element: <Guard permission="iam.role:read"><RoleEditorPage /></Guard> },
          ],
        },
        { path: 'policies', handle: { crumb: 'Access policies' }, element: <Guard permission="iam.policy:read"><PoliciesPage /></Guard> },
        {
          path: 'workflows',
          handle: { crumb: 'Approval workflows' },
          children: [
            { index: true, element: <Guard permission="iam.workflow:read"><WorkflowsPage /></Guard> },
            { path: 'new', handle: { crumb: 'New' }, element: <Guard permission="iam.workflow:manage"><WorkflowBuilderPage /></Guard> },
          ],
        },
        { path: 'audit', handle: { crumb: 'Audit log' }, element: <Guard permission="iam.audit:read"><AuditPage /></Guard> },
      ],
    },
  ],
};
