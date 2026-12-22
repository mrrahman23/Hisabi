import { createContext, type ReactNode, useContext, useState } from 'react';
import { circularReveal } from './motion';

type Theme = 'light' | 'dark';

/** Accent presets; the colours live in index.css under [data-accent]. Sienna is the default (no attribute). */
export const ACCENTS = [
  { id: 'sienna', label: 'Sienna', light: '#a8481c', dark: '#ffa77a' },
  { id: 'pine', label: 'Pine', light: '#1d6b4a', dark: '#74d3a2' },
  { id: 'cobalt', label: 'Cobalt', light: '#2f4fc0', dark: '#a2b5ff' },
  { id: 'ocean', label: 'Ocean', light: '#17657d', dark: '#86cfe3' },
  { id: 'plum', label: 'Plum', light: '#7b2d6b', dark: '#eaa6da' },
  { id: 'graphite', label: 'Graphite', light: '#30323a', dark: '#e2e3e8' },
] as const;
export type Accent = (typeof ACCENTS)[number]['id'];

const Ctx = createContext<{ theme: Theme; toggle: (from?: Element | null) => void; accent: Accent; setAccent: (a: Accent) => void } | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<Theme>(() => (document.documentElement.classList.contains('dark') ? 'dark' : 'light'));
  // index.html sets data-accent before first paint; read it back rather than localStorage so both always agree
  const [accent, setAccentState] = useState<Accent>(() => (document.documentElement.dataset.accent as Accent | undefined) ?? 'sienna');
  /** `from`: the control that was pressed; the new theme grows out of it as a circle. */
  const toggle = (from?: Element | null) => {
    const next = theme === 'dark' ? 'light' : 'dark';
    circularReveal(() => {
      document.documentElement.classList.toggle('dark', next === 'dark');
      localStorage.setItem('erp.theme', next);
      setTheme(next);
    }, from);
  };
  const setAccent = (a: Accent) => {
    if (a === 'sienna') {
      delete document.documentElement.dataset.accent;
      localStorage.removeItem('erp.accent');
    } else {
      document.documentElement.dataset.accent = a;
      localStorage.setItem('erp.accent', a);
    }
    setAccentState(a);
  };
  return <Ctx.Provider value={{ theme, toggle, accent, setAccent }}>{children}</Ctx.Provider>;
}

export function useTheme() {
  const v = useContext(Ctx);
  if (!v) throw new Error('useTheme outside ThemeProvider');
  return v;
}
