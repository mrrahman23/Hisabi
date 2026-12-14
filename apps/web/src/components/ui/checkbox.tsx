import * as C from '@radix-ui/react-checkbox';
import * as Sw from '@radix-ui/react-switch';
import { Check, Minus } from 'lucide-react';
import { forwardRef } from 'react';
import { cn } from '@/lib/utils';

export const Checkbox = forwardRef<HTMLButtonElement, C.CheckboxProps>(({ className, ...props }, ref) => (
  <C.Root
    ref={ref}
    className={cn(
      'peer inline-flex size-5 shrink-0 items-center align-middle justify-center rounded border border-muted-foreground/50 bg-card disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground data-[state=indeterminate]:bg-primary/70 data-[state=indeterminate]:text-primary-foreground',
      className,
    )}
    {...props}
  >
    <C.Indicator>{props.checked === 'indeterminate' ? <Minus className="size-3.5" /> : <Check className="size-3.5" />}</C.Indicator>
  </C.Root>
));
Checkbox.displayName = 'Checkbox';

export const Switch = forwardRef<HTMLButtonElement, Sw.SwitchProps>(({ className, ...props }, ref) => (
  <Sw.Root
    ref={ref}
    className={cn(
      'inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent bg-input transition-colors data-[state=checked]:bg-primary disabled:opacity-50',
      className,
    )}
    {...props}
  >
    <Sw.Thumb className="block size-5 rounded-full bg-white shadow transition-transform data-[state=checked]:translate-x-5" />
  </Sw.Root>
));
Switch.displayName = 'Switch';
