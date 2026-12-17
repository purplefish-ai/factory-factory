export const activePromptAttempts = new Set<string>();
export function isPromptAttemptActive(id: string) {
  return activePromptAttempts.has(id);
}
