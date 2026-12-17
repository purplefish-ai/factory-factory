import { ChatsCircleIcon } from '@phosphor-icons/react/dist/csr/ChatsCircle';
import { memo, useMemo } from 'react';
import { EmptyState } from '@/client/components/empty-state';
import { QueryState } from '@/client/components/query-state';
import { trpc } from '@/client/data/trpc';
import { ReadOnlyTranscript } from '@/client/features/chat';
import {
  type ClosedSessionReadTranscript,
  parseClosedSessionReadTranscript,
} from '@/shared/acp-protocol/protocol/closed-session-transcript-schema';
import { projectClosedSessionTranscriptRows } from './closed-session-transcript-items';

interface ClosedSessionTranscriptViewProps {
  sessionId: string;
}

export function ClosedSessionTranscriptView({ sessionId }: ClosedSessionTranscriptViewProps) {
  const transcriptQuery = trpc.closedSessions.getTranscriptJson.useQuery(
    { id: sessionId },
    { select: parseClosedSessionReadTranscript, structuralSharing: false }
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      <QueryState
        query={transcriptQuery}
        errorTitle="Couldn't load transcript"
        loadingMessage="Loading transcript…"
        className="h-full"
        notFound={
          <EmptyState
            icon={ChatsCircleIcon}
            title="Transcript not found"
            description="This session's history is no longer available."
            className="h-full"
          />
        }
        isEmpty={(data) => data.messages.length === 0}
        empty={
          <EmptyState
            icon={ChatsCircleIcon}
            title="No messages in this session"
            className="min-h-0 flex-1"
          />
        }
      >
        {(data) => <ArchiveBody key={sessionId} sessionId={sessionId} data={data} />}
      </QueryState>
    </div>
  );
}

export const ArchiveBody = memo(function ArchiveBody({
  sessionId,
  data,
}: ClosedSessionTranscriptViewProps & { data: ClosedSessionReadTranscript }) {
  const rows = useMemo(() => projectClosedSessionTranscriptRows(data.messages, data), [data]);
  return <ReadOnlyTranscript identity={sessionId} rows={rows} />;
});
