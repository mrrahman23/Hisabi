import { Building2 } from 'lucide-react';
import { Guard, lazyPage } from '@/app/guard';
import type { AppModule } from '@/app/types';

const OrganizationPage = lazyPage(() => import('./OrganizationPage'), 'OrganizationPage');

export const orgModule: AppModule = {
  id: 'org',
  nav: [
    {
      id: 'admin',
      label: 'nav.administration',
      items: [{ to: '/admin/organization', label: 'nav.organization', icon: Building2, permission: 'org.structure:read' }],
    },
  ],
  commands: [
    { id: 'org.open', group: 'Go to', label: 'Organization: companies, branches, showrooms, warehouses', to: '/admin/organization', permission: 'org.structure:read', keywords: ['branch', 'company', 'showroom', 'warehouse', 'location', 'store'] },
  ],
  routes: [
    { path: 'admin/organization', handle: { crumb: 'Organization' }, element: <Guard permission="org.structure:read"><OrganizationPage /></Guard> },
  ],
};
