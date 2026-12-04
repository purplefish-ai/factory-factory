import { CalendarIcon } from '@phosphor-icons/react/dist/csr/Calendar';
import type { ReactNode } from 'react';
import { PageSectionTitle } from '@/client/components/page-shell';
import { StatusCallout } from '@/client/components/status-callout';
import { Timestamp } from '@/client/components/timestamp';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { describeAgentSchedule } from './agent-schedule';
import type { Agent } from './types';

export interface AgentDetailProps {
  agent: Agent;
  onEdit: () => void;
  onToggle: () => void;
  onDelete: () => void;
  /** Any action on this agent is in flight; its controls are disabled. */
  pending?: boolean;
  /** The pause or resume request is in flight. */
  toggling?: boolean;
  error?: string | null;
  children?: ReactNode;
}
export function AgentDetail({
  agent,
  onEdit,
  onToggle,
  onDelete,
  pending,
  toggling = false,
  error,
  children,
}: AgentDetailProps) {
  return (
    <>
      <div className="space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <PageSectionTitle className="break-words">{agent.name}</PageSectionTitle>
          </div>
          <Badge variant="secondary">{agent.isEnabled ? 'Active' : 'Paused'}</Badge>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={onEdit} disabled={pending}>
            Edit automation
          </Button>
          <Button
            variant="outline"
            size="sm"
            onClick={onToggle}
            disabled={pending}
            pending={toggling}
            pendingLabel={agent.isEnabled ? 'Pausing…' : 'Resuming…'}
          >
            {agent.isEnabled ? 'Pause' : 'Resume'}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="text-destructive hover:text-destructive"
            onClick={onDelete}
            disabled={pending}
          >
            Delete
          </Button>
        </div>
        <p className="text-xs text-muted-foreground">
          Pause affects future runs. A running workspace continues unchanged.
        </p>
        {error && (
          <StatusCallout tone="danger" role="alert">
            {error}
          </StatusCallout>
        )}
      </div>
      <section className="space-y-3 border-t pt-6">
        <h3 className="text-sm font-semibold">Instructions</h3>
        <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-muted-foreground">
          {agent.prompt}
        </p>
      </section>
      <section className="space-y-3 rounded-lg border bg-muted/15 p-4">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <CalendarIcon className="size-4 text-muted-foreground" />
          Schedule
        </h3>
        <p className="break-words text-sm">{describeAgentSchedule(agent)}</p>
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-xs text-muted-foreground">
          <span>
            Last run:{' '}
            {agent.lastRunAt ? (
              <Timestamp value={agent.lastRunAt} format="datetime" />
            ) : (
              'No runs yet'
            )}
          </span>
          <span>
            Next run:{' '}
            {agent.isEnabled ? <Timestamp value={agent.nextRunAt} format="datetime" /> : 'Paused'}
          </span>
        </div>
      </section>
      <div className="border-t pt-6">{children}</div>
    </>
  );
}
