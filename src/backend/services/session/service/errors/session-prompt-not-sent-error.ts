/** A caller guard rejected the prompt before the provider received it. */
export class SessionPromptNotSentError extends Error {}

export class PromptGateError extends SessionPromptNotSentError {
  // Only the transaction releasing this attempt can supply the new queue revisions.
  released?: readonly { messageId: string; revision: number; generation: string }[];

  constructor(
    readonly reason:
      | 'generation'
      | 'missing-attempt'
      | 'hold'
      | 'inactive-attempt'
      | 'runtime'
      | 'other-attempt'
  ) {
    super('Prompt delivery needs review.');
  }
}
