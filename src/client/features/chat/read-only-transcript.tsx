import { memo, useCallback, useMemo, useState } from 'react';
import { OutputBlock } from '@/client/components/output-block';
import { useFollowOutput } from '@/client/hooks/use-follow-output';
import { Button } from '@/components/ui/button';
import { ScrollArea } from '@/components/ui/scroll-area';
import type { GroupedMessageItem } from '@/lib/chat-protocol';
import { GroupedMessageItemRenderer } from './agent-activity';
import { MeasuredTranscriptRows } from './measured-transcript-rows';
import { useTranscriptScroll } from './use-transcript-scroll';

type Row = {
  key: string;
  item: { kind: 'rich'; value: GroupedMessageItem } | { kind: 'fallback'; value: unknown };
};
type Props = { identity: string; rows: Row[] };
type Expansion = Map<string, boolean>;

// Keep disclosure state beyond a virtual row's lifetime, scoped to the
// occurrence (legacy archives can repeat IDs). Only the toggled row updates.
const ArchiveRow = memo(function ArchiveRow({ row, expanded }: { row: Row; expanded: Expansion }) {
  const [revision, setRevision] = useState(0);
  const get = useCallback(
    (key: string, fallback: boolean) => expanded.get(JSON.stringify([row.key, key])) ?? fallback,
    [expanded, row.key]
  );
  const set = useCallback(
    (key: string, open: boolean) => {
      expanded.set(JSON.stringify([row.key, key]), open);
      setRevision((n) => n + 1);
    },
    [expanded, row.key]
  );
  return row.item.kind === 'rich' ? (
    <GroupedMessageItemRenderer
      item={row.item.value}
      getToolExpansionState={get}
      setToolExpansionState={set}
      toolExpansionToken={String(revision)}
    />
  ) : (
    <section aria-label="Archived message JSON">
      <div className="text-xs text-muted-foreground">Archived message JSON</div>
      <OutputBlock wrap>{JSON.stringify(row.item.value, null, 2)}</OutputBlock>
    </section>
  );
});

function WindowedArchive({ identity, rows, expanded }: Props & { expanded: Expansion }) {
  const [viewport, setViewport] = useState<HTMLDivElement | null>(null);
  const keys = useMemo(() => rows.map((row) => row.key), [rows]);
  const { engine, totalSize, initialPositionResolved } = useTranscriptScroll(viewport, keys, {
    identity,
    active: true,
    ready: true,
    initialIntent: 'following',
    initialPosition: null,
  });
  return (
    <ScrollArea
      className="min-h-0 flex-1"
      viewportRef={setViewport}
      viewportProps={{
        role: 'region',
        'aria-label': 'Archived conversation',
        tabIndex: 0,
        style: { overflowAnchor: 'none' },
      }}
    >
      <MeasuredTranscriptRows
        engine={engine}
        totalSize={totalSize}
        positioningInitialRows={!initialPositionResolved}
        content={(index) => {
          const row = rows[index];
          return row && <ArchiveRow row={row} expanded={expanded} />;
        }}
      />
    </ScrollArea>
  );
}

export function ReadOnlyTranscript({ identity, rows }: Props) {
  const [expanded] = useState<Expansion>(() => new Map());
  const [all, setAll] = useState(false);
  const followOutputRef = useFollowOutput();
  const large = rows.length > 60;
  return (
    <>
      {large && (
        <div className="flex justify-end px-2 py-1">
          <Button size="sm" variant="ghost" onClick={() => setAll((value) => !value)}>
            {all ? 'Return to latest' : 'Show all for Find and copy'}
          </Button>
        </div>
      )}
      {large && !all ? (
        <WindowedArchive identity={identity} rows={rows} expanded={expanded} />
      ) : (
        <ScrollArea viewportRef={followOutputRef} className="min-h-0 flex-1">
          <div className="p-4 space-y-4">
            {rows.map((row) => (
              <ArchiveRow key={row.key} row={row} expanded={expanded} />
            ))}
          </div>
        </ScrollArea>
      )}
    </>
  );
}
