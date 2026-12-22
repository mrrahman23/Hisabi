import { Keyboard, PanelRightClose } from 'lucide-react';
import { createContext, type ReactNode, useContext, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Sheet, type ShortcutGroup } from '@/components/ui';

/** Wide enough for sidebar + tray + a full-width form; below this the tray becomes a sheet. */
export const TRAY_QUERY = '(min-width: 1360px)';

interface TrayState { el: HTMLElement | null; open: boolean; setOpen: (open: boolean) => void }
export const TrayContext = createContext<TrayState | null>(null);

/** AppShell's state for the right tray: the element pages portal into, and whether it is expanded (remembered). */
export function useTrayState(): [TrayState, (el: HTMLElement | null) => void] {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [open, setOpenState] = useState(() => localStorage.getItem('erp.tray') !== 'closed');
  const setOpen = (o: boolean) => { localStorage.setItem('erp.tray', o ? 'open' : 'closed'); setOpenState(o); };
  return [{ el, open, setOpen }, setEl];
}

/** Shortcuts that work on every page; append to a page's own list. */
export const GLOBAL_SHORTCUTS: ShortcutGroup = { title: 'Anywhere', items: [
  { label: 'Search & commands', keys: [['Mod', 'K']] },
  { label: 'Show / hide this tray', keys: [['?']] },
] };

const typing = (t: EventTarget | null) =>
  t instanceof HTMLElement && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName));

/**
 * Page help on the right: keyboard shortcuts, tips. On wide screens it sits beside the page and can be
 * folded to a rail; on narrower ones a floating button opens it as a sheet. `?` toggles it either way.
 */
export function RightTray({ title, children, footer }: { title: string; children: ReactNode; footer?: ReactNode }) {
  const ctx = useContext(TrayContext);
  const [sheet, setSheet] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '?' || e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
      e.preventDefault();
      if (window.matchMedia(TRAY_QUERY).matches) ctx?.setOpen(!ctx.open);
      else setSheet((s) => !s);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ctx]);

  if (!ctx) return null;
  return (
    <>
      {ctx.el && createPortal(
        ctx.open ? (
          <div data-tour="tray" className="flex h-full w-64 flex-col overflow-hidden rounded-[22px] border bg-card shadow-card">
            <div className="flex h-14 items-center justify-between border-b px-5">
              <h2 className="flex items-center gap-2 text-sm font-semibold"><Keyboard className="size-4 text-muted-foreground" /> {title}</h2>
              <button onClick={() => ctx.setOpen(false)} className="rounded-md p-1 text-muted-foreground hover:bg-muted" aria-label={`Hide ${title.toLowerCase()}`} title="Hide (?)">
                <PanelRightClose className="size-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-4">{children}</div>
            {footer && <div className="border-t p-3">{footer}</div>}
          </div>
        ) : (
          <div data-tour="tray" className="flex w-12 flex-col items-center rounded-full border bg-card p-1 shadow-card">
            <button onClick={() => ctx.setOpen(true)} className="rounded-full p-2.5 text-muted-foreground hover:bg-muted" aria-label={`Show ${title.toLowerCase()}`} title={`${title} (?)`}>
              <Keyboard className="size-4" />
            </button>
          </div>
        ),
        ctx.el,
      )}
      {/* narrower desktops/tablets: a floating button instead; phones rarely have keyboards */}
      <button
        data-tour="tray"
        onClick={() => setSheet(true)}
        className="fixed bottom-6 right-6 z-20 hidden size-10 items-center justify-center rounded-full border bg-card text-muted-foreground shadow-md hover:text-foreground min-[768px]:flex min-[1360px]:hidden print:hidden"
        aria-label={`Show ${title.toLowerCase()}`}
        title={`${title} (?)`}
      >
        <Keyboard className="size-4" />
      </button>
      <Sheet open={sheet} onOpenChange={setSheet} title={title} side="right">
        <div className="p-4">{children}</div>
        {footer && <div className="border-t p-3">{footer}</div>}
      </Sheet>
    </>
  );
}
