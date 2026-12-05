import type * as React from 'react';
import { cn } from '@/lib/utils';

/**
 * A native `<label>`. `select-none` keeps a click or double-click on it from
 * selecting its text; Radix's extra `mousedown` guard against selecting the
 * text around it is not kept, as jsx-a11y rejects handlers on a label.
 */
function Label({ className, ...props }: React.ComponentProps<'label'>) {
  return (
    <label
      data-slot="label"
      className={cn(
        'flex items-center gap-2 text-sm leading-none font-medium select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50',
        className
      )}
      {...props}
    />
  );
}

export { Label };
