import type * as React from 'react';
import { cn } from '@/lib/utils';

export interface SeparatorProps extends React.ComponentProps<'hr'> {
  orientation?: 'horizontal' | 'vertical';
  /** A purely visual rule (the default) is hidden from assistive technology. */
  decorative?: boolean;
}

/**
 * An `<hr>`: a separator to assistive technology, or `role="none"` when
 * decorative. Drawn as a 1px `bg-border` line rather than the hr's border.
 */
function Separator({
  className,
  orientation = 'horizontal',
  decorative = true,
  ...props
}: SeparatorProps) {
  return (
    <hr
      data-slot="separator"
      data-orientation={orientation}
      role={decorative ? 'none' : undefined}
      // A separator is horizontal unless it says otherwise.
      aria-orientation={!decorative && orientation === 'vertical' ? 'vertical' : undefined}
      className={cn(
        'shrink-0 border-0 bg-border',
        orientation === 'horizontal' ? 'h-px w-full' : 'h-full w-px',
        className
      )}
      {...props}
    />
  );
}

export { Separator };
