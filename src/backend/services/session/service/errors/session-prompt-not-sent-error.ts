/** A caller guard rejected the prompt before the provider received it. */
export class SessionPromptNotSentError extends Error {}

export class PromptGateError extends SessionPromptNotSentError {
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
