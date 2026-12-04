import type { ReactNode } from 'react';
import { StatusCallout } from '@/client/components/status-callout';
import { Button } from '@/components/ui/button';
import type { EventAgent } from './types';
import { useEventAgentActivation } from './use-event-agent-activation';

/**
 * Enable and Pause for one saved event automation. Both send the loaded
 * management revision; a newer revision on the server is a conflict the user
 * resolves by reloading. Enable validates on the server, so it can take a few
 * seconds. Which buttons show depends on the triggers, not the definition flag.
 */
export function EventAgentActivation({
  agent,
  archived,
  children,
}: {
  agent: EventAgent;
  archived: boolean;
  /** Other actions shown in the same row, such as Edit. */
  children?: ReactNode;
}) {
  const {
    running,
    startable,
    pending,
    failure: shownFailure,
    perform,
    reload,
  } = useEventAgentActivation(agent, archived);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2">
        {(!running || startable) && (
          <Button
            size="sm"
            onClick={() => void perform('enable')}
            disabled={archived || pending !== null}
            pending={pending === 'enable'}
            pendingLabel="Enabling…"
          >
            Enable
          </Button>
        )}
        {running && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => void perform('pause')}
            disabled={archived || pending !== null}
            pending={pending === 'pause'}
            pendingLabel="Pausing…"
          >
            Pause
          </Button>
        )}
        {children}
      </div>
      <p className="text-xs text-muted-foreground">
        {running
          ? 'Pause stops listening and cancels queued runs. Runs already started continue. Events that arrive while paused never run.'
          : 'Enable checks the sources and execution settings, then starts listening from now. Earlier events never run.'}
      </p>
      {shownFailure?.conflict && (
        <StatusCallout
          tone="warning"
          role="status"
          title="This automation changed since it was loaded."
          action={
            <Button variant="outline" size="sm" onClick={reload}>
              Reload automation
            </Button>
          }
        >
          Reload it to see the latest version, then try again.
        </StatusCallout>
      )}
      {shownFailure && !shownFailure.conflict && (
        <StatusCallout
          tone="danger"
          role="alert"
          title={`Couldn't ${shownFailure.action} this automation.`}
        >
          {shownFailure.message}
        </StatusCallout>
      )}
    </div>
  );
}
