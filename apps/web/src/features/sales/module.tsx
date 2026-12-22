import { CalendarClock, ChartColumnBig, MonitorSmartphone, Receipt, Settings2 } from 'lucide-react';
import { Guard, lazyPage } from '@/app/guard';
import type { AppModule } from '@/app/types';

const RegistersPage = lazyPage(() => import('./RegistersPage'), 'RegistersPage');
const SalesListPage = lazyPage(() => import('./SalesPages'), 'SalesListPage');
const ShiftsPage = lazyPage(() => import('./SalesPages'), 'ShiftsPage');
const SalesAnalyticsPage = lazyPage(() => import('./AnalyticsPage'), 'SalesAnalyticsPage');
const ShiftDetailPage = lazyPage(() => import('./SalesPages'), 'ShiftDetailPage');

/** Back office for the tills. The till itself is /pos, full screen (see app/router.tsx). */
export const salesModule: AppModule = {
  id: 'sales',
  nav: [
    {
      id: 'sales',
      label: 'Sales',
      items: [
        { to: '/pos', label: 'Point of sale', icon: MonitorSmartphone, permission: 'sales.pos:use', mobile: true },
        { to: '/sales', label: 'Sales & receipts', icon: Receipt, permission: 'sales.sale:read', end: true },
        { to: '/sales/analytics', label: 'Sales analytics', icon: ChartColumnBig, permission: 'sales.sale:read' },
        { to: '/sales/shifts', label: 'Shifts & Z-reports', icon: CalendarClock, permission: 'sales.sale:read' },
        { to: '/sales/registers', label: 'Registers', icon: Settings2, permission: 'sales.register:manage' },
      ],
    },
  ],
  commands: [
    { id: 'pos.open', group: 'Actions', label: 'Open the till (point of sale)', to: '/pos', permission: 'sales.pos:use', keywords: ['pos', 'sell', 'cashier', 'register', 'counter', 'checkout'] },
    { id: 'sales.list', group: 'Pages', label: 'Sales & receipts', to: '/sales', permission: 'sales.sale:read', keywords: ['receipt', 'refund', 'invoice'] },
    { id: 'sales.analytics', group: 'Reports', label: 'Sales analytics', to: '/sales/analytics', permission: 'sales.sale:read', keywords: ['best sellers', 'top customers', 'busiest', 'goal', 'heatmap', 'revenue'] },
    { id: 'sales.shifts', group: 'Reports', label: 'Shifts & Z-reports', to: '/sales/shifts', permission: 'sales.sale:read', keywords: ['z report', 'x report', 'cash count', 'takings', 'end of day'] },
    { id: 'sales.regs', group: 'Pages', label: 'Registers (tills)', to: '/sales/registers', permission: 'sales.register:manage', keywords: ['pos', 'till', 'payment methods', 'receipt'] },
  ],
  routes: [
    {
      path: 'sales',
      handle: { crumb: 'Sales' },
      children: [
        { index: true, element: <Guard permission="sales.sale:read"><SalesListPage /></Guard> },
        { path: 'registers', handle: { crumb: 'Registers' }, element: <Guard permission="sales.register:manage"><RegistersPage /></Guard> },
        { path: 'analytics', handle: { crumb: 'Analytics' }, element: <Guard permission="sales.sale:read"><SalesAnalyticsPage /></Guard> },
        { path: 'shifts', handle: { crumb: 'Shifts' }, element: <Guard permission="sales.sale:read"><ShiftsPage /></Guard> },
        { path: 'shifts/:id', handle: { crumb: 'Shift' }, element: <Guard permission="sales.sale:read"><ShiftDetailPage /></Guard> },
      ],
    },
  ],
};
