import { cva, type VariantProps } from 'class-variance-authority';
import * as React from 'react';
import { cn } from '@/lib/utils';

const toggleVariants = cva(
  "inline-flex items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap transition-[color,box-shadow] hover:bg-muted hover:text-muted-foreground focus-ring disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive data-[state=on]:bg-accent data-[state=on]:text-accent-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: 'bg-transparent',
        outline:
          'border border-input bg-transparent shadow-xs hover:bg-accent hover:text-accent-foreground',
      },
      size: {
        default: 'h-9 min-w-9 px-2',
        sm: 'h-8 min-w-8 px-1.5',
        lg: 'h-10 min-w-10 px-2.5',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  }
);

interface ToggleProps
  extends Omit<React.ComponentProps<'button'>, 'type'>, VariantProps<typeof toggleVariants> {
  /** Controlled state; leave unset to let the toggle keep its own. */
  pressed?: boolean;
  defaultPressed?: boolean;
  onPressedChange?: (pressed: boolean) => void;
}

/** A two-state button: `aria-pressed`, with `data-state="on"` or `"off"` for styling. */
function Toggle({
  className,
  variant,
  size,
  pressed,
  defaultPressed = false,
  onPressedChange,
  onClick,
  ...props
}: ToggleProps) {
  const [ownPressed, setOwnPressed] = React.useState(defaultPressed);
  const isPressed = pressed ?? ownPressed;
  return (
    <button
      type="button"
      aria-pressed={isPressed}
      data-state={isPressed ? 'on' : 'off'}
      data-disabled={props.disabled ? '' : undefined}
      data-slot="toggle"
      className={cn(toggleVariants({ variant, size, className }))}
      // A wrapping trigger (`TooltipTrigger asChild`) may set its own
      // `data-state` here, as it did over the Radix toggle.
      {...props}
      onClick={(event) => {
        onClick?.(event);
        if (event.defaultPrevented || props.disabled) {
          return;
        }
        if (pressed === undefined) {
          setOwnPressed(!isPressed);
        }
        onPressedChange?.(!isPressed);
      }}
    />
  );
}

export { Toggle, toggleVariants };
