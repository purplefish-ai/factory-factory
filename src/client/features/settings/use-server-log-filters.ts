import { useEffect, useReducer, useState } from 'react';
import { useDebouncedValue } from '@/client/hooks/use-debounced-value';
import {
  initialLogFilters,
  isRelativeTimeRange,
  LogLevelFilterSchema,
  LogTimeRangeSchema,
  logFiltersReducer,
  logsQueryInput,
  toMinute,
} from './server-log-filters';

const SEARCH_DEBOUNCE_MS = 300;
/** How often a relative range checks whether its minute has moved on. */
const RELATIVE_TICK_MS = 10_000;

/**
 * The server logs page's filters: the search box text, the applied filters
 * and page from `logFiltersReducer`, and the `admin.getLogs` input they make.
 */
export function useServerLogFilters() {
  const [searchInput, setSearchInput] = useState('');
  const debouncedSearch = useDebouncedValue(searchInput, SEARCH_DEBOUNCE_MS);
  const [filters, dispatch] = useReducer(logFiltersReducer, undefined, () =>
    initialLogFilters(toMinute(Date.now()))
  );
  // Each settled search starts from the first page.
  if (filters.search !== debouncedSearch) {
    dispatch({ type: 'search', search: debouncedSearch });
  }

  // Advance relative windows even when polling returns structurally identical data.
  // Minute precision keeps ordinary renders from creating new query keys.
  const { timeRange } = filters;
  useEffect(() => {
    if (!isRelativeTimeRange(timeRange)) {
      return;
    }
    const timer = setInterval(
      () => dispatch({ type: 'tick', minute: toMinute(Date.now()) }),
      RELATIVE_TICK_MS
    );
    return () => clearInterval(timer);
  }, [timeRange]);

  return {
    searchInput,
    setSearchInput,
    filters,
    queryInput: logsQueryInput(filters),
    /** Ignores a value the level select does not offer. */
    setLevel: (value: string) => {
      const level = LogLevelFilterSchema.safeParse(value);
      if (level.success) {
        dispatch({ type: 'level', level: level.data });
      }
    },
    /** Ignores a value the time range select does not offer. */
    setTimeRange: (value: string) => {
      const range = LogTimeRangeSchema.safeParse(value);
      if (range.success) {
        dispatch({ type: 'timeRange', timeRange: range.data, minute: toMinute(Date.now()) });
      }
    },
    setSinceDate: (date: Date | undefined) => dispatch({ type: 'sinceDate', date }),
    setUntilDate: (date: Date | undefined) => dispatch({ type: 'untilDate', date }),
    clearDates: () => dispatch({ type: 'clearDates' }),
    previousPage: () => dispatch({ type: 'previousPage' }),
    nextPage: () => dispatch({ type: 'nextPage' }),
  };
}
