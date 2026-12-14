import type { LucideIcon } from 'lucide-react';
import type { RouteObject } from 'react-router';
import type { MessageKey } from '@/lib/i18n';

export interface NavItem {
  to: string;
  /** i18n key or plain text */
  label: MessageKey | (string & {});
  icon: LucideIcon;
  /** Only shown when the user can use this permission. */
  permission?: string;
  /** Active only on this exact path, not its children (for module overview pages). */
  end?: boolean;
  /** Pin to the phone bottom bar (keep to 1–2 per module). */
  mobile?: boolean;
}

export interface NavSection {
  id: string;
  label: MessageKey | (string & {});
  items: NavItem[];
}

export interface CommandItem {
  id: string;
  label: string;
  to: string;
  group: string;
  permission?: string;
  keywords?: string[];
}

/** Route metadata read by breadcrumbs and the permission guard. */
export interface RouteHandle {
  crumb?: string;
  permission?: string;
}

/** What a feature module contributes to the app. Register it in app/modules.ts. */
export interface AppModule {
  id: string;
  nav?: NavSection[];
  routes: RouteObject[];
  commands?: CommandItem[];
}
