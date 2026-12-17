import { z } from 'zod';
import { type AgentMessage, isStreamEventMessage } from '@/lib/chat-protocol';
import { createDebugLogger, DEBUG_CHAT_WS } from '@/lib/debug';
import type { ChatAction } from './reducer';

const debug = createDebugLogger(DEBUG_CHAT_WS);
const ToolInputSchema = z.record(z.string(), z.unknown());

export interface ToolInputAccumulatorState {
  toolUseIdByIndex: Map<number, string>;
  inputJsonByToolUseId: Map<string, string>;
}

export function createToolInputAccumulatorState(): ToolInputAccumulatorState {
  return {
    toolUseIdByIndex: new Map(),
    inputJsonByToolUseId: new Map(),
  };
}

export function clearToolInputAccumulator(state: ToolInputAccumulatorState): void {
  state.toolUseIdByIndex.clear();
  state.inputJsonByToolUseId.clear();
}

/**
 * Preserve fragmented inputs from older streams. ACP tool starts already
 * carry their complete input and go through normal message handling.
 */
export function handleToolInputStreaming(
  message: AgentMessage,
  { current: state }: React.MutableRefObject<ToolInputAccumulatorState>
): ChatAction | null {
  if (!isStreamEventMessage(message)) {
    return null;
  }
  const { event } = message;
  switch (event.type) {
    case 'content_block_start': {
      const block = event.content_block;
      if (block.type === 'tool_use' && block.id) {
        state.toolUseIdByIndex.set(event.index, block.id);
        state.inputJsonByToolUseId.set(block.id, '');
        debug.log('Tool use started:', block.id, block.name);
      }
      return null;
    }
    case 'content_block_stop': {
      const id = state.toolUseIdByIndex.get(event.index);
      if (id) {
        state.toolUseIdByIndex.delete(event.index);
        state.inputJsonByToolUseId.delete(id);
      }
      return null;
    }
    case 'content_block_delta': {
      const { delta } = event;
      if (delta.type !== 'input_json_delta' || typeof delta.partial_json !== 'string') {
        return null;
      }
      const toolUseId = state.toolUseIdByIndex.get(event.index);
      if (!toolUseId) {
        return null;
      }
      const json = (state.inputJsonByToolUseId.get(toolUseId) ?? '') + delta.partial_json;
      state.inputJsonByToolUseId.set(toolUseId, json);
      try {
        const input = ToolInputSchema.parse(JSON.parse(json));
        debug.log('Tool input updated:', toolUseId, Object.keys(input));
        return { type: 'TOOL_INPUT_UPDATE', payload: { toolUseId, input } };
      } catch {
        // More fragments can still complete the object.
        return null;
      }
    }
    default:
      return null;
  }
}
