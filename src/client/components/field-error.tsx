import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

export interface FieldErrorProps extends Omit<ComponentProps<'p'>, 'role'> {
  /** `sm` for dense surfaces (board forms, menus, prompt cards); `md` elsewhere. */
  size?: 'sm' | 'md';
}

/**
 * An inline error under a field or a form: why a value was rejected or why the
 * request it made failed. It is announced when it appears (`role="alert"`);
 * pass `id` and point the field's `aria-describedby` at it to tie the two
 * together. Renders nothing without children, so callers can pass a possibly
 * empty message.
 *
 * A block-level error (a failed load, an error with actions or a title) is a
 * `StatusCallout` instead.
 */
export function FieldError({ size = 'md', className, children, ...props }: FieldErrorProps) {
  if (children === null || children === undefined || children === false || children === '') {
    return null;
  }
  return (
    <p
      {...props}
      role="alert"
      data-slot="field-error"
      className={cn(
        'break-words text-destructive',
        size === 'sm' ? 'text-xs' : 'text-sm',
        className
      )}
    >
      {children}
    </p>
  );
}
