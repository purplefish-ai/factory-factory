import type { fetchClaudeModelCatalogFromAcp } from '@/backend/services/session/service/acp';
import { NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID } from '@/shared/claude-accounts';
import { ModelCatalogCache } from './model-catalog-cache';

type ClaudeModelCatalog = Awaited<ReturnType<typeof fetchClaudeModelCatalogFromAcp>>;

export class ClaudeModelCatalogService {
  private readonly profiles = new Map<string | undefined, ModelCatalogCache<ClaudeModelCatalog>>();
  private stopped = false;

  constructor(
    private readonly dependencies: {
      fetchModels(
        signal?: AbortSignal,
        retainLifetime?: (drained: Promise<void>) => void,
        accountId?: string
      ): Promise<ClaudeModelCatalog>;
    }
  ) {}

  async getModels(accountId?: string): Promise<ClaudeModelCatalog> {
    if (this.stopped) {
      throw new Error('Model catalog discovery stopped');
    }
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

  async stop(): Promise<void> {
    this.stopped = true;
    await Promise.all([...this.profiles.values()].map((cache) => cache.stop()));
  }
}
