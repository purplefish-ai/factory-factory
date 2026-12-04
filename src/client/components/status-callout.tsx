import type { Icon } from '@phosphor-icons/react/dist/lib/types';
import { type ComponentProps, isValidElement, type ReactElement, type ReactNode } from 'react';
import { StatusIcon } from '@/client/components/status-indicators';
import { getStatusToneStyle, type StatusTone } from '@/client/lib/status-tones';
import { cn } from '@/lib/utils';

interface CalloutProps extends Omit<ComponentProps<'div'>, 'title'> {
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

function calloutAlignment(title: ReactNode, align?: CalloutProps['align']) {
  const hasTitle = title !== undefined && title !== null && title !== false;
  return align ?? (hasTitle ? 'start' : 'center');
}

/** Sizes an icon and anchors it to the first line, or centers it in a compact row. */
function calloutIconClassName(
  size: NonNullable<CalloutProps['size']>,
  align: NonNullable<CalloutProps['align']>
) {
  return cn(
    size === 'sm' ? 'size-3.5' : 'size-4',
    align === 'start' && (size === 'sm' ? 'mt-px' : 'mt-0.5')
  );
}

/** The layout of a message box, without color; `StatusCallout` adds the tone. */
function Callout({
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

export interface StatusCalloutProps extends Omit<CalloutProps, 'icon'> {
  tone: StatusTone;
  /**
   * The tone's icon by default. Pass a Phosphor icon to replace it, an element
   * (such as a `Spinner`) to render it as is, or `false` for none.
   */
  icon?: boolean | Icon | ReactElement;
  /**
   * The message, under the title. All callout text uses the tone color, which
   * the palette test keeps legible on every tint; the foreground color is not.
   */
  children?: CalloutProps['children'];
  /**
   * Compact controls at the trailing edge, such as Retry or Dismiss; they wrap
   * under the message in narrow containers. A row of primary actions belongs
   * in the body instead.
   */
  action?: CalloutProps['action'];
  /**
   * `card` is a rounded, bordered box in a list or form. `strip` spans the top
   * of a pane or panel with only a bottom border.
   */
  variant?: CalloutProps['variant'];
}

/**
 * The one status callout: a tinted surface from the tone map
 * (`getStatusToneStyle(tone).surface`) with an icon, title, message and
 * action. Use it for every error, warning, success or info message box rather
 * than pairing status background and border classes by hand
 * (factory/use-status-callout; docs/status-colors.md).
 *
 * Pass `role="alert"` for an error that appears in response to an action, or
 * `role="status"` for a polite live update; static callouts need no role.
 */
export function StatusCallout({
  tone,
  icon = true,
  title,
  size = 'md',
  align,
  className,
  ...props
}: StatusCalloutProps) {
  const alignment = calloutAlignment(title, align);
  return (
    <Callout
      {...props}
      data-status-tone={tone}
      data-slot="status-callout"
      title={title}
      size={size}
      align={alignment}
      icon={<CalloutIcon tone={tone} icon={icon} size={size} align={alignment} />}
      className={cn(getStatusToneStyle(tone).surface, className)}
    />
  );
}

function CalloutIcon({
  tone,
  icon,
  size,
  align,
}: {
  tone: StatusTone;
  icon: NonNullable<StatusCalloutProps['icon']>;
  size: NonNullable<StatusCalloutProps['size']>;
  align: NonNullable<StatusCalloutProps['align']>;
}) {
  if (icon === false) {
    return null;
  }
  // Rich content anchors the icon to its first line; compact rows center it.
  const position = calloutIconClassName(size, align);
  if (isValidElement(icon)) {
    return <span className={cn('flex shrink-0 items-center', position)}>{icon}</span>;
  }
  return <StatusIcon tone={tone} icon={icon === true ? undefined : icon} className={position} />;
}
