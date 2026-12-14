import * as S from '@radix-ui/react-select';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '@/lib/utils';

export interface Option { value: string; label: string; hint?: string }

/** Single-select built on Radix (keyboard + screen-reader friendly). Radix forbids '' as a value. */
export function Select({
  value, onValueChange, options, placeholder = 'Select…', disabled, id, className, 'aria-invalid': invalid,
}: {
  value: string | undefined;
  onValueChange: (v: string) => void;
  options: Option[];
  placeholder?: string;
  disabled?: boolean;
  id?: string;
  className?: string;
  'aria-invalid'?: boolean;
}) {
  return (
    <S.Root value={value || undefined} onValueChange={onValueChange} disabled={disabled}>
      <S.Trigger
        id={id}
        aria-invalid={invalid}
        className={cn(
          'flex h-10 w-full items-center justify-between gap-2 rounded-md border border-input bg-card px-3 text-sm data-[placeholder]:text-muted-foreground disabled:opacity-50 aria-[invalid=true]:border-destructive',
          className,
        )}
      >
        <S.Value placeholder={placeholder} />
        <S.Icon><ChevronDown className="size-4 opacity-60" /></S.Icon>
      </S.Trigger>
      <S.Portal>
        <S.Content position="popper" sideOffset={4} className="z-50 max-h-72 min-w-[var(--radix-select-trigger-width)] overflow-hidden rounded-md border bg-card shadow-lg">
          <S.Viewport className="p-1">
            {options.map((o) => (
              <S.Item
                key={o.value}
                value={o.value}
                className="relative flex cursor-pointer select-none items-center rounded-sm py-2 pl-8 pr-2 text-sm outline-none data-[highlighted]:bg-muted"
              >
                <S.ItemIndicator className="absolute left-2"><Check className="size-4" /></S.ItemIndicator>
                <div>
                  <S.ItemText>{o.label}</S.ItemText>
                  {o.hint && <div className="text-xs text-muted-foreground">{o.hint}</div>}
                </div>
              </S.Item>
            ))}
          </S.Viewport>
        </S.Content>
      </S.Portal>
    </S.Root>
  );
}
