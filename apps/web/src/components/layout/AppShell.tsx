import { useState } from 'react';
import { Outlet } from 'react-router';
import { TourProvider, useWelcomeTour } from '@/components/tour';
import { BottomNav } from './BottomNav';
import { CommandPalette } from './CommandPalette';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { TrayContext, useTrayState } from './tray';
import { useNav } from './use-nav';

export function AppShell() {
  const { sections, items } = useNav();
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('erp.sidebar') === 'collapsed');
  const [cmdOpen, setCmdOpen] = useState(false);
  const [tray, setTrayEl] = useTrayState();
  const toggle = () => {
    localStorage.setItem('erp.sidebar', collapsed ? 'open' : 'collapsed');
    setCollapsed(!collapsed);
  };
  return (
    <TrayContext.Provider value={tray}>
    <TourProvider>
    <WelcomeTour />
    <div className="flex min-h-dvh">
      {/* menus are hidden when printing (vouchers, reports) */}
      <div className="contents print:hidden"><Sidebar sections={sections} collapsed={collapsed} onToggle={toggle} /></div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="contents print:hidden"><TopBar onOpenCommand={() => setCmdOpen(true)} /></div>
        <main className="mx-auto w-full min-w-0 max-w-6xl flex-1 px-3 pb-24 pt-4 sm:px-6 sm:pt-6 md:pb-10 print:max-w-none print:p-0">
          <Outlet />
        </main>
      </div>
      {/* right tray: pages portal shortcuts/help here with <RightTray>; empty (zero width) otherwise */}
      <aside ref={setTrayEl} className="sticky top-0 hidden h-dvh shrink-0 min-[1360px]:block print:hidden" />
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
