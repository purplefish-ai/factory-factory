import type { ReactNode } from 'react';
import { PageSectionTitle } from '@/client/components/page-shell';

/** Event definitions are proposed in a workspace and explicitly reviewed before saving. */
export function EventAgentCreate({ children }: { children: ReactNode }) {
  return (
    <section className="min-w-0 space-y-4" aria-label="Create event-triggered automation">
      <PageSectionTitle>Create event-triggered automation</PageSectionTitle>
      <p className="text-sm text-muted-foreground">
        Start a workspace to describe the event and instructions. Your agent will discover available
        sources and prepare a proposal for you to review. Automations are created paused. Select one
        here and choose Enable when you're ready.
      </p>
      {children}
    </section>
  );
}
