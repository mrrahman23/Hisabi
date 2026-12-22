import { useLayoutEffect, useRef } from 'react';
import { countTo } from '@/lib/motion';

/** A formatted number that counts up when it first appears and glides when it changes. */
export function CountUp({ text, className }: { text: string; className?: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const last = useRef<number | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const from = last.current ?? 0;
    const n = Number(text.replace(/,/g, ''));
    last.current = Number.isFinite(n) ? n : null;
    const stop = countTo(el, text, from, last.current === null || from === 0 ? 1100 : 700);
    return stop || undefined;
  }, [text]);
  return <span ref={ref} className={className}>{text}</span>;
}
