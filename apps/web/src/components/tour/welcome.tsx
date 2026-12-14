import { Kbd } from '@/components/ui';
import { WELCOME_TOUR } from './logic';
import { type TourStep, useTour } from './TourProvider';

/** The first-visit tour of the app itself. Steps for parts not on screen (sidebar on phones…) are skipped. */
export const WELCOME_STEPS: TourStep[] = [
  {
    title: 'Welcome to your ERP',
    body: 'A 30-second look around before you start. Skip it now if you like; you can replay it from your account menu.',
  },
  {
    target: 'nav',
    placement: 'right',
    title: 'Everything lives here',
    body: 'Each module and its screens. Use the arrows at the bottom to fold the bar when you need more room.',
  },
  {
    target: 'bottom-nav',
    placement: 'top',
    title: 'Your main screens',
    body: 'The screens you use most. Tap More for everything else.',
  },
  {
    target: 'search',
    placement: 'bottom',
    title: 'Jump anywhere',
    body: <>Search for any screen or action, e.g. “payment voucher”. Shortcut: <Kbd keys={['Mod', 'K']} />.</>,
  },
  {
    target: 'theme',
    placement: 'bottom',
    title: 'Light or dark',
    body: 'Switch between light and dark mode.',
  },
  {
    target: 'account',
    placement: 'bottom',
    title: 'Your account',
    body: 'Change the language (English / বাংলা), sign out, or replay this tour.',
  },
  {
    title: 'You’re all set',
    body: <>Each screen shows a short guide the first time you open it. Keyboard shortcuts are in the tray on the right; press <Kbd keys={['?']} /> to show or hide it.</>,
  },
];

/** Starts automatically for new users (call once, in AppShell); `start()` replays it. */
export const useWelcomeTour = (opts?: { auto?: boolean }) => useTour(WELCOME_TOUR, WELCOME_STEPS, opts);
