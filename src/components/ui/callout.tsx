import type { ComponentProps, ReactNode } from 'react';
import { cn } from '@/lib/utils';

export interface CalloutProps extends Omit<ComponentProps<'div'>, 'title'> {
  /** A rendered icon; size and place it with `calloutIconClassName`. */
  icon?: ReactNode;
  /** Medium-weight first line; may be a heading element. */
  title?: ReactNode;
  /** The message, under the title. */
  children?: ReactNode;
  /** Compact controls at the trailing edge; they wrap under the message. */
  action?: ReactNode;
  /** `card` is a rounded, bordered box; `strip` has only a bottom border. */
  variant?: 'card' | 'strip';
  /** `sm` uses extra-small text for dense panels; `md` uses small text. */
  size?: 'sm' | 'md';
  /** Defaults to start for titled content, center for compact messages. */
  align?: 'start' | 'center';
}

export function calloutAlignment(title: ReactNode, align?: CalloutProps['align']) {
  const hasTitle = title !== undefined && title !== null && title !== false;
  return align ?? (hasTitle ? 'start' : 'center');
}

/** Sizes an icon and anchors it to the first line, or centers it in a compact row. */
export function calloutIconClassName(
  size: NonNullable<CalloutProps['size']>,
  align: NonNullable<CalloutProps['align']>
) {
  return cn(
    size === 'sm' ? 'size-3.5' : 'size-4',
    align === 'start' && (size === 'sm' ? 'mt-px' : 'mt-0.5')
  );
}

/**
 * The layout of a message box, without color. App code renders `StatusCallout`
 * (src/client/components/status-callout.tsx), which adds the tone's surface and
 * icon; the design system, which cannot import it, passes the tone map's
 * classes here itself.
 */
export function Callout({
  icon,
  title,
  children,
  action,
  variant = 'card',
  size = 'md',
  align,
  className,
  ...props
}: CalloutProps) {
  const hasTitle = title !== undefined && title !== null && title !== false;
  const alignment = calloutAlignment(title, align);
  return (
    <div
      {...props}
      className={cn(
        // Actions wrap under the message once it would be narrower than 12rem.
        'flex flex-wrap gap-x-2 gap-y-1.5 border',
        alignment === 'start' ? 'items-start' : 'items-center',
        size === 'sm' ? 'px-3 py-1.5 text-xs' : 'px-3 py-2 text-sm',
        variant === 'card' ? 'rounded-md' : 'rounded-none border-x-0 border-t-0',
        className
      )}
    >
      {icon}
      <div className="min-w-0 flex-1 basis-48 break-words">
        {hasTitle ? <div className="font-medium">{title}</div> : null}
        {children !== undefined && children !== null && children !== false ? (
          <div className={cn(hasTitle && 'mt-0.5')}>{children}</div>
        ) : null}
      </div>
      {action ? (
        <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center gap-1">
          {action}
        </div>
      ) : null}
    </div>
  );
}
