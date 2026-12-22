import { useRef, useState } from 'react';
import { Outlet, useLocation } from 'react-router';
import { useEntrance, viewTransition } from '@/lib/motion';
import { TourProvider, useWelcomeTour } from '@/components/tour';
import { BottomNav } from './BottomNav';
import { CommandPalette } from './CommandPalette';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { TrayContext, useTrayState } from './tray';
import { useNav } from './use-nav';

export function AppShell() {
  const { sections, items } = useNav();
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('erp.sidebar') !== 'open') // icon rail unless the user opened it;
  const [cmdOpen, setCmdOpen] = useState(false);
  const [tray, setTrayEl] = useTrayState();
  const { pathname } = useLocation();
  // each page is choreographed as it opens: cards, header items and rows marked data-enter rise in, staggered
  const page = useRef<HTMLDivElement>(null);
  useEntrance(page, pathname);
  // the rail and the page slide to their new widths as two pieces
  const toggle = () => viewTransition(() => {
    localStorage.setItem('erp.sidebar', collapsed ? 'open' : 'collapsed');
    setCollapsed(!collapsed);
  }, { className: 'vt-side' });
  return (
    <TrayContext.Provider value={tray}>
    <TourProvider>
    <WelcomeTour />
    {/* floating chrome: top bar across, rail at left, optional tray at right */}
    <div className="min-h-dvh px-2 pt-2 sm:px-4 sm:pt-3 md:grid md:grid-cols-[auto_minmax(0,1fr)_auto] md:grid-rows-[auto_1fr] md:gap-x-4 md:gap-y-4 lg:px-6 print:block print:p-0">
      <TopBar className="md:col-span-3" onOpenCommand={() => setCmdOpen(true)} />
      <Sidebar sections={sections} collapsed={collapsed} onToggle={toggle} />
      <main data-vt="main" className="mx-auto w-full min-w-0 max-w-6xl pb-32 pt-4 sm:px-1 md:pb-12 md:pt-2 print:max-w-none print:p-0">
        <div ref={page}><Outlet /></div>
      </main>
      {/* right tray: pages portal shortcuts/help here with <RightTray>; empty (zero width) otherwise */}
      <aside ref={setTrayEl} className="sticky top-[100px] hidden h-[calc(100dvh-112px)] shrink-0 self-start min-[1360px]:block print:hidden" />
      <div className="contents print:hidden"><BottomNav items={items} sections={sections} /></div>
      <CommandPalette open={cmdOpen} onOpenChange={setCmdOpen} />
    </div>
    </TourProvider>
    </TrayContext.Provider>
  );
}

/** First visit: a short tour of the shell. Page tours (useTour) queue behind it. */
function WelcomeTour() {
  useWelcomeTour();
  return null;
}
