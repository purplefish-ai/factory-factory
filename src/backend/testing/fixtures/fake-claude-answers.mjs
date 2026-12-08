// Answers the fake Claude CLI (fake-claude-cli.mjs) computes from a request alone: structured
// output for a JSON schema, the context usage and the plan usage. Whoever installs the fake
// copies this file beside it.

/**
 * A schema-shaped value: the application's disposable inference asks for one. Strings start with
 * `subject`, the first word of the conversation, so a workspace keeps its distinguishing word
 * when its metadata renames it ("Clauderobin says hello" becomes `Clauderobin title`).
 */
export function sampleFor(schema, subject, key = 'value') {
  if (!schema || typeof schema !== 'object') {
    return null;
  }
  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    return schema.enum[0];
  }
  if (Array.isArray(schema.anyOf) && schema.anyOf.length > 0) {
    return sampleFor(schema.anyOf[0], subject, key);
  }
  switch (schema.type) {
    case 'object':
      return Object.fromEntries(
        Object.entries(schema.properties ?? {}).map(([name, value]) => [
          name,
          sampleFor(value, subject, name),
        ])
      );
    case 'array':
      return [];
    case 'boolean':
      return false;
    case 'number':
    case 'integer':
      return schema.minimum ?? 0;
    case 'string': {
      const words = key.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase();
      const text = schema.pattern
        ? `${subject.toLowerCase().replace(/[^a-z0-9]/g, '') || 'sandbox'}-${words.replace(/\s+/g, '-')}`
        : `${subject} ${words}`;
      // A cut can end at a separator ("<47 letters>-branch" cut at 48 ends in a hyphen), which the
      // branch pattern rejects: the application would then keep the workspace's name.
      return text.slice(0, schema.maxLength ?? text.length).replace(/[-\s]+$/, '');
    }
    default:
      return null;
  }
}

/** The first word of the prompt, or of its `objective` when it is the metadata input (JSON). */
export function subjectOf(text) {
  let source = text;
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed?.objective === 'string') {
      source = parsed.objective;
    }
  } catch {
    // Not JSON: the prompt itself.
  }
  return /[\p{L}\p{N}]+/u.exec(source)?.[0] ?? 'Sandbox';
}

/** get_context_usage: zero categories and counts, as the recording scrubs them, a 200k window. */
export const contextUsage = ({ model, commandCount }) => ({
  categories: [],
  totalTokens: 0,
  maxTokens: 200_000,
  rawMaxTokens: 200_000,
  autocompactSource: 'default',
  percentage: 0,
  gridRows: [],
  model,
  memoryFiles: [],
  mcpTools: [],
  mcpInstructions: [],
  agents: [],
  slashCommands: { totalCommands: commandCount, includedCommands: 0, tokens: 0 },
  skills: { totalSkills: 0, includedSkills: 0, tokens: 0, skillFrontmatter: [] },
  isAutoCompactEnabled: false,
  messageBreakdown: {
    toolCallTokens: 0,
    toolResultTokens: 0,
    attachmentTokens: 0,
    assistantMessageTokens: 0,
    userMessageTokens: 0,
    redirectedContextTokens: 0,
    unattributedTokens: 0,
    toolCallsByType: [],
    attachmentsByType: [],
  },
  apiUsage: null,
});

/** get_usage: the shape the application's provider-usage-normalizer.ts reads, 12% and 34% used. */
export const planUsage = ([fiveHour, weekly] = [12, 34]) => {
  const inDays = (days) => new Date(Date.now() + days * 86_400_000).toISOString();
  return {
    rate_limits_available: true,
    rate_limits: {
      five_hour: { utilization: fiveHour, resets_at: inDays(0.2) },
      seven_day: { utilization: weekly, resets_at: inDays(3) },
    },
  };
};
