import { BookOpen, Compass, Languages, LogOut, Moon, Search, Sun } from 'lucide-react';
import { useAuth } from '@/auth/AuthProvider';
import { useSession } from '@/auth/session';
import { useWelcomeTour } from '@/components/tour';
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import { useTheme } from '@/lib/theme';
import { Breadcrumbs } from './Breadcrumbs';

export function TopBar({ onOpenCommand }: { onOpenCommand: () => void }) {
  const { me } = useSession();
  const { signOut } = useAuth();
  const { theme, toggle } = useTheme();
  const { locale, setLocale, t } = useI18n();
  const tour = useWelcomeTour({ auto: false });
  const initials = me.user.displayName.split(/\s+/).map((p) => p[0]).join('').slice(0, 2).toUpperCase();

  return (
    <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b bg-background/90 px-3 backdrop-blur sm:px-5">
      <img src="/icon.svg" alt="" className="size-7 md:hidden" />
      <div className="min-w-0 flex-1"><Breadcrumbs /></div>
      <button
        data-tour="search"
        onClick={onOpenCommand}
        className="hidden h-9 items-center gap-2 rounded-md border bg-card px-3 text-sm text-muted-foreground hover:bg-muted sm:flex"
      >
        <Search className="size-4" /> <span className="hidden lg:inline">{t('common.search')}…</span>
        <kbd className="rounded border px-1 text-[10px]">⌘K</kbd>
      </button>
      <Button data-tour="search" variant="ghost" size="icon" className="sm:hidden" onClick={onOpenCommand} aria-label={t('common.search')}><Search /></Button>
      <Button data-tour="theme" variant="ghost" size="icon" onClick={toggle} aria-label={t('common.theme')}>{theme === 'dark' ? <Sun /> : <Moon />}</Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button data-tour="account" className="flex size-9 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground" aria-label="Account menu">
            {initials}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuLabel>
            <div className="font-medium text-foreground">{me.user.displayName}</div>
            <div>{me.user.email}</div>
            <div className="mt-1 font-mono text-[10px]">Org {me.tenantId.slice(0, 8)}…</div>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => setLocale(locale === 'en' ? 'bn' : 'en')}>
            <Languages /> {t('common.language')}: {locale === 'en' ? 'English → বাংলা' : 'বাংলা → English'}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={tour.start}><Compass /> Take the tour</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => window.open('/user-guide/', '_blank', 'noopener')}><BookOpen /> User guide</DropdownMenuItem>
          <DropdownMenuItem onSelect={signOut}><LogOut /> {t('common.signOut')}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
}
