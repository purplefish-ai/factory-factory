import { DownloadIcon } from '@phosphor-icons/react/dist/csr/Download';
import { MagnifyingGlassIcon } from '@phosphor-icons/react/dist/csr/MagnifyingGlass';
import { XIcon } from '@phosphor-icons/react/dist/csr/X';
import { keepPreviousData } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { QueryState } from '@/client/components/query-state';
import { SectionLabel } from '@/client/components/section-label';
import { SettingsSection } from '@/client/components/settings-section';
import { POLL_INTERVAL_MS } from '@/client/data/query-options';
import { trpc } from '@/client/data/trpc';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import {
  EARLIEST_LOG_DAY,
  isLogDayInRange,
  LOG_LEVEL_OPTIONS,
  LOG_TIME_RANGE_OPTIONS,
  parseDateInputValue,
  toDateInputValue,
} from './server-log-filters';
import { ServerLogTable } from './server-log-table';
import {
  formatPageLabel,
  formatTotalEntriesLabel,
  getPaginationState,
} from './server-logs-presentation';
import { SettingsPageLayout } from './settings-page-layout';
import { useDownloadServerLog } from './use-download-server-log';
import { useServerLogFilters } from './use-server-log-filters';

/**
 * One end of the custom range: a native date input, which brings the
 * platform's picker and keyboard entry. The picker offers 1970 to today. Only
 * a complete day in that range, or clearing the input, changes the filter:
 * - A day outside the range, including each year on the way to a four-digit
 *   one (0002, 0020, 0202), stays in the input, marked invalid.
 * - An unfinished entry (a segment still blank, which the input reports as an
 *   empty value with `badInput`) keeps the day already applied, and goes back
 *   to showing it when focus leaves.
 *
 * The input is uncontrolled: it starts at the applied day and nothing else
 * sets the filter while it is mounted (Clear unmounts it). It listens to
 * `input` rather than React's `onChange`, which skips an event whose value is
 * unchanged, such as the last segment of an unfinished entry being cleared.
 */
function DateField({
  date,
  onSelect,
  label,
}: {
  date: Date | undefined;
  onSelect: (date: Date | undefined) => void;
  label: string;
}) {
  const id = useId();
  const [outOfRange, setOutOfRange] = useState(false);
  return (
    <div className="flex flex-col gap-1">
      <SectionLabel asChild>
        <label htmlFor={id}>{label}</label>
      </SectionLabel>
      <Input
        id={id}
        type="date"
        min={toDateInputValue(EARLIEST_LOG_DAY)}
        max={toDateInputValue(new Date())}
        defaultValue={date ? toDateInputValue(date) : ''}
        aria-invalid={outOfRange}
        onInput={(event) => {
          const { value, validity } = event.currentTarget;
          const next = parseDateInputValue(value);
          const unfinished = value === '' && validity.badInput;
          const outside = next !== undefined && !isLogDayInRange(next, new Date());
          setOutOfRange(outside);
          if (!(unfinished || outside) && next?.getTime() !== date?.getTime()) {
            onSelect(next);
          }
        }}
        onBlur={(event) => {
          const input = event.currentTarget;
          if (input.validity.badInput) {
            // An entry left unfinished goes back to the day still applied.
            input.value = date ? toDateInputValue(date) : '';
          } else if (input.value === '' && date) {
            // Blanking the last segments of an unfinished entry fires no
            // `input` event, so an input left empty clears its bound here.
            onSelect(undefined);
          }
        }}
        className={cn('w-full sm:w-[160px]', !date && 'text-muted-foreground')}
      />
    </div>
  );
}

/** The server logs page: search, level and time filters over the structured server log. */
export function ServerLogsPage() {
  const logFilters = useServerLogFilters();
  const { filters } = logFilters;
  const logsQuery = trpc.admin.getLogs.useQuery(logFilters.queryInput, {
    refetchInterval: POLL_INTERVAL_MS.activity,
    placeholderData: keepPreviousData,
  });
  const { data } = logsQuery;
  const downloadLog = useDownloadServerLog();
  const pagination = getPaginationState(data, filters.offset);

  return (
    <SettingsPageLayout>
      <SettingsSection
        title="Server logs"
        description="Search and inspect structured server activity."
        action={
          <Button
            variant="outline"
            size="sm"
            onClick={() => downloadLog.mutate()}
            pending={downloadLog.isPending}
            pendingLabel="Downloading…"
          >
            <DownloadIcon />
            Download log file
          </Button>
        }
      >
        {data?.filePath && (
          // Below the header, where a long path has the card's full width.
          <p className="break-all font-mono text-xs text-muted-foreground">{data.filePath}</p>
        )}
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
          <div className="relative w-full sm:min-w-[200px] sm:max-w-sm sm:flex-1">
            <MagnifyingGlassIcon className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
            <Input
              aria-label="Search logs"
              placeholder="Search messages or components…"
              value={logFilters.searchInput}
              onChange={(e) => logFilters.setSearchInput(e.target.value)}
              className="pl-9"
            />
          </div>
          <Select value={filters.level} onValueChange={logFilters.setLevel}>
            <SelectTrigger aria-label="Log level" className="w-full sm:w-[130px]">
              <SelectValue placeholder="Level" />
            </SelectTrigger>
            <SelectContent>
              {LOG_LEVEL_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={filters.timeRange} onValueChange={logFilters.setTimeRange}>
            <SelectTrigger aria-label="Time range" className="w-full sm:w-[150px]">
              <SelectValue placeholder="Time range" />
            </SelectTrigger>
            <SelectContent>
              {LOG_TIME_RANGE_OPTIONS.map((option) => (
                <SelectItem key={option.value} value={option.value}>
                  {option.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {filters.timeRange === 'custom' && (
          <div className="rounded-lg border border-dashed bg-muted/30 px-3 py-3 sm:px-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-end sm:gap-3">
              <div className="w-full sm:w-auto">
                <DateField
                  date={filters.sinceDate}
                  onSelect={logFilters.setSinceDate}
                  label="From"
                />
              </div>
              <div className="hidden h-9 items-center sm:flex">
                <span className="text-muted-foreground text-sm">&ndash;</span>
              </div>
              <div className="w-full sm:w-auto">
                <DateField date={filters.untilDate} onSelect={logFilters.setUntilDate} label="To" />
              </div>
              {(filters.sinceDate || filters.untilDate) && (
                <div className="flex h-9 items-center">
                  <Button variant="ghost" size="sm" onClick={logFilters.clearDates}>
                    <XIcon />
                    Clear
                  </Button>
                </div>
              )}
            </div>
          </div>
        )}

        <QueryState
          query={logsQuery}
          errorTitle="Couldn't load logs"
          loadingMessage="Loading logs…"
          size="compact"
        >
          {(logs) => (
            <>
              <div className="text-sm text-muted-foreground">
                {formatTotalEntriesLabel(logs)} entries
                {filters.search && ' matching search'}
                {filters.level !== 'all' && ` (${filters.level})`}
              </div>

              <ServerLogTable entries={logs.entries} />

              {pagination.showPagination && (
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!pagination.hasPreviousPage}
                    onClick={logFilters.previousPage}
                    className="w-full sm:w-auto"
                  >
                    Previous
                  </Button>
                  <span className="text-sm text-muted-foreground">
                    {formatPageLabel(pagination.currentPage, pagination.totalPages)}
                  </span>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!pagination.hasNextPage}
                    onClick={logFilters.nextPage}
                    className="w-full sm:w-auto"
                  >
                    Next
                  </Button>
                </div>
              )}
            </>
          )}
        </QueryState>
      </SettingsSection>
    </SettingsPageLayout>
  );
}
