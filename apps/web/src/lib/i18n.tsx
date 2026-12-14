import { createContext, type ReactNode, useCallback, useContext, useMemo, useState } from 'react';
import { bn } from './locales/bn';
import { en } from './locales/en';

export type Locale = 'en' | 'bn';
export type MessageKey = keyof typeof en;
const dictionaries: Record<Locale, Partial<Record<MessageKey, string>>> = { en, bn };

interface I18n {
  locale: Locale;
  setLocale: (l: Locale) => void;
  /** Translate; falls back to English, then to the key itself. */
  t: (key: MessageKey, vars?: Record<string, string | number>) => string;
}
const Ctx = createContext<I18n | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() => (localStorage.getItem('erp.locale') as Locale) || 'en');
  const setLocale = useCallback((l: Locale) => {
    localStorage.setItem('erp.locale', l);
    document.documentElement.lang = l;
    setLocaleState(l);
  }, []);
  const t = useCallback(
    (key: MessageKey, vars?: Record<string, string | number>) => {
      let s = dictionaries[locale][key] ?? en[key] ?? key;
      if (vars) for (const [k, v] of Object.entries(vars)) s = s.replaceAll(`{${k}}`, String(v));
      return s;
    },
    [locale],
  );
  const value = useMemo(() => ({ locale, setLocale, t }), [locale, setLocale, t]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useI18n(): I18n {
  const v = useContext(Ctx);
  if (!v) throw new Error('useI18n outside I18nProvider');
  return v;
}
