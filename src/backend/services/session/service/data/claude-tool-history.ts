import { constants } from 'node:fs';
import { lstat, open, opendir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { readNonEmptyJsonlLines } from './session-history-jsonl-reader';

const THIRTY_TWO_MIB = 32 * 1024 * 1024;
const MAX_RECORDS = 2000;
const childFileName = /^agent-[\w-]+\.jsonl$/;
const sharedFields = {
  sessionId: z.string(),
  timestamp: z.iso.datetime({ offset: true }),
};
const entrySchema = z.discriminatedUnion('type', [
  z.object({
    ...sharedFields,
    type: z.literal('assistant'),
    cwd: z.string().optional(),
    message: z.object({ role: z.literal('assistant'), content: z.array(z.unknown()) }),
  }),
  z.object({
    ...sharedFields,
    type: z.literal('user'),
    message: z.object({ role: z.literal('user'), content: z.array(z.unknown()) }),
  }),
  z.object({ ...sharedFields, type: z.literal('pr-link'), prUrl: z.string().max(1024) }),
]);
const callSchema = z.object({
  type: z.literal('tool_use'),
  id: z.string().max(256),
  name: z.string(),
  input: z.record(z.string(), z.unknown()),
});
const resultSchema = z.object({
  type: z.literal('tool_result'),
  tool_use_id: z.string().max(256),
  is_error: z.boolean().default(false),
  content: z.unknown(),
});
const textBlocks = z.array(z.object({ type: z.literal('text'), text: z.string() }));

type SavedToolCall = {
  id: string;
  name: string;
  input: Record<string, unknown>;
  workingDir?: string;
  startedAt: Date;
  sequence: number;
};

export type ClaudeToolTranscript = {
  subagentId: string | null;
  tools: (SavedToolCall & { completedAt: Date; content: string; isError: boolean })[];
  references: { url: string; at: Date }[];
};

export type ClaudeToolHistory = { complete: boolean; transcripts: ClaudeToolTranscript[] };

export type ClaudeToolHistoryQuery = {
  providerSessionId: string;
  from: Date;
  to: Date;
  /** Shared across the request and decremented before every file read. */
  budget: { bytes: number; files: number };
  includeTool: (name: string, input: Record<string, unknown>) => boolean;
  signal: AbortSignal;
};

function readContent(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  return (
    textBlocks
      .safeParse(value)
      .data?.map((block) => block.text)
      .join('\n') ?? ''
  );
}

function readProviderEntry(line: string, providerSessionId: string) {
  if (
    !(line.includes('"tool_use"') || line.includes('"tool_result"') || line.includes('"pr-link"'))
  ) {
    return undefined;
  }
  try {
    const result = entrySchema.safeParse(JSON.parse(line));
    return result.data?.sessionId === providerSessionId ? result.data : undefined;
  } catch {
    return undefined;
  }
}

async function readTranscript(
  filePath: string,
  subagentId: string | null,
  query: ClaudeToolHistoryQuery
): Promise<{ transcript?: ClaudeToolTranscript; complete: boolean }> {
  const file = await lstat(filePath).catch(() => null);
  const { budget, signal } = query;
  if (
    !file?.isFile() ||
    budget.files < 1 ||
    file.size > Math.min(budget.bytes, THIRTY_TWO_MIB) ||
    signal.aborted
  ) {
    return { complete: false };
  }

  budget.files -= 1;
  budget.bytes -= file.size;
  const handle = await open(
    filePath,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)
  ).catch(() => null);
  if (!handle) {
    return { complete: false };
  }
  try {
    const opened = await handle.stat().catch(() => null);
    if (!opened?.isFile() || opened.ino !== file.ino || opened.dev !== file.dev) {
      return { complete: false };
    }
    return await readOpenTranscript(filePath, subagentId, query, handle, file.size);
  } finally {
    await handle.close();
  }
}

async function readOpenTranscript(
  filePath: string,
  subagentId: string | null,
  query: ClaudeToolHistoryQuery,
  handle: NonNullable<Awaited<ReturnType<typeof open>>>,
  size: number
) {
  const { signal } = query;
  const pending = new Map<string, SavedToolCall | null>();
  const completed = new Map<string, ClaudeToolTranscript['tools'][number]>();
  const references = new Map<string, Date>();
  let sequence = 0;
  let complete = true;
  if (size > 0) {
    await readNonEmptyJsonlLines({
      filePath,
      end: size - 1,
      file: handle,
      isCurrent: () => !signal.aborted && complete,
      onError: () => {
        complete = false;
      },
      onLine: (line) => {
        const entry = readProviderEntry(line, query.providerSessionId);
        if (!entry) {
          return;
        }
        const at = new Date(entry.timestamp);
        if (at < query.from || at > query.to) {
          return;
        }
        if (entry.type === 'pr-link') {
          references.set(entry.prUrl, references.get(entry.prUrl) ?? at);
        } else if (entry.type === 'assistant') {
          for (const block of entry.message.content) {
            const call = callSchema.safeParse(block).data;
            if (!call) {
              continue;
            }
            sequence += 1;
            if (pending.has(call.id)) {
              pending.set(call.id, null);
              completed.delete(call.id);
            } else if (query.includeTool(call.name, call.input)) {
              pending.set(call.id, {
                id: call.id,
                name: call.name,
                input: call.input,
                workingDir: entry.cwd,
                startedAt: at,
                sequence,
              });
            }
          }
        } else {
          for (const block of entry.message.content) {
            const result = resultSchema.safeParse(block).data;
            const call = result && pending.get(result.tool_use_id);
            if (!result || !call || at < call.startedAt) {
              continue;
            }
            if (completed.has(call.id)) {
              completed.delete(call.id);
              pending.set(call.id, null);
            } else {
              completed.set(call.id, {
                ...call,
                completedAt: at,
                content: readContent(result.content),
                isError: result.is_error,
              });
            }
          }
        }
        if (pending.size + references.size > MAX_RECORDS) {
          complete = false;
        }
      },
    });
  }

  const readComplete = complete && !signal.aborted;
  return {
    complete: readComplete,
    transcript: {
      subagentId,
      // Later records can disqualify an earlier matched pair. Keep references
      // from partial reads review-only and withhold the file's tool results.
      tools: readComplete ? [...completed.values()].sort((a, b) => a.sequence - b.sequence) : [],
      references: Array.from(references, ([url, at]) => ({ url, at })),
    },
  };
}

/** The parent and its native Claude children use separate JSONL files and tool ID namespaces. */
export async function readClaudeToolHistory(
  parentFile: string,
  query: ClaudeToolHistoryQuery
): Promise<ClaudeToolHistory> {
  if (!(await lstat(dirname(parentFile)).catch(() => null))?.isDirectory()) {
    return { complete: false, transcripts: [] };
  }
  const { transcript, complete } = await readTranscript(parentFile, null, query);
  if (!transcript) {
    return { complete: false, transcripts: [] };
  }
  const transcripts = [transcript];
  const childDir = join(dirname(parentFile), query.providerSessionId, 'subagents');
  let allComplete = complete;
  try {
    if (!(await lstat(dirname(childDir))).isDirectory() || !(await lstat(childDir)).isDirectory()) {
      return { complete: false, transcripts };
    }
    const dir = await opendir(childDir);
    let inspected = 0;
    for await (const entry of dir) {
      if (++inspected > 1024 || query.signal.aborted || query.budget.files < 1) {
        return { complete: false, transcripts };
      }
      if (!childFileName.test(entry.name)) {
        continue;
      }
      const child = await readTranscript(
        join(childDir, entry.name),
        basename(entry.name, '.jsonl'),
        query
      );
      allComplete &&= child.complete;
      if (child.transcript) {
        transcripts.push(child.transcript);
      }
    }
  } catch (error) {
    allComplete &&=
      typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
  }
  return { complete: allComplete, transcripts };
}
