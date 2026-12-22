import { Contact } from 'lucide-react';
import { Guard, lazyPage } from '@/app/guard';
import type { AppModule } from '@/app/types';

const PartiesPage = lazyPage(() => import('./PartiesPage'), 'PartiesPage');
const PartyDetailPage = lazyPage(() => import('./PartyDetailPage'), 'PartyDetailPage');

export const partiesModule: AppModule = {
  id: 'parties',
  nav: [
    {
      id: 'trade',
      label: 'Customers & suppliers',
      items: [{ to: '/parties', label: 'Customers & suppliers', icon: Contact, permission: 'parties.party:read', end: true }],
    },
  ],
  commands: [
    { id: 'pt.list', group: 'Go to', label: 'Customers & suppliers', to: '/parties', permission: 'parties.party:read', keywords: ['customer', 'supplier', 'vendor', 'party', 'debtor', 'creditor', 'client'] },
    { id: 'pt.suppliers', group: 'Go to', label: 'Suppliers', to: '/parties#supplier', permission: 'parties.party:read', keywords: ['vendor', 'creditor'] },
    { id: 'pt.groups', group: 'Pages', label: 'Customer & supplier groups', to: '/parties#groups', permission: 'parties.party:read', keywords: ['control account', 'distributors'] },
  ],
  routes: [
    {
      path: 'parties',
      handle: { crumb: 'Customers & suppliers' },
      children: [
        { index: true, element: <Guard permission="parties.party:read"><PartiesPage /></Guard> },
        { path: ':id', handle: { crumb: 'Party' }, element: <Guard permission="parties.party:read"><PartyDetailPage /></Guard> },
      ],
    },
  ],
};
