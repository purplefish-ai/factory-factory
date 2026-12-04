import type { ComponentProps } from 'react';
import { cn } from '@/lib/utils';

export interface FieldErrorProps extends Omit<ComponentProps<'p'>, 'role'> {
  /** `sm` for dense surfaces (board forms, menus, prompt cards); `md` elsewhere. */
  size?: 'sm' | 'md';
}

/**
 * An inline error under a field or a form: why a value was rejected or why
 * submitting the form failed. It is announced when it appears (`role="alert"`);
 * pass `id` and point the field's `aria-describedby` at it to tie the two
 * together. Renders nothing without children, so callers can pass a possibly
 * empty message.
 *
 * A failed load, a failed action from a button outside a form, and an error
 * with actions or a title are a danger `StatusCallout` instead
 * (docs/status-colors.md#callouts-and-chips).
 */
export function FieldError({ size = 'md', className, children, ...props }: FieldErrorProps) {
  if (
    children === null ||
    children === undefined ||
    typeof children === 'boolean' ||
    children === ''
  ) {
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
