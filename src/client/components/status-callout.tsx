import type { Icon } from '@phosphor-icons/react/dist/lib/types';
import { isValidElement, type ReactElement } from 'react';
import { StatusIcon } from '@/client/components/status-indicators';
import { getStatusToneStyle, type StatusTone } from '@/client/lib/status-tones';
import {
  Callout,
  calloutAlignment,
  calloutIconClassName,
  type CalloutProps,
} from '@/components/ui/callout';
import { cn } from '@/lib/utils';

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
