import type {
  PromptRow,
  TurnRow,
} from '@/backend/services/activity/resources/activity-ledger.accessor';
import type { HistoryMessage } from '@/shared/acp-protocol';
import {
  ACTIVITY_EXTRACTOR_VERSION,
  ACTIVITY_LABEL_CAP,
  ACTIVITY_PROMPT_TEXT_CAP,
  type ActivityOrigin,
} from '@/shared/activity-ledger';
import { commandSignatures, MAX_SIGNATURES_PER_TURN } from './command-signature';
import { classifyHistoryUserMessage } from './history-origin';

const SHELL_TOOL_NAMES =
  /^(bash|shell|execute|exec|exec_command|local_shell|shell_command|terminal)$/i;

export interface ReconstructionContext {
  sessionId: string;
  workspaceId: string;
  projectId: string;
  /** How the workspace was created; decides who wrote the session's first prompt. */
  creationSource: string;
  /** True for the workspace's first session, whose first human-looking prompt is its instruction. */
  firstSession: boolean;
  /** Messages before this instant are older than retention (or the last clear) and are skipped. */
  since: Date;
  /** Messages at or after this instant were recorded at the source and are not rebuilt. */
  before?: Date;
  /**
   * True only when a plain prompt in this session is certain to be the user's own words. When
   * false (automated workspaces), the text is not kept and the row says only that it is unattributed.
   */
  textCertain: boolean;
}

/** A turn whose prompt ids are resolved when its prompts are saved. */
export interface RebuiltTurn {
  promptRefs: Array<{ origin: string; sourceRef: string }>;
  row: Omit<TurnRow, 'promptIds'>;
}

export interface Reconstruction {
  prompts: PromptRow[];
  turns: RebuiltTurn[];
}

/** Who wrote a workspace's first instruction, from how the workspace was created. */
export function originOfInitialInstruction(creationSource: string): ActivityOrigin {
  switch (creationSource) {
    case 'CHILD_WORKSPACE':
      return 'CHILD_CONTEXT';
    case 'PERIODIC_TASK':
    case 'EVENT_AGENT':
      return 'AUTOMATION';
    default:
      return 'HUMAN';
  }
}

function shellCommand(message: Extract<HistoryMessage, { type: 'tool_use' }>): string | null {
  if (!(message.toolName && SHELL_TOOL_NAMES.test(message.toolName))) {
    return null;
  }
  const value = message.toolInput?.command ?? message.toolInput?.cmd;
  if (typeof value === 'string') {
    return value;
  }
  return Array.isArray(value) ? value.filter((p) => typeof p === 'string').join(' ') : null;
}

interface OpenTurn {
  startedAt: number;
  endedAt: number;
  promptRefs: Array<{ origin: string; sourceRef: string }>;
  signatures: string[];
}

/**
 * Rebuilds prompts and turns from provider history for a session whose ledger rows were never
 * recorded. Rows are marked reconstructed. Outcomes and approvals are unknown, so they stay empty;
 * a turn runs from its prompt to the last agent message before the next prompt. Assistant text
 * and tool results are read only to find where a turn ends and are never kept.
 */
export function reconstructFromHistory(
  history: readonly HistoryMessage[],
  context: ReconstructionContext
): Reconstruction {
  const prompts: PromptRow[] = [];
  const turns: OpenTurn[] = [];
  let current: OpenTurn | null = null;
  let initialPending = context.firstSession;
  const since = context.since.getTime();

  for (const message of history) {
    const at = Date.parse(message.timestamp);
    if (Number.isNaN(at) || (context.before && at >= context.before.getTime())) {
      continue;
    }
    // History older than the window still decides which prompt was the first instruction.
    const inWindow = at >= since;
    if (message.type === 'user') {
      const refs: OpenTurn['promptRefs'] = [];
      classifyHistoryUserMessage(message.content).forEach((segment, index) => {
        if (segment.origin === 'INJECTED') {
          return;
        }
        let origin: ActivityOrigin = segment.origin;
        if (segment.origin === 'HUMAN' && initialPending) {
          origin = originOfInitialInstruction(context.creationSource);
        }
        if (segment.origin === 'HUMAN') {
          initialPending = false;
        }
        if (!inWindow) {
          return;
        }
        const sourceRef = `history:${context.sessionId}:${at}:${index}`;
        // A plain prompt of unknown authorship (it may be another person's, or a tool's) is not
        // stored as the user's.
        const unattributed = origin === 'HUMAN' && !context.textCertain;
        if (unattributed) {
          origin = 'SYSTEM';
        }
        prompts.push({
          sessionId: context.sessionId,
          workspaceId: context.workspaceId,
          projectId: context.projectId,
          origin,
          sourceRef,
          text:
            origin === 'HUMAN'
              ? segment.text.slice(0, ACTIVITY_PROMPT_TEXT_CAP)
              : (unattributed
                  ? 'unattributed prompt'
                  : origin.toLowerCase().replace('_', ' ')
                ).slice(0, ACTIVITY_LABEL_CAP),
          reconstructed: true,
          createdAt: new Date(at),
        });
        refs.push({ origin, sourceRef });
      });
      if (refs.length > 0) {
        // Two turns of one session may not share a start time.
        const startedAt = Math.max(at, (current?.startedAt ?? 0) + 1);
        current = { startedAt, endedAt: startedAt, promptRefs: refs, signatures: [] };
        turns.push(current);
      }
      continue;
    }
    if (!(current && inWindow)) {
      continue;
    }
    current.endedAt = Math.max(current.endedAt, at);
    if (message.type === 'tool_use') {
      const command = shellCommand(message);
      if (command && current.signatures.length < MAX_SIGNATURES_PER_TURN) {
        current.signatures.push(...commandSignatures(command));
      }
    }
  }
  return { prompts, turns: turns.map((turn) => toRebuiltTurn(turn, context)) };
}

function toRebuiltTurn(turn: OpenTurn, context: ReconstructionContext): RebuiltTurn {
  return {
    promptRefs: turn.promptRefs,
    row: {
      sessionId: context.sessionId,
      workspaceId: context.workspaceId,
      projectId: context.projectId,
      startedAt: new Date(turn.startedAt),
      endedAt: new Date(turn.endedAt),
      outcome: null,
      interventions: [],
      commandSigs: turn.signatures.slice(0, MAX_SIGNATURES_PER_TURN),
      touchedDirs: [],
      extractorVersion: ACTIVITY_EXTRACTOR_VERSION,
      reconstructed: true,
    },
  };
}
