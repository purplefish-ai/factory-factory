import {
  type SubagentsChangedParams,
  subagentsChangedParamsSchema,
} from '@/shared/acp-protocol/subagents';
import { defineBrowserEvent } from './browser-events';

export type SubagentChangeDetail = SubagentsChangedParams;

/** A provider subagent of a session was created, updated or completed. */
const subagentChangeEvents = defineBrowserEvent(
  'factoryfactory:subagents-changed',
  subagentsChangedParamsSchema
);

export function dispatchSubagentChange(detail: SubagentChangeDetail): void {
  subagentChangeEvents.dispatch(detail);
}

export function subscribeToSubagentChanges(
  listener: (detail: SubagentChangeDetail) => void
): () => void {
  return subagentChangeEvents.subscribe(listener);
}
