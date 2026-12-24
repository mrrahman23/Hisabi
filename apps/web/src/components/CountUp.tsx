import { useLayoutEffect, useRef } from 'react';
import { countTo } from '@/lib/motion';
import { cn } from '@/lib/utils';

/**
 * A formatted number that counts up when it first appears and glides when it changes. An invisible copy of the final
 * text holds the width from the first frame, so nothing next to it (a change badge, a wrapping line) moves while the
 * digits run.
 */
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
  return (
    <span className={cn('inline-grid', className)}>
      <span aria-hidden className="invisible [grid-area:1/1]">{text}</span>
      <span ref={ref} className="[grid-area:1/1]">{text}</span>
    </span>
  );
}
