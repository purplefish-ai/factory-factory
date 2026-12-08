import type { fetchClaudeModelCatalogFromAcp } from '@/backend/services/session/service/acp';
import { withTimeout } from '@/backend/services/session/service/acp/acp-runtime-spawn';
import { NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID } from '@/shared/claude-accounts';
import { ModelCatalogCache } from './model-catalog-cache';

type ClaudeModelCatalog = Awaited<ReturnType<typeof fetchClaudeModelCatalogFromAcp>>;

export class ClaudeModelCatalogService {
  private readonly profiles = new Map<string | undefined, ModelCatalogCache<ClaudeModelCatalog>>();
  private readonly cancellation = new AbortController();
  private readonly profileProbes = new Set<Promise<ClaudeModelCatalog>>();

  constructor(
    private readonly dependencies: {
      fetchProfileModels: typeof fetchClaudeModelCatalogFromAcp;
      fetchModels(
        signal?: AbortSignal,
        retainLifetime?: (drained: Promise<void>) => void,
        accountId?: string
      ): Promise<ClaudeModelCatalog>;
    }
  ) {}

  async getModels(accountId?: string): Promise<ClaudeModelCatalog> {
    this.cancellation.signal.throwIfAborted();
    const key = accountId === NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID ? undefined : accountId;
    let cache = this.profiles.get(key);
    if (!cache) {
      cache = new ModelCatalogCache({
        fetchModels: (signal, retainLifetime) =>
          this.dependencies.fetchModels(signal, retainLifetime, key),
      });
      this.profiles.set(key, cache);
    }
    return cache.getModels();
  }

  // Auto already holds an account-probe slot and a verified environment.
  // It must not join display discovery that can wait on a second identity probe.
  async probeModels(env: NodeJS.ProcessEnv): Promise<ClaudeModelCatalog> {
    const { signal } = this.cancellation;
    signal.throwIfAborted();
    const drains: Promise<void>[] = [];
    const operation = this.dependencies.fetchProfileModels(
      signal,
      (drain) => drains.push(drain),
      env
    );
    const lifetime = (async () => {
      try {
        return await operation;
      } finally {
        await Promise.all(drains);
      }
    })();
    this.profileProbes.add(lifetime);
    try {
      return await lifetime;
    } finally {
      this.profileProbes.delete(lifetime);
    }
  }

  async stop(): Promise<void> {
    this.cancellation.abort(new Error('Model catalog discovery stopped'));
    await withTimeout({
      promise: Promise.all([
        ...[...this.profiles.values()].map((cache) => cache.stop()),
        Promise.allSettled(this.profileProbes),
      ]),
      timeoutMs: 7000,
      description: 'Claude model catalog shutdown',
    });
  }
}
