import { type ReactNode, useEffect, useLayoutEffect, useId, useRef, useState } from 'react';
import { PendingRequestIcon } from '@/client/components/pending-request-icon';
import { useStableCallback } from '@/client/hooks/use-stable-callback';
import { getPendingRequestPresentation } from '@/client/lib/pending-request-presentation';
import { Badge } from '@/components/ui/badge';
import { cn } from '@/lib/utils';
import type { ColumnConfig } from './kanban-column';

interface MobileBoardSection {
  column: ColumnConfig;
  count: number;
  /** From `summarizePendingRequests`: marks a section holding work blocked on the user. */
  pending?: string | null;
  visible: boolean;
  content: ReactNode;
}

/** Opening a board lands on the work waiting for the user. */
const INITIAL_SECTION_ID = 'WAITING';

function isAtScrollEnd(scroll: HTMLElement): boolean {
  return scroll.scrollTop > 0 && scroll.scrollTop + scroll.clientHeight >= scroll.scrollHeight - 1;
}

/** The scroll position that puts a section just below the sticky navigation. */
function revealScrollTop(scroll: HTMLElement, section: HTMLElement, navigationHeight: number) {
  return (
    scroll.scrollTop +
    section.getBoundingClientRect().top -
    scroll.getBoundingClientRect().top -
    navigationHeight -
    12
  );
}

interface NavigationTarget {
  columnId: string;
  scrollTop: number;
}

/**
 * Whether an explicit jump still holds. Content loading or shrinking elsewhere
 * (issues arriving in Todo, say) can move the scroll without the user; the jump
 * holds while its section sits where revealing it now would put it.
 */
function holdsNavigationTarget(
  scroll: HTMLElement,
  target: NavigationTarget,
  section: HTMLElement | undefined,
  navigationHeight: number
): boolean {
  if (section && Math.abs(scroll.scrollTop - target.scrollTop) >= 1) {
    const destination = Math.min(
      Math.max(0, revealScrollTop(scroll, section, navigationHeight)),
      scroll.scrollHeight - scroll.clientHeight
    );
    if (Math.abs(scroll.scrollTop - destination) < 1) {
      target.scrollTop = scroll.scrollTop;
    }
  }
  return Math.abs(scroll.scrollTop - target.scrollTop) < 1;
}

export function MobileBoardSections({
  sections,
  showInlineForm,
  inlineFormRequest,
  workspaceCreationRequest,
}: {
  sections: MobileBoardSection[];
  showInlineForm: boolean;
  inlineFormRequest: number;
  workspaceCreationRequest: number;
}) {
  const id = useId();
  const scrollRef = useRef<HTMLDivElement>(null);
  const navigationRef = useRef<HTMLElement>(null);
  const sectionRefs = useRef(new Map<string, HTMLElement>());
  const navigationTarget = useRef<NavigationTarget | null>(null);
  const lastCreationRequest = useRef(workspaceCreationRequest);
  const lastRevealedFormRequest = useRef<number | null>(null);
  const revealedInitialSection = useRef(false);
  const [activeId, setActiveId] = useState(INITIAL_SECTION_ID);
  const visibleSections = sections.filter((section) => section.visible);
  const updateActiveSection = useStableCallback((currentSections: MobileBoardSection[]) => {
    const visibleSections = currentSections.filter((section) => section.visible);
    const scroll = scrollRef.current;
    const navigation = navigationRef.current;
    const first = visibleSections[0];
    if (!(scroll && navigation && first)) {
      return;
    }
    // Retain an explicit jump while it stays at its destination, including when
    // several short sections share the same clamped position at the bottom.
    const target = navigationTarget.current;
    if (
      target &&
      visibleSections.some(({ column }) => column.id === target.columnId) &&
      holdsNavigationTarget(
        scroll,
        target,
        sectionRefs.current.get(target.columnId),
        navigation.offsetHeight
      )
    ) {
      setActiveId(target.columnId);
      return;
    }
    navigationTarget.current = null;
    if (isAtScrollEnd(scroll)) {
      setActiveId((visibleSections.at(-1) ?? first).column.id);
      return;
    }
    const top = scroll.getBoundingClientRect().top + navigation.offsetHeight + 16;
    let current = first.column.id;
    for (const { column } of visibleSections) {
      const section = sectionRefs.current.get(column.id);
      if (section && section.getBoundingClientRect().top <= top) {
        current = column.id;
      }
    }
    setActiveId(current);
  });

  const revealSection = useStableCallback((columnId: string, { focus = true } = {}) => {
    const scroll = scrollRef.current;
    const section = sectionRefs.current.get(columnId);
    if (!(scroll && section)) {
      return;
    }
    const top = revealScrollTop(scroll, section, navigationRef.current?.offsetHeight ?? 0);
    scroll.scrollTo?.({ top: Math.max(0, top), behavior: 'instant' });
    navigationTarget.current = { columnId, scrollTop: scroll.scrollTop };
    if (focus && !section.contains(section.ownerDocument.activeElement)) {
      section.focus({ preventScroll: true });
    }
    setActiveId(columnId);
  });

  useLayoutEffect(() => {
    // Only on mount: later section changes must not pull the reader back.
    if (revealedInitialSection.current) {
      return;
    }
    revealedInitialSection.current = true;
    // An open new-workspace form reveals Todo instead; jumping here first would scroll twice.
    if (
      !showInlineForm &&
      sections.some(({ column, visible }) => visible && column.id === INITIAL_SECTION_ID)
    ) {
      revealSection(INITIAL_SECTION_ID, { focus: false });
    }
  }, [showInlineForm, sections, revealSection]);

  useLayoutEffect(() => {
    // Todo can finish loading after a jump. Keep the requested heading in
    // place until the reader scrolls away, without refocusing the section.
    const target = navigationTarget.current;
    const scroll = scrollRef.current;
    const section = target && sectionRefs.current.get(target.columnId);
    if (scroll && section && target && scroll.scrollTop === target.scrollTop) {
      const top = revealScrollTop(scroll, section, navigationRef.current?.offsetHeight ?? 0);
      const destination = Math.min(Math.max(0, top), scroll.scrollHeight - scroll.clientHeight);
      if (
        scroll.scrollHeight > scroll.clientHeight &&
        Math.abs(destination - scroll.scrollTop) >= 1
      ) {
        scroll.scrollTo?.({ top: destination, behavior: 'instant' });
        target.scrollTop = scroll.scrollTop;
      }
    }
    updateActiveSection(sections);
  }, [sections, updateActiveSection]);

  useEffect(() => {
    if (!showInlineForm) {
      lastRevealedFormRequest.current = null;
    } else if (lastRevealedFormRequest.current !== inlineFormRequest) {
      lastRevealedFormRequest.current = inlineFormRequest;
      revealSection('ISSUES');
    }
  }, [showInlineForm, inlineFormRequest, revealSection]);

  useEffect(() => {
    if (workspaceCreationRequest > lastCreationRequest.current) {
      revealSection('WORKING');
    }
    lastCreationRequest.current = workspaceCreationRequest;
  }, [workspaceCreationRequest, revealSection]);

  return (
    <div
      ref={scrollRef}
      data-mobile-board
      className="min-h-0 flex-1 overflow-y-auto"
      onScroll={() => updateActiveSection(sections)}
    >
      <nav
        ref={navigationRef}
        aria-label="Board sections"
        className="sticky top-0 z-10 grid grid-cols-4 border-b bg-background"
      >
        {sections.map(({ column, count, pending, visible }) => (
          <a
            key={column.id}
            href={`#${id}-${column.id}`}
            aria-current={visible && activeId === column.id ? 'location' : undefined}
            aria-disabled={!visible}
            onClick={(event) => {
              event.preventDefault();
              if (visible) {
                revealSection(column.id);
              }
            }}
            className={cn(
              'flex h-10 min-w-0 items-center justify-center gap-1 border-b-2 px-1 text-xs font-medium focus-ring focus-visible:ring-inset',
              visible && activeId === column.id
                ? 'border-primary text-foreground'
                : 'border-transparent text-muted-foreground',
              !visible && 'opacity-50'
            )}
          >
            {/* The label gives way before the badge, so a cell never spills into the next. */}
            <span className="min-w-0 truncate">{column.shortLabel ?? column.label}</span>{' '}
            <Badge variant="outline" size="count" className="shrink-0 text-inherit">
              {pending && <PendingRequestIcon type={pending} className="size-3" />}
              {count}
            </Badge>
            {pending && (
              <span className="sr-only">{getPendingRequestPresentation(pending).description}</span>
            )}
          </a>
        ))}
      </nav>
      {/* Keep card controls in a stacking context below the sticky navigation. */}
      <div className="isolate flex flex-col gap-4 pt-3 pb-4">
        {visibleSections.map(({ column, content }) => (
          <section
            key={column.id}
            id={`${id}-${column.id}`}
            aria-label={column.shortLabel ?? column.label}
            tabIndex={-1}
            ref={(element) => {
              if (element) {
                sectionRefs.current.set(column.id, element);
              } else {
                sectionRefs.current.delete(column.id);
              }
            }}
            className="shrink-0 focus-ring"
          >
            {content}
          </section>
        ))}
      </div>
    </div>
  );
}
