import { cva, type VariantProps } from 'class-variance-authority';
import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

const outputBlockVariants = cva('min-w-0 overflow-x-auto text-xs', {
  variants: {
    tone: {
      muted: 'rounded-md bg-muted px-1.5 py-1',
      subtle: 'rounded-md bg-muted/50 p-2',
      danger: 'rounded-md bg-destructive/10 px-1.5 py-1 text-destructive',
      /** No surface: the block sits inside a box the caller draws, such as a labelled diff side. */
      none: '',
    },
    maxHeight: {
      none: '',
      xs: 'max-h-16 overflow-y-auto',
      sm: 'max-h-32 overflow-y-auto',
      md: 'max-h-40 overflow-y-auto',
      lg: 'max-h-64 overflow-y-auto',
    },
    /** Wrap long lines instead of scrolling them sideways. */
    wrap: {
      true: 'whitespace-pre-wrap break-words',
      false: '',
    },
  },
  defaultVariants: { tone: 'muted', maxHeight: 'none', wrap: false },
});

export type OutputBlockProps = ComponentProps<'pre'> & VariantProps<typeof outputBlockVariants>;

/**
 * Preformatted output, such as a tool's input or result, a command or raw JSON:
 * extra-small monospace text on a tone surface that scrolls past `maxHeight`.
 * Code viewers, terminals, diff lines and log panels keep their own markup.
 */
export function OutputBlock({ tone, maxHeight, wrap, className, ...props }: OutputBlockProps) {
  return (
    <pre className={cn(outputBlockVariants({ tone, maxHeight, wrap }), className)} {...props} />
  );
}
