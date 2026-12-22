import { zodResolver } from '@hookform/resolvers/zod';
import { cloneElement, isValidElement, type ReactElement, type ReactNode, useId } from 'react';
import { type DefaultValues, type FieldValues, useForm, type UseFormProps } from 'react-hook-form';
import type { z } from 'zod';
import { Label } from './input';

/**
 * react-hook-form wired to a zod schema, usually one from a *-contracts package, so the
 * browser validates exactly like the API.
 */
export function useZodForm<S extends z.ZodType<FieldValues, FieldValues>>(
  schema: S,
  opts: Omit<UseFormProps<z.input<S>, unknown, z.output<S>>, 'resolver'> & { defaultValues?: DefaultValues<z.input<S>> } = {},
) {
  return useForm<z.input<S>, unknown, z.output<S>>({ mode: 'onTouched', ...opts, resolver: zodResolver(schema as never) as never });
}

/** Label + control + hint + error, with ids and aria wired up. */
export function Field({ label, error, hint, children, required }: { label: ReactNode; error?: string; hint?: ReactNode; children: ReactNode; required?: boolean }) {
  const generated = useId();
  // keep an id the control already has (pages focus fields by id for keyboard shortcuts)
  const own = isValidElement(children) ? (children.props as { id?: unknown }).id : undefined;
  const id = typeof own === 'string' && own ? own : generated;
  const desc = error ? <p className="text-xs text-destructive">{error}</p> : hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null;
  const control = isValidElement(children)
    ? cloneElement(children as ReactElement<Record<string, unknown>>, { id, 'aria-invalid': error ? true : undefined, 'aria-describedby': desc ? `${id}-desc` : undefined })
    : children;
  // flex column: the label always sits above the control, even when the control is an
  // inline element with a fixed width (e.g. a date input). The hint/error row is only
  // rendered when it has content, so the control is the field's bottom edge and lines up
  // with plain buttons in a bottom-aligned toolbar.
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={id} className="text-[13px] font-bold text-muted-foreground">{label}{required && <span className="text-destructive"> *</span>}</Label>
      {control}
      {desc && <div id={`${id}-desc`}>{desc}</div>}
    </div>
  );
}
