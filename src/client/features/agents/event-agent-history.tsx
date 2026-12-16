import { useEffect, useRef } from 'react';
import { useSearchParams } from 'react-router';
import { TabButton, TabList } from '@/client/components/tab-button';
import { EventEvaluationHistory } from './event-evaluation-history';
import { EventRunHistory } from './event-run-history';
import { EventRunRecovery } from './event-run-recovery';
import type { EventAgent } from './types';

/** Trigger descriptions by ID, including removed triggers still kept for inspection. */
function triggerLabels(agent: EventAgent) {
  const labels: Record<string, string> = {};
  for (const trigger of [...agent.retainedTriggers, ...agent.configuredTriggers]) {
    const description = trigger.configuration?.description;
    if (description) {
      labels[trigger.id] = description;
    }
  }
  return labels;
}

/** The Runs and Events views of a saved event-triggered automation, with run recovery. */
export function EventAgentHistory({
  agent,
  projectSlug,
  archived,
}: {
  agent: EventAgent;
  projectSlug: string;
  /** Recovery actions are disabled in an archived project. */
  archived: boolean;
}) {
  const [search, setSearch] = useSearchParams();
  const history = search.get('history');
  const view = history === 'events' ? 'events' : 'runs';
  function setView(next: 'runs' | 'events') {
    if (next !== view) {
      const params = new URLSearchParams(search);
      params.set('history', next);
      setSearch(params);
    }
  }
  const tabs = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (history === 'events' || history === 'runs') {
      tabs.current?.querySelector<HTMLElement>('[aria-selected="true"]')?.focus();
    }
  }, [history]);
  return (
    <div className="min-w-0 space-y-4">
      <TabList ref={tabs} aria-label="Automation history" className="gap-1">
        <TabButton label="Runs" isActive={view === 'runs'} onSelect={() => setView('runs')} />
        <TabButton label="Events" isActive={view === 'events'} onSelect={() => setView('events')} />
      </TabList>
      {view === 'runs' ? (
        <EventRunHistory
          projectId={agent.projectId}
          agentId={agent.id}
          projectSlug={projectSlug}
          archived={archived}
          renderRunActions={(run) => (
            <EventRunRecovery
              run={run}
              projectId={agent.projectId}
              agentId={agent.id}
              projectSlug={projectSlug}
              archived={archived}
            />
          )}
        />
      ) : (
        <EventEvaluationHistory
          projectSlug={projectSlug}
          projectId={agent.projectId}
          agentId={agent.id}
          triggerLabels={triggerLabels(agent)}
        />
      )}
    </div>
  );
}
