import { LayoutDashboard } from 'lucide-react';
import type { AppModule } from '@/app/types';
import { DashboardPage } from './DashboardPage';

export const dashboardModule: AppModule = {
  id: 'dashboard',
  nav: [{ id: 'home', label: 'nav.home', items: [{ to: '/', label: 'nav.dashboard', icon: LayoutDashboard, mobile: true }] }],
  routes: [{ index: true, element: <DashboardPage /> }],
};
