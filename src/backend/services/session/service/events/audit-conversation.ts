import { isExitPlanModeRequest, isUserQuestionRequest } from '@/shared/pending-request-types';

/**
 * What a tool call is, for the audit. Questions, elicitations and plans are
 * conversation with the person, not actions: their text can hold a secret or a
 * token in a URL, or the person's own words, so none of it is reported.
 *
 * - `question`: the call is not reported at all.
 * - `plan`: the call is reported, with no input and no error text; the decision
 *   (or that it ended) is what matters, not the prose.
 */
export type ConversationKind = 'question' | 'plan';

const ELICITATION_TYPES = ['AskUserQuestion', 'FormElicitation', 'UrlElicitation'];

export function conversationKind(
  toolName: string | undefined,
  input: Record<string, unknown> | undefined
): ConversationKind | undefined {
  const name = toolName ?? '';
  if (typeof input?.type === 'string' && ELICITATION_TYPES.includes(input.type)) {
    return 'question';
  }
  if (isUserQuestionRequest({ toolName: name, input })) {
    return 'question';
  }
  return isExitPlanModeRequest({ toolName: name, input }) ? 'plan' : undefined;
}
