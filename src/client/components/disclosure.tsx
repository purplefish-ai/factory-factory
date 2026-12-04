import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { type ComponentProps, type ReactNode, useState } from 'react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { cn } from '@/lib/utils';

/*
 * Show-and-hide sections. Built on the shadcn Collapsible rather than
 * `<details>`: Radix sets `aria-expanded` and `aria-controls`, supports
 * controlled and default-open state, and lets a trigger sit apart from its
 * content (an action slot, a list row). Closed content stays mounted and
 * hidden, as in `<details>`, unless `lazy`.
 * `factory/no-raw-details` keeps `<details>` out of src/client.
 */

/** The one disclosure marker: points right, turns down while its trigger is open. */
export function DisclosureChevron({ className }: { className?: string }) {
  return (
    <CaretRightIcon
      aria-hidden="true"
      // The trigger carries `data-state`; keep the chevron its direct child.
      className={cn(
        'size-3.5 shrink-0 transition-transform [[data-state=open]>&]:rotate-90',
        className
      )}
    />
  );
}

export interface DisclosureProps extends Omit<
  ComponentProps<typeof Collapsible>,
  'children' | 'asChild'
> {
  /** The always-visible trigger text or content. */
  summary: ReactNode;
  children: ReactNode;
  /** Before the summary (default), or after it as in transcript rows. */
  chevron?: 'start' | 'end';
  /**
   * Mount the content only while open, for content that fetches or is costly.
   * By default closed content stays mounted and hidden, as in `<details>`, so
   * fields inside keep their state.
   */
  lazy?: boolean;
  triggerClassName?: string;
  contentClassName?: string;
}

/**
 * A summary button that shows or hides its children. Uncontrolled by default
 * (`defaultOpen`); pass `open` and `onOpenChange` to control it. For a trigger
 * placed away from its content, compose `DisclosureRoot`, `DisclosureTrigger`,
 * `DisclosureContent` and `DisclosureChevron`.
 */
export function Disclosure({
  summary,
  children,
  chevron = 'start',
  lazy = false,
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  className,
  triggerClassName,
  contentClassName,
  ...props
}: DisclosureProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const open = openProp ?? uncontrolledOpen;
  const setOpen = (next: boolean) => {
    if (openProp === undefined) {
      setUncontrolledOpen(next);
    }
    onOpenChange?.(next);
  };
  return (
    <Collapsible className={cn('min-w-0', className)} open={open} onOpenChange={setOpen} {...props}>
      <CollapsibleTrigger
        className={cn(
          'flex max-w-full cursor-pointer items-center gap-1 rounded-sm text-left text-muted-foreground transition-colors hover:text-foreground focus-ring',
          triggerClassName
        )}
      >
        {chevron === 'start' && <DisclosureChevron />}
        {summary}
        {chevron === 'end' && <DisclosureChevron />}
      </CollapsibleTrigger>
      <CollapsibleContent
        forceMount={lazy ? undefined : true}
        hidden={!open}
        className={cn('mt-1', contentClassName)}
      >
        {children}
      </CollapsibleContent>
    </Collapsible>
  );
}

export {
  Collapsible as DisclosureRoot,
  CollapsibleContent as DisclosureContent,
  CollapsibleTrigger as DisclosureTrigger,
};
