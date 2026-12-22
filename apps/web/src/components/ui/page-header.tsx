import type { ReactNode } from 'react';

/** A plain-text title rises in word by word from behind a mask (whole words, so Bangla conjuncts never split). */
export function TitleWords({ text }: { text: string }) {
  const words = text.split(/(\s+)/);
  let i = 0;
  return (
    <span>
      <span className="sr-only">{text}</span>
      {words.map((w, k) => (/^\s+$/.test(w) ? w : (
        <span key={k} aria-hidden className="word-mask"><span className="word-in" style={{ ['--i' as string]: i++ }}>{w}</span></span>
      )))}
    </span>
  );
}

export function PageHeader({ title, description, actions }: { title: ReactNode; description?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-4 flex flex-wrap items-end justify-between gap-x-6 gap-y-3 sm:mb-6">
      <div className="min-w-0">
        <h1 className="truncate text-[26px] font-semibold leading-[1.1] tracking-[-0.025em] sm:text-[34px]">{typeof title === 'string' ? <TitleWords text={title} /> : title}</h1>
        {description && <p data-enter="item" className="mt-1.5 text-sm font-medium text-muted-foreground">{description}</p>}
      </div>
      {actions && <div data-enter="item" className="flex flex-wrap items-center gap-2 sm:min-h-10">{actions}</div>}
    </div>
  );
}
