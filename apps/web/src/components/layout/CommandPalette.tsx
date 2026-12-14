import { Command } from 'cmdk';
import { LogOut, Moon, Search, Sun } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { useLabel } from '@/app/label';
import { useAuth } from '@/auth/AuthProvider';
import { useI18n } from '@/lib/i18n';
import { useTheme } from '@/lib/theme';
import { useNav } from './use-nav';

/** Ctrl/Cmd+K: jump to any page or action the user is allowed to use. */
export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const navigate = useNavigate();
  const { sections, commands } = useNav();
  const { signOut } = useAuth();
  const { theme, toggle } = useTheme();
  const { t } = useI18n();
  const label = useLabel();
  const [query, setQuery] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        onOpenChange(!open);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onOpenChange]);

  const run = (fn: () => void) => {
    onOpenChange(false);
    setQuery('');
    fn();
  };
  const groups = new Map<string, typeof commands>();
  for (const c of commands) groups.set(c.group, [...(groups.get(c.group) ?? []), c]);

  return (
    <Command.Dialog
      open={open}
      onOpenChange={onOpenChange}
      label="Command palette"
      overlayClassName="fixed inset-0 z-50 bg-black/40"
      contentClassName="fixed left-1/2 top-[10vh] z-50 w-[calc(100vw-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-xl border bg-card shadow-2xl"
    >
      <div className="flex items-center gap-2 border-b px-3">
        <Search className="size-4 text-muted-foreground" />
        <Command.Input value={query} onValueChange={setQuery} placeholder={t('common.commandHint')} className="h-12 flex-1 bg-transparent text-sm outline-none" />
        <kbd className="hidden rounded border px-1.5 text-[10px] text-muted-foreground sm:block">ESC</kbd>
      </div>
      <Command.List className="max-h-[60vh] overflow-y-auto p-2 [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1.5 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:text-muted-foreground">
        <Command.Empty className="p-6 text-center text-sm text-muted-foreground">No results</Command.Empty>
        {sections.map((s) => (
          <Command.Group key={s.id} heading={label(s.label)}>
            {s.items.map((i) => (
              <Item key={i.to} value={`${label(s.label)} ${label(i.label)} ${i.to}`} onSelect={() => run(() => navigate(i.to))}>
                <i.icon /> {label(i.label)}
              </Item>
            ))}
          </Command.Group>
        ))}
        {[...groups].map(([group, list]) => (
          <Command.Group key={group} heading={group}>
            {list.map((c) => (
              <Item key={c.id} value={`${c.label} ${(c.keywords ?? []).join(' ')}`} onSelect={() => run(() => navigate(c.to))}>
                {c.label}
              </Item>
            ))}
          </Command.Group>
        ))}
        <Command.Group heading="Preferences">
          <Item value="toggle theme dark light" onSelect={() => run(toggle)}>
            {theme === 'dark' ? <Sun /> : <Moon />} {theme === 'dark' ? t('common.light') : t('common.dark')}
          </Item>
          <Item value="sign out logout" onSelect={() => run(signOut)}><LogOut /> {t('common.signOut')}</Item>
        </Command.Group>
      </Command.List>
    </Command.Dialog>
  );
}

function Item({ children, value, onSelect }: { children: React.ReactNode; value: string; onSelect: () => void }) {
  return (
    <Command.Item value={value} onSelect={onSelect} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2.5 text-sm data-[selected=true]:bg-muted [&_svg]:size-4 [&_svg]:text-muted-foreground">
      {children}
    </Command.Item>
  );
}
