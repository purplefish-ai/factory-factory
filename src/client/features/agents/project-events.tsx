import { Link, useSearchParams } from 'react-router';
import { PageShell } from '@/client/components/page-shell';
import { useProjectEventPages } from '@/client/data/agent-query-cache';
import { getProjectEventsPath, getProjectSectionPath } from '@/client/lib/project-navigation';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { EventHistoryFrame } from './event-history-frame';
import { EventSummaryRow, ProjectEventDetail } from './project-event-detail';

type ProjectEventsProps = { projectId: string; projectSlug: string };

function EventList({ projectId, projectSlug }: ProjectEventsProps) {
  const [search, setSearch] = useSearchParams();
  const source = search.get('provider');
  const provider = source === 'SLACK' || source === 'GITHUB' ? source : undefined;
  const scope = provider === 'SLACK' ? 'channelId' : 'repositoryId';
  const scopeId = provider ? search.get(scope) || undefined : undefined;
  const query = useProjectEventPages({
    projectId,
    provider,
    ...(scopeId ? { [scope]: scopeId } : {}),
  });
  const events = query.data?.pages.flatMap((page) => page.items);
  return (
    <>
      <form
        className="flex flex-wrap items-end gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const id = String(new FormData(event.currentTarget).get(scope) ?? '').trim();
          setSearch({ view: 'events', ...(provider && { provider }), ...(id && { [scope]: id }) });
        }}
      >
        <label className="grid gap-1.5 text-xs font-medium">
          Source
          <select
            className="h-9 min-w-0 rounded-md border border-input bg-background px-3 text-base shadow-xs focus-ring md:text-sm"
            value={provider ?? ''}
            onChange={(event) => {
              const value = event.target.value;
              setSearch(value ? { view: 'events', provider: value } : { view: 'events' });
            }}
          >
            <option value="">All sources</option>
            <option value="SLACK">Slack</option>
            <option value="GITHUB">GitHub</option>
          </select>
        </label>
        {provider && (
          <>
            <label className="grid min-w-0 flex-1 basis-44 gap-1.5 text-xs font-medium">
              {provider === 'SLACK' ? 'Channel ID' : 'Repository ID'}
              <Input key={scope + scopeId} name={scope} defaultValue={scopeId} maxLength={256} />
            </label>
            <Button type="submit" variant="outline">
              Apply
            </Button>
            <Button variant="ghost" asChild>
              <Link to={getProjectEventsPath(projectSlug)}>Clear</Link>
            </Button>
          </>
        )}
      </form>
      <EventHistoryFrame
        title="Retained automation activity"
        noun="events"
        emptyDescription="No retained activity matches these filters."
        query={query}
        count={events?.length}
      >
        <div className="divide-y rounded-lg border">
          {events?.map((event) => (
            <EventSummaryRow
              key={event.id}
              event={event}
              to={getProjectEventsPath(projectSlug, event.id, search)}
            />
          ))}
        </div>
      </EventHistoryFrame>
    </>
  );
}

export function ProjectEvents({ projectId, projectSlug }: ProjectEventsProps) {
  const [search] = useSearchParams();
  const eventId = search.get('eventId');
  return (
    <PageShell
      key={eventId}
      title={eventId ? 'Event details' : 'Events'}
      className="mx-auto max-w-4xl"
      description="Only retained automation activity is shown. Older or unrelated events may be missing."
      actions={
        <Button variant="outline" size="sm" asChild>
          <Link
            to={
              eventId
                ? getProjectEventsPath(projectSlug, undefined, search)
                : getProjectSectionPath(projectSlug, 'agents')
            }
          >
            {eventId ? 'All events' : 'Automations'}
          </Link>
        </Button>
      }
    >
      {eventId ? (
        <ProjectEventDetail projectId={projectId} projectSlug={projectSlug} eventId={eventId} />
      ) : (
        <EventList projectId={projectId} projectSlug={projectSlug} />
      )}
    </PageShell>
  );
}
