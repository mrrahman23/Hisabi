import { BookOpen, ChevronDown, Compass, Languages, LogOut, Moon, Search, Sun } from 'lucide-react';
import { Link } from 'react-router';
import { useAuth } from '@/auth/AuthProvider';
import { useSession } from '@/auth/session';
import { useWelcomeTour } from '@/components/tour';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui';
import { useI18n } from '@/lib/i18n';
import { useTheme } from '@/lib/theme';
import { PlaceSwitcher } from '@/features/org/PlaceSwitcher';
import { AccentButton, AccentSwatches } from './AccentPicker';
import { Breadcrumbs } from './Breadcrumbs';

/** Round tool button used in the top bar. */
const tool = 'flex size-10 shrink-0 items-center justify-center rounded-full border bg-muted text-foreground transition-colors hover:border-input sm:size-11';

export function TopBar({ onOpenCommand, className }: { onOpenCommand: () => void; className?: string }) {
  const { me } = useSession();
  const { signOut } = useAuth();
  const { theme, toggle } = useTheme();
  const { locale, setLocale, t } = useI18n();
  const tour = useWelcomeTour({ auto: false });
  const initials = me.user.displayName.split(/\s+/).map((p) => p[0]).join('').slice(0, 2).toUpperCase();

  return (
    <header
      className={
        'sticky top-2 z-30 flex min-h-[60px] items-center gap-2 rounded-[22px] border bg-card/90 p-2 shadow-card backdrop-blur-md sm:top-3 sm:min-h-[68px] sm:gap-3 sm:pl-3 print:hidden ' +
        (className ?? '')
      }
    >
      <Link to="/" className="flex shrink-0 items-center gap-2.5 rounded-full pr-1" aria-label="Hisabi — home">
        <BrandMark />
        <span className="hidden text-[19px] font-bold leading-none tracking-[-0.02em] lg:block">Hisabi</span>
      </Link>
      <span className="hidden h-7 w-px bg-border lg:block" aria-hidden />
      {/* phones: no room for a trail beside the tools, the page title says where you are */}
      <div className="min-w-0 flex-1"><div className="hidden sm:block"><Breadcrumbs /></div></div>

      <PlaceSwitcher />
      <button
        data-tour="search"
        onClick={onOpenCommand}
        aria-label={`${t('common.search')} (⌘K)`}
        className="hidden h-11 items-center gap-2.5 rounded-full border bg-muted pl-4 pr-2 text-sm font-semibold text-muted-foreground transition-colors hover:border-input hover:text-foreground sm:flex"
      >
        <Search className="size-[18px]" />
        <span className="hidden pr-6 lg:inline">{t('common.search')}</span>
        <kbd className="rounded-lg border bg-card px-1.5 py-0.5 font-sans text-[11px] font-bold">⌘K</kbd>
      </button>
      <button data-tour="search" className={tool + ' sm:hidden'} onClick={onOpenCommand} aria-label={t('common.search')}><Search className="size-[18px]" /></button>
      {/* colour on desktop; phones pick it in the account menu, where there is room */}
      <AccentButton className={tool + ' hidden md:flex'} />
      <button data-tour="theme" className={tool} onClick={(e) => toggle(e.currentTarget)} aria-label={theme === 'dark' ? t('common.light') : t('common.dark')} title={theme === 'dark' ? t('common.light') : t('common.dark')}>
        {theme === 'dark' ? <Sun key="sun" className="icon-settle size-[18px]" /> : <Moon key="moon" className="icon-settle size-[18px]" />}
      </button>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            data-tour="account"
            aria-label="Account menu"
            className="flex h-11 shrink-0 items-center gap-2.5 rounded-full border bg-muted p-[3px] text-left transition-colors hover:border-input sm:h-[52px] sm:p-1 xl:pr-3"
          >
            <span className="flex size-[36px] items-center justify-center rounded-full bg-accent text-sm font-bold text-accent-foreground sm:size-[42px]">{initials}</span>
            <span className="hidden min-w-0 xl:block">
              <b className="block max-w-[10rem] truncate text-[13.5px] font-semibold leading-tight">{me.user.displayName}</b>
              <small className="block max-w-[10rem] truncate text-[11px] font-semibold leading-tight text-muted-foreground">{me.user.email}</small>
            </span>
            <ChevronDown className="hidden size-4 text-muted-foreground xl:block" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent className="w-64">
          <DropdownMenuLabel>
            <div className="font-semibold text-foreground">{me.user.displayName}</div>
            <div>{me.user.email}</div>
            <div className="mt-1 font-mono text-[10px]">Org {me.tenantId.slice(0, 8)}…</div>
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          {/* phones have no rail, so the accent lives here too */}
          <div className="px-3 pb-2 pt-1 md:hidden">
            <div className="mb-2 text-xs font-semibold text-muted-foreground">Accent colour</div>
            <AccentSwatches className="gap-1.5" />
          </div>
          <DropdownMenuSeparator className="md:hidden" />
          <DropdownMenuItem onSelect={() => setLocale(locale === 'en' ? 'bn' : 'en')}>
            <Languages /> {t('common.language')}: {locale === 'en' ? 'English → বাংলা' : 'বাংলা → English'}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={tour.start}><Compass /> Take the tour</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => window.open('/user-guide/', '_blank', 'noopener')}><BookOpen /> User guide</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem destructive onSelect={signOut}><LogOut /> {t('common.signOut')}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </header>
  );
}

/** The ledger-lines mark on a round accent badge. */
export function BrandMark({ className = 'size-10 sm:size-11' }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={'grid shrink-0 place-items-center rounded-full text-primary-foreground shadow-[0_8px_18px_-10px_var(--color-primary)] ' + className}
      style={{ background: 'radial-gradient(circle at 30% 25%, color-mix(in srgb, var(--color-primary) 62%, #fff), var(--color-primary) 70%)' }}
    >
      <svg viewBox="0 0 24 24" className="size-[52%]" fill="none" stroke="currentColor" strokeWidth={2.4} strokeLinecap="round">
        <path d="M6 7h12M6 12h8M6 17h12" />
      </svg>
    </span>
  );
}
