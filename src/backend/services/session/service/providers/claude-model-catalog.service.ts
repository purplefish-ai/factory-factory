import type { fetchClaudeModelCatalogFromAcp } from '@/backend/services/session/service/acp';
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
    let cache = this.profiles.get(accountId);
    if (!cache) {
      cache = new ModelCatalogCache({
        fetchModels: (signal, retainLifetime) =>
          this.dependencies.fetchModels(signal, retainLifetime, accountId),
      });
      this.profiles.set(accountId, cache);
    }
    return cache.getModels();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await Promise.all([...this.profiles.values()].map((cache) => cache.stop()));
  }
}
