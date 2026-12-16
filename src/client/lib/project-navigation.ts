export type ProjectSection = 'workspaces' | 'agents' | 'reviews';

/** Canonical project URLs. Segment encoding keeps IDs out of path structure. */
export function getProjectSectionPath(slug: string, section: ProjectSection): string {
  return `/projects/${encodeURIComponent(slug)}/${section}`;
}

export type AgentKind = 'scheduled' | 'event';

export function getProjectAgentPath(
  slug: string,
  id: string,
  kind: AgentKind = 'scheduled'
): string {
  return `${getProjectSectionPath(slug, 'agents')}/${encodeURIComponent(id)}${kind === 'event' ? '?kind=event' : ''}`;
}

export function getProjectEventsPath(
  slug: string,
  eventId?: string,
  filters?: URLSearchParams
): string {
  const search = new URLSearchParams(filters);
  search.set('view', 'events');
  if (eventId) {
    search.set('eventId', eventId);
  } else {
    search.delete('eventId');
  }
  return `${getProjectSectionPath(slug, 'agents')}?${search}`;
}

export function getProjectAgentHistoryPath(
  slug: string,
  agentId: string,
  history: 'runs' | 'events'
) {
  return `${getProjectAgentPath(slug, agentId, 'event')}&history=${history}`;
}

export function getProjectAgentRunPath(slug: string, agentId: string, runId: string) {
  return `${getProjectAgentPath(slug, agentId, 'event')}&runId=${encodeURIComponent(runId)}`;
}

/** An explicit malformed discriminator must never fall back to a different owner. */
export function getAgentRouteKind(search: string): AgentKind | null {
  const values = new URLSearchParams(search).getAll('kind');
  if (values.length === 0) {
    return 'scheduled';
  }
  if (values.length !== 1) {
    return null;
  }
  return values[0] === 'scheduled' || values[0] === 'event' ? values[0] : null;
}

export function getProjectSection(pathname: string): ProjectSection | null {
  const section = /^\/projects\/[^/]+\/(workspaces|agents|reviews)(?:\/|$)/i
    .exec(pathname)?.[1]
    ?.toLowerCase();
  return section === 'workspaces' || section === 'agents' || section === 'reviews' ? section : null;
}

/** Switch project while retaining the section and valid event-agent view only. */
export function getProjectSwitchPath(slug: string, pathname: string, search: string): string {
  const section = getProjectSection(pathname) ?? 'workspaces';
  const path = getProjectSectionPath(slug, section);
  if (section === 'agents' && new URLSearchParams(search).get('view') === 'events') {
    return getProjectEventsPath(slug);
  }
  return section === 'agents' && getAgentRouteKind(search) === 'event'
    ? `${path}?kind=event`
    : path;
}

/** The board is the project landing page; workspace detail routes sit below it. */
export function isProjectBoardPath(pathname: string): boolean {
  return /^\/projects\/[^/]+\/workspaces\/?$/i.test(pathname);
}

/** Search parameter that asks the board to open its new workspace form once. */
export const NEW_WORKSPACE_SEARCH_PARAM = 'new';

/** Board URL that opens the new workspace form; replaces the removed `/workspaces/new` page. */
export function getProjectNewWorkspacePath(slug: string): string {
  return `${getProjectSectionPath(slug, 'workspaces')}?${NEW_WORKSPACE_SEARCH_PARAM}=1`;
}

/** Explicit legacy owners must resolve before the root onboarding redirect. */
export function hasExplicitLegacyProjectOwner(pathname: string, search: string): boolean {
  return (
    /^\/agents\/[^/]+\/?$/i.test(pathname) ||
    (/^\/reviews\/?$/i.test(pathname) && !!new URLSearchParams(search).get('repo'))
  );
}

/** The project slug a URL names, decoded; `null` off project routes and on project creation. */
export function getProjectSlugFromPath(pathname: string): string | null {
  const match = pathname.match(/^\/projects\/([^/]+)/i);
  const segment = match?.[1];
  if (!segment || /^\/projects\/new\/?$/i.test(pathname)) {
    return null;
  }
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/** Project settings have their own URL owner and leave the global project selection alone. */
export function isProjectSettingsPath(pathname: string): boolean {
  return /^\/projects\/[^/]+\/settings\/?$/i.test(pathname);
}
