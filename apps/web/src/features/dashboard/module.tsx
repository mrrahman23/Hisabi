import { BellRing, LayoutDashboard } from 'lucide-react';
import type { AppModule } from '@/app/types';
import { AlertsPage } from './AlertsPage';
import { DashboardPage } from './DashboardPage';

export const dashboardModule: AppModule = {
  id: 'dashboard',
  nav: [{ id: 'home', label: 'nav.home', items: [{ to: '/', label: 'nav.dashboard', icon: LayoutDashboard, mobile: true }, { to: '/alerts', label: 'Alerts', icon: BellRing }] }],
  routes: [{ index: true, element: <DashboardPage /> }, { path: 'alerts', handle: { crumb: 'Alerts' }, element: <AlertsPage /> }],
};
