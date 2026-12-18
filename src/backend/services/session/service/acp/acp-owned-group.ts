import type { ChildProcess } from 'node:child_process';
export { stopOwnedProcessGroup as stopOwnedRuntimeGroup } from '@/backend/lib/owned-process-group';

/** The session service supplies durable ownership. ACP has no database dependency. */
export interface RuntimeOwnership {
  id: string;
  assertCurrent(): void;
  requiresExistingConversation(sessionId: string): Promise<boolean>;
  recordConversation?(sessionId: string, unusedProviderSessionId: string | null): Promise<void>;
  checkReplacement?(
    sessionId: string,
    providerSessionId: string
  ): Promise<{ reason: 'unused' | 'requested'; revision: number } | null>;
  preparePrompt(
    sessionId: string,
    runtimeId: string,
    steering: boolean,
    tracked?: boolean
  ): Promise<(attemptId?: string) => void>;
  ensureExclusive(sessionId: string): Promise<'available' | 'busy' | 'unverified'>;
  reserve(
    sessionId: string,
    incarnationId: string
  ): Promise<{
    register(child: ChildProcess): Promise<void>;
    release(): Promise<void>;
  }>;
}
