import type { ComponentProps, ReactNode } from 'react';
import { cn } from '@/lib/utils';

/** Padding of a page's content at each breakpoint; a tool page's scrolling pane uses it too. */
export const PAGE_PADDING = 'p-3 md:p-6';

export type PageShellVariant = 'content' | 'tool';

export interface PageShellProps {
  /** The page's name: its only `h1`. */
  title: string;
  /**
   * The app header already names the page, as a title or as the current
   * breadcrumb, so the `h1` is visually hidden and only assistive technology
   * reads it. The description and actions stay visible.
   */
  hideTitle?: boolean;
  /** One muted line under the title that says what the page is for. */
  description?: ReactNode;
  /** The page's primary controls, at the trailing edge of the title row. */
  actions?: ReactNode;
  /** See the component comment; defaults to `content`. */
  variant?: PageShellVariant;
  /** On the padded column (`content`) or the full-height root (`tool`), e.g. a max width. */
  className?: string;
  children?: ReactNode;
}

const TITLE_STYLES: Record<PageShellVariant, string> = {
  content: 'text-xl font-bold tracking-tight md:text-2xl',
  tool: 'text-lg font-semibold tracking-tight',
};

/**
 * The container and heading of every top-level page: one `h1`, an optional
 * description and the page's actions, then its content.
 *
 * - `content`: a scrolling page of forms, tables or cards. The title row and
 *   the content share one padded column.
 * - `tool`: a full-height working surface, such as a list beside a detail
 *   pane. The title row is a bar across the top, and the content fills the
 *   rest and owns its own scrolling.
 *
 * A page never shows its name twice: pass `hideTitle` when the app header
 * already shows it.
 */
export function PageShell({
  title,
  hideTitle = false,
  description,
  actions,
  variant = 'content',
  className,
  children,
}: PageShellProps) {
  const header = (
    <PageShellHeader
      title={title}
      hideTitle={hideTitle}
      variant={variant}
      description={description}
      actions={actions}
    />
  );
  if (variant === 'tool') {
    return (
      <div
        data-slot="page-shell"
        className={cn('flex h-full min-h-0 min-w-0 flex-col overflow-hidden', className)}
      >
        {header}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">{children}</div>
      </div>
    );
  }
  return (
    <div data-slot="page-shell" className="h-full overflow-y-auto">
      <div className={cn('space-y-6', PAGE_PADDING, className)}>
        {header}
        {children}
      </div>
    </div>
  );
}

function PageShellHeader({
  title,
  hideTitle,
  variant,
  description,
  actions,
}: Required<Pick<PageShellProps, 'title' | 'hideTitle' | 'variant'>> &
  Pick<PageShellProps, 'description' | 'actions'>) {
  const heading = <h1 className={hideTitle ? 'sr-only' : TITLE_STYLES[variant]}>{title}</h1>;
  const hasDescription = has(description);
  const hasActions = has(actions);
  // A hidden title alone takes no space, so the content starts at the top.
  if (hideTitle && !hasDescription && !hasActions) {
    return heading;
  }
  return (
    <div
      className={cn(
        'flex flex-wrap items-center justify-between gap-x-4 gap-y-2',
        variant === 'tool' && 'shrink-0 border-b px-3 py-3 md:px-6'
      )}
    >
      <div className="min-w-0 space-y-1">
        {heading}
        {hasDescription ? (
          <p className="break-words text-sm text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {hasActions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </div>
  );
}

/** Whether a slot renders anything, so a conditional `false` or `''` leaves no empty row. */
function has(node: ReactNode): boolean {
  return node !== undefined && node !== null && node !== false && node !== '';
}

/**
 * The heading of a section within a page, such as an automation's name above
 * its details. It is an `h2` under the page's `h1`.
 */
export function PageSectionTitle({ className, ...props }: ComponentProps<'h2'>) {
  return <h2 className={cn('text-xl font-semibold tracking-tight', className)} {...props} />;
}
