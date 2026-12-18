import { LOGS_PAGE_SIZE } from './server-log-filters';

export interface LogsResultMeta {
  total: number;
  totalIsExact: boolean;
  hasMore: boolean;
}

export function getLevelBadgeVariant(
  level: string
): 'default' | 'secondary' | 'destructive' | 'outline' {
  switch (level) {
    case 'error':
      return 'destructive';
    case 'warn':
      return 'default';
    case 'info':
      return 'secondary';
    default:
      return 'outline';
  }
}

/** The entry count, as a lower bound when the server stopped counting. */
export function formatTotalEntriesLabel(data: LogsResultMeta | undefined): string {
  if (!data) {
    return '0';
  }
  if (data.totalIsExact) {
    return String(data.total);
  }
  return `at least ${data.total}`;
}

export function getPaginationState(data: LogsResultMeta | undefined, offset: number) {
  const totalPages = data?.totalIsExact ? Math.ceil(data.total / LOGS_PAGE_SIZE) : null;
  const hasPreviousPage = offset > 0;
  const hasNextPage = Boolean(data?.hasMore);
  return {
    currentPage: Math.floor(offset / LOGS_PAGE_SIZE) + 1,
    totalPages,
    hasPreviousPage,
    hasNextPage,
    showPagination: hasPreviousPage || hasNextPage || (totalPages != null && totalPages > 1),
  };
}

// Log contexts are JSON. Sort object keys at every depth, preserving array order.
function logIdentity(entry: {
  level: string;
  component: string;
  message: string;
  context?: unknown;
}) {
  return JSON.stringify(
    [entry.level, entry.component, entry.message, entry.context],
    (_, value: unknown) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        return value;
      }
      return Object.fromEntries(
        Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      );
    }
  );
}

/**
 * A row id for each entry that survives polling: its content, plus how many
 * identical entries come before it, so a newer entry at the top does not shift
 * the ids of the rows below and move an expanded row.
 */
export function logEntryRowIds(
  entries: ReadonlyArray<{
    timestamp: string;
    level: string;
    component: string;
    message: string;
    context?: unknown;
  }>
): string[] {
  const seen = new Map<string, number>();
  return entries.map((entry) => {
    const content = `${entry.timestamp}:${logIdentity(entry)}`;
    const occurrence = seen.get(content) ?? 0;
    seen.set(content, occurrence + 1);
    return `${content}#${occurrence}`;
  });
}

export function formatPageLabel(currentPage: number, totalPages: number | null): string {
  if (totalPages == null) {
    return `Page ${currentPage}`;
  }
  return `Page ${currentPage} of ${totalPages}`;
}

/** Group identical warnings/errors on the current page, including interleaved retries. */
export function groupLogEntries<
  T extends {
    timestamp: string;
    level: string;
    component: string;
    message: string;
    context: unknown;
  },
>(entries: readonly T[]) {
  const groups: { entry: T; occurrences: T[] }[] = [];
  const recent = new Map<string, T[]>();
  for (const entry of entries) {
    const repeatable = entry.level === 'error' || entry.level === 'warn';
    const key = repeatable ? logIdentity(entry) : null;
    const prior = key ? recent.get(key) : undefined;
    const last = prior?.at(-1);
    if (
      prior &&
      last &&
      Math.abs(Date.parse(last.timestamp) - Date.parse(entry.timestamp)) <= 60_000
    ) {
      prior.push(entry);
      continue;
    }
    const occurrences = [entry];
    groups.push({ entry, occurrences });
    if (key) {
      recent.set(key, occurrences);
    }
  }
  return groups;
}
