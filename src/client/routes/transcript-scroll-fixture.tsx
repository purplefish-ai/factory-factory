import { useRef, useState } from 'react';
import { TRPCProvider } from '@/client/data/providers';
import { ChatInput, ChatTranscript } from '@/client/features/chat';
import { WorkspacePanelProvider, useChatTranscriptPersistence } from '@/client/features/workspace';
import { ArchiveBody } from '@/client/features/workspace/closed-session-transcript-view';
import { TooltipProvider } from '@/components/ui/tooltip';
import { type GroupedMessageItem, isToolSequence } from '@/lib/chat-protocol';
import { parseClosedSessionReadTranscript } from '@/shared/acp-protocol/protocol/closed-session-transcript-schema';
import { TranscriptEngineFixture } from './transcript-engine-fixture';
import { TranscriptHistoryFixture } from './transcript-history-fixture';

function message(index: number): GroupedMessageItem {
  return {
    id: `m-${index}`,
    source: 'user',
    text: `Message ${index}. ${'Transcript output wraps naturally. '.repeat(8)}`,
    order: index,
    timestamp: '2026-10-30T00:00:00Z',
  };
}
function tools(count: number, id: string): GroupedMessageItem {
  return {
    type: 'tool_sequence',
    id,
    pairedCalls: Array.from({ length: count }, (_, i) => ({
      id: `call-${i}`,
      name: 'Read',
      input: { file_path: `file-${i}.ts` },
      status: 'success',
      result: { content: 'File output', isError: false },
    })),
  };
}

function TranscriptFixtureContent({ workspaceId }: { workspaceId: string }) {
  const nextToolGroup = useRef(0);
  const nextMessage = useRef(40);
  const [session, setSession] = useState<'A' | 'B'>('A');
  const [data, setData] = useState<Record<'A' | 'B', GroupedMessageItem[]>>(() => ({
    A: Array.from({ length: 40 }, (_, i) => message(i)),
    B: Array.from({ length: 20 }, (_, i) => message(i)),
  }));
  const [hidden, setHidden] = useState(false);
  const [ready, setReady] = useState(true);
  const [running, setRunning] = useState(false);
  const [longThinking, setLongThinking] = useState(false);
  const [showTasks, setShowTasks] = useState(false);
  const [height, setHeight] = useState(360);
  const [narrow, setNarrow] = useState(false);
  const [headerHeight, setHeaderHeight] = useState(24);
  const [draft, setDraft] = useState('');
  const historyMode = new URLSearchParams(location.search).get('history') === '1';
  const [historyBySession, setHistoryBySession] = useState<
    Record<'A' | 'B', { status: 'idle' | 'loading' | 'complete' | 'error'; requests: number }>
  >({
    A: { status: 'idle', requests: 0 },
    B: { status: 'idle', requests: 0 },
  });
  const { status: historyStatus, requests: historyRequests } = historyBySession[session];
  const setHistoryStatus = (status: typeof historyStatus) =>
    setHistoryBySession((previous) => ({
      ...previous,
      [session]: { ...previous[session], status },
    }));
  const setHistoryRequests = (updateRequests: (count: number) => number) =>
    setHistoryBySession((previous) => ({
      ...previous,
      [session]: { ...previous[session], requests: updateRequests(previous[session].requests) },
    }));
  const composer = new URLSearchParams(location.search).get('composer') === '1';
  const persistence = useChatTranscriptPersistence({ workspaceId, sessionId: session });
  const update = (change: (messages: GroupedMessageItem[]) => GroupedMessageItem[]) =>
    setData((previous) => ({ ...previous, [session]: change(previous[session]) }));
  return (
    <main className="bg-background text-foreground p-2">
      <div className="flex flex-wrap gap-2 pb-2">
        <button
          type="button"
          onClick={() => {
            const start = nextMessage.current;
            nextMessage.current += 100;
            update((items) => [
              ...items,
              ...Array.from({ length: 100 }, (_, i) => message(start + i)),
            ]);
          }}
        >
          Append burst
        </button>
        <button
          type="button"
          onClick={() => {
            const groupId = `tool-group-${nextToolGroup.current++}`;
            update((items) => {
              const last = items.at(-1);
              return last && isToolSequence(last)
                ? [...items.slice(0, -1), tools(last.pairedCalls.length + 100, last.id)]
                : [...items, tools(2, groupId)];
            });
          }}
        >
          Tool burst
        </button>
        <button
          type="button"
          onClick={() =>
            update((items) => [
              ...Array.from({ length: 10 }, (_, i) => message(-items.length - i - 1)),
              ...items,
            ])
          }
        >
          Prepend history
        </button>
        <button type="button" onClick={() => update((items) => items.slice(-40))}>
          Trim window
        </button>
        <button type="button" onClick={() => update((items) => items.slice(0, 2))}>
          Rewind
        </button>
        <button type="button" onClick={() => setHidden((value) => !value)}>
          Hide or show
        </button>
        <button type="button" onClick={() => setHeight((value) => (value === 360 ? 220 : 360))}>
          Resize viewport
        </button>
        <button type="button" onClick={() => setNarrow((value) => !value)}>
          Resize width
        </button>
        <button type="button" onClick={() => setSession((value) => (value === 'A' ? 'B' : 'A'))}>
          Switch session
        </button>
        <button type="button" onClick={() => setRunning((value) => !value)}>
          Toggle activity
        </button>
        <button type="button" onClick={() => setShowTasks((value) => !value)}>
          Toggle tasks
        </button>
        <button type="button" onClick={() => setReady((value) => !value)}>
          Toggle hydration
        </button>
        <button type="button" onClick={() => setHeaderHeight((value) => (value === 24 ? 240 : 24))}>
          Resize image header
        </button>
        <button type="button" onClick={() => setLongThinking((value) => !value)}>
          Change thinking
        </button>
        {historyMode && (
          <>
            <output>History requests: {historyRequests}</output>
            <button
              type="button"
              onClick={() => {
                update((items) => [
                  ...Array.from({ length: 100 }, (_, index) => message(index - 100)),
                  ...items,
                ]);
                setHistoryStatus('complete');
              }}
            >
              Resolve history page
            </button>
            <button type="button" onClick={() => setHistoryStatus('error')}>
              Fail history page
            </button>
          </>
        )}
        <output>Session {session}</output>
      </div>
      <div
        style={{ height, width: narrow ? '80%' : '100%', display: hidden ? 'none' : 'flex' }}
        className="flex-col"
      >
        <div className="flex-1 min-h-0">
          <ChatTranscript
            thinkingInFooter={new URLSearchParams(location.search).get('footer') === '1'}
            messages={data[session]}
            history={
              historyMode
                ? {
                    status: historyStatus,
                    error: 'History temporarily unavailable',
                    loadOlder: () => {
                      if (historyStatus === 'loading' || historyStatus === 'complete') {
                        return;
                      }
                      setHistoryStatus('loading');
                      setHistoryRequests((count) => count + 1);
                    },
                  }
                : undefined
            }
            running={running}
            acpPlan={
              showTasks
                ? {
                    updatedAt: '2026-10-30T00:00:00Z',
                    entries: Array.from({ length: 4 }, (_, index) => ({
                      content: `Task ${index + 1}: Verify the transcript follows measured task-list changes.`,
                      status: 'pending' as const,
                      priority: 'medium' as const,
                    })),
                  }
                : null
            }
            latestThinking={
              longThinking
                ? 'Inspecting output and checking the detailed implementation across the entire workspace. '.repeat(
                    8
                  )
                : 'Inspecting output'
            }
            startingSession={false}
            loadingSession={false}
            header={
              <div role="img" style={{ height: headerHeight }} aria-label="Measured image header" />
            }
            scroll={{
              identity: `${workspaceId}/main/${session}`,
              active: !hidden,
              ready: ready && persistence.ready,
              initialIntent: 'following',
              initialPosition: persistence.initialPosition,
              onPositionChange: persistence.onPositionChange,
            }}
          />
        </div>
        {composer && (
          <TRPCProvider>
            <TooltipProvider>
              <ChatInput onSend={() => undefined} value={draft} onChange={setDraft} />
            </TooltipProvider>
          </TRPCProvider>
        )}
      </div>
    </main>
  );
}

function ArchiveFixture({ length }: { length: number }) {
  const [data] = useState(() => {
    const messages = Array.from({ length }, (_, order) => {
      const turn = Math.floor(order / 3);
      const id = `call-${turn}`;
      const role = order % 3 === 1 ? 'user' : 'assistant';
      const block = [
        { type: 'tool_use', id, name: 'Read', input: { file_path: `src/${turn}.ts` } },
        { type: 'tool_result', tool_use_id: id, content: 'x'.repeat(512) },
        { type: 'text', text: `Read ${turn}. Next.` },
      ][order % 3];
      return {
        id: `row-${order}`,
        source: 'agent',
        timestamp: '2026-11-02T12:00:00Z',
        order,
        message: { type: role, message: { role, content: [block] } },
      };
    });
    const wire = JSON.stringify({ version: 1, metadata: { provider: 'CODEX' }, messages });
    performance.mark('archive-open');
    return parseClosedSessionReadTranscript(wire);
  });
  return (
    <div className="flex h-screen flex-col">
      <ArchiveBody sessionId="fixture" data={data} />
    </div>
  );
}

export default function TranscriptScrollFixture() {
  const [workspaceId, setWorkspaceId] = useState('fixture-W1');
  const archive = new URLSearchParams(location.search).get('archive');
  if (archive === '3000' || archive === '12000' || archive === '120') {
    return <ArchiveFixture length={Number(archive)} />;
  }
  if (new URLSearchParams(location.search).get('history-tools') === '1') {
    return <TranscriptHistoryFixture />;
  }
  if (new URLSearchParams(location.search).get('engine') === '1') {
    return <TranscriptEngineFixture />;
  }
  return (
    <>
      <button
        type="button"
        onClick={() =>
          setWorkspaceId((value) => (value === 'fixture-W1' ? 'fixture-W2' : 'fixture-W1'))
        }
      >
        Switch workspace
      </button>
      <WorkspacePanelProvider workspaceId={workspaceId}>
        <TranscriptFixtureContent workspaceId={workspaceId} />
      </WorkspacePanelProvider>
    </>
  );
}
