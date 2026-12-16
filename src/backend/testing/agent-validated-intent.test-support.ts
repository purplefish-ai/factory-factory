/** The execution intent Enable persists; runtime gates require it for the current revision. */
export function validatedIntent(definitionRevision = 1) {
  return {
    version: 1 as const,
    definitionRevision,
    validatedAt: new Date().toISOString(),
    execution: {
      version: 1 as const,
      provider: 'CLAUDE' as const,
      model: 'claude-sonnet',
      requestedModel: 'sonnet',
      reasoningEffort: null,
      providerIntent: 'EXPLICIT' as const,
      modelIntent: 'EXPLICIT' as const,
      effortIntent: 'INHERITED' as const,
      effortNormalization: 'NONE' as const,
    },
  };
}
