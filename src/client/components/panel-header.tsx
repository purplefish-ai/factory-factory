import { cva } from 'class-variance-authority';
import type { ComponentProps, ReactNode } from 'react';
import { cn } from '@/lib/utils';

const panelHeaderVariants = cva('shrink-0 border-b', {
  variants: {
    variant: {
      /** One dense row of controls or status text above a list, tree or log. */
      toolbar: 'flex min-h-9 items-center gap-2 px-3 py-1 text-xs',
      /** Names the panel's subject on a muted band, with optional detail underneath. */
      summary: 'space-y-2 bg-muted/30 px-3 py-2',
      /** A file path with its actions above a document viewer in the main pane. */
      file: 'space-y-2 bg-muted/30 px-4 py-2',
    },
  },
  defaultVariants: { variant: 'summary' },
});

const titleVariants = cva('min-w-0', {
  variants: {
    variant: {
      toolbar: 'font-medium text-foreground',
      summary: 'break-words text-sm font-medium',
      file: 'truncate font-mono text-sm text-foreground',
    },
  },
  defaultVariants: { variant: 'summary' },
});

// Leading icons are muted and sized to the title's line; a `StatusDot` or other
// element passes through unchanged.
const iconSlot = 'flex shrink-0 items-center text-muted-foreground [&>svg]:size-3.5';

export interface PanelHeaderProps extends Omit<ComponentProps<'div'>, 'title'> {
  /** See the component comment; defaults to `summary`. */
  variant?: 'toolbar' | 'summary' | 'file';
  /** Leading icon, such as a Phosphor icon or a `StatusDot`. */
  icon?: ReactNode;
  /** The panel's subject, rendered as a heading at `headingLevel`. */
  title?: ReactNode;
  /** Heading level for `title`; panels sit under the page's `h1`. */
  headingLevel?: 2 | 3 | 4;
  /** Inline after the title, such as a count or status badge. */
  meta?: ReactNode;
  /**
   * Muted text: under the title row in a summary or file header, or inline
   * status text (such as "Startup script: Running…") in a toolbar.
   */
  description?: ReactNode;
  /** Controls at the trailing edge of the first row, usually `IconButton`s. */
  actions?: ReactNode;
  /**
   * In a toolbar, the row's main controls, such as a search field. In a summary
   * or file header, extra content under the description.
   */
  children?: ReactNode;
}

/**
 * The bar across the top of a workspace panel or viewer, under its tab. Pick the
 * variant by what the bar holds rather than restyling one:
 *
 * - `toolbar`: controls or a status line directly above a list, tree or log; no
 *   background.
 * - `summary`: the subject of the panel (icon, title, badge, actions) on a muted
 *   band, optionally followed by a description and details.
 * - `file`: a monospace file path and its actions above a file or diff viewer.
 *
 * It renders a `div` rather than `header`: outside a sectioning element a
 * `header` becomes a banner landmark, and a workspace shows several panels at
 * once. A `title` renders as a heading so the panel is reachable by heading
 * navigation.
 */
export function PanelHeader({
  variant = 'summary',
  icon,
  title,
  headingLevel = 2,
  meta,
  description,
  actions,
  children,
  className,
  ...props
}: PanelHeaderProps) {
  const Heading = `h${headingLevel}` as const;
  const slots: Slots = {
    leading: has(icon) ? (
      <span aria-hidden="true" className={cn(iconSlot, variant === 'file' && '[&>svg]:size-4')}>
        {icon}
      </span>
    ) : null,
    heading: has(title) ? <Heading className={titleVariants({ variant })}>{title}</Heading> : null,
    meta: has(meta) ? meta : null,
    description: has(description) ? description : null,
    trailing: has(actions) ? (
      <div className="ml-auto flex shrink-0 items-center gap-1">{actions}</div>
    ) : null,
    children: has(children) ? children : null,
  };
  return (
    <div
      data-slot="panel-header"
      className={cn(panelHeaderVariants({ variant }), className)}
      {...props}
    >
      {variant === 'toolbar' ? (
        <ToolbarRow {...slots} />
      ) : (
        <StackedContent {...slots} wrapTitle={variant !== 'file'} />
      )}
    </div>
  );
}

interface Slots {
  leading: ReactNode;
  heading: ReactNode;
  meta: ReactNode;
  description: ReactNode;
  trailing: ReactNode;
  children: ReactNode;
}

/** Whether a slot renders anything; an empty string would leave a nameless heading. */
function has(node: ReactNode): boolean {
  return node !== undefined && node !== null && node !== false && node !== '';
}

/** Every slot on one row; status text and controls share the free width. */
function ToolbarRow({ leading, heading, meta, description, trailing, children }: Slots) {
  return (
    <>
      {leading}
      {heading}
      {meta}
      {description !== null ? (
        <p className="min-w-0 flex-1 text-muted-foreground">{description}</p>
      ) : null}
      {children !== null ? <div className="min-w-0 flex-1">{children}</div> : null}
      {trailing}
    </>
  );
}

/** A title row, then the description and any details under it. */
function StackedContent({
  leading,
  heading,
  meta,
  description,
  trailing,
  children,
  wrapTitle,
}: Slots & { wrapTitle: boolean }) {
  const hasRow = [leading, heading, meta, trailing].some((slot) => slot !== null);
  return (
    <>
      {hasRow ? (
        <div className="flex min-h-7 items-center gap-2">
          {leading}
          {heading !== null || meta !== null ? (
            <div
              className={cn(
                'flex min-w-0 flex-1 items-center gap-x-2 gap-y-1',
                // A path truncates on one line; a summary title wraps its badge.
                wrapTitle && 'flex-wrap'
              )}
            >
              {heading}
              {meta}
            </div>
          ) : null}
          {trailing}
        </div>
      ) : null}
      {description !== null ? <p className="text-xs text-muted-foreground">{description}</p> : null}
      {children}
    </>
  );
}
