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

export function formatPageLabel(currentPage: number, totalPages: number | null): string {
  if (totalPages == null) {
    return `Page ${currentPage}`;
  }
  return `Page ${currentPage} of ${totalPages}`;
}
