import { CaretDownIcon } from '@phosphor-icons/react/dist/csr/CaretDown';
import { CaretRightIcon } from '@phosphor-icons/react/dist/csr/CaretRight';
import { Fragment, useState } from 'react';
import { EmptyState } from '@/client/components/empty-state';
import { SectionLabel } from '@/client/components/section-label';
import { Timestamp } from '@/client/components/timestamp';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { getLevelBadgeVariant, logEntryRowIds, groupLogEntries } from './server-logs-presentation';

export interface ServerLogEntry {
  timestamp: string;
  level: string;
  component: string;
  message: string;
  context: unknown;
}

/** Log entries, newest first; select a row to show its raw JSON. */
export function ServerLogTable({ entries }: { entries: readonly ServerLogEntry[] }) {
  const [expandedRows, setExpandedRows] = useState<ReadonlySet<string>>(new Set());
  const groups = groupLogEntries(entries);
  const rowIds = logEntryRowIds(
    groups.map(({ entry, occurrences }) => occurrences.at(-1) ?? entry)
  );
  const toggleRow = (rowId: string) => {
    setExpandedRows((previous) => {
      const next = new Set(previous);
      if (next.has(rowId)) {
        next.delete(rowId);
      } else {
        next.add(rowId);
      }
      return next;
    });
  };

  return (
    <div className="overflow-hidden rounded-md border">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-[180px]">Timestamp</TableHead>
            <TableHead className="w-[80px]">Level</TableHead>
            <TableHead className="w-[160px]">Component</TableHead>
            <TableHead>Message</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {entries.length === 0 && (
            <TableRow>
              <TableCell colSpan={4}>
                <EmptyState
                  size="compact"
                  title="No log entries found"
                  description="Try a different search, log level, or time range."
                />
              </TableCell>
            </TableRow>
          )}
          {groups.map(({ entry, occurrences }, i) => {
            const rowId = rowIds[i] ?? String(i);
            const isExpanded = expandedRows.has(rowId);
            const fullEntry = {
              level: entry.level,
              timestamp: entry.timestamp,
              component: entry.component,
              message: entry.message,
              context: entry.context,
            };
            return (
              <Fragment key={rowId}>
                <TableRow
                  className="cursor-pointer hover:bg-muted/50"
                  onClick={() => toggleRow(rowId)}
                >
                  <TableCell className="font-mono text-xs text-muted-foreground whitespace-nowrap">
                    {/* The row toggles on click; this button gives keyboards the same toggle. */}
                    <button
                      type="button"
                      aria-expanded={isExpanded}
                      className="flex items-center gap-1 rounded-sm focus-ring"
                    >
                      {isExpanded ? (
                        <CaretDownIcon className="size-3.5 shrink-0" />
                      ) : (
                        <CaretRightIcon className="size-3.5 shrink-0" />
                      )}
                      <Timestamp
                        value={entry.timestamp}
                        format="datetime"
                        precision="second"
                        title={entry.timestamp}
                      />
                    </button>
                  </TableCell>
                  <TableCell>
                    <Badge variant={getLevelBadgeVariant(entry.level)}>{entry.level}</Badge>
                  </TableCell>
                  <TableCell className="font-mono text-xs">{entry.component}</TableCell>
                  <TableCell className="max-w-md truncate" title={entry.message}>
                    {occurrences.length > 1 && (
                      <Badge variant="outline" className="mr-2">
                        ×{occurrences.length}
                      </Badge>
                    )}
                    {entry.message}
                  </TableCell>
                </TableRow>
                {isExpanded && (
                  <TableRow>
                    <TableCell colSpan={4} className="bg-muted/30 p-4">
                      <div className="space-y-2">
                        <SectionLabel asChild>
                          <div>Raw JSON</div>
                        </SectionLabel>
                        <pre className="bg-background border rounded-md p-3 text-xs overflow-x-auto max-h-96 overflow-y-auto">
                          {JSON.stringify(
                            occurrences.length > 1 ? occurrences : fullEntry,
                            null,
                            2
                          )}
                        </pre>
                      </div>
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}
