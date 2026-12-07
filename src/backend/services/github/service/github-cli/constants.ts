import { createConcurrencyLimit } from '@/backend/lib/concurrency-limit';

/** Max concurrent gh CLI processes system-wide. */
export const GH_CONCURRENCY = 5;

/**
 * Shared across every module that shells out to `gh`, so the system-wide
 * process cap in `GH_CONCURRENCY` is actually enforced rather than each
 * caller getting its own independent pool.
 */
export const ghExecLimit = createConcurrencyLimit(GH_CONCURRENCY);

export const GH_TIMEOUT_MS = Object.freeze({
  healthVersion: 5000,
  healthAuth: 10_000,
  userLookup: 10_000,
  repositoryLookup: 15_000,
  repositoryCreate: 120_000, // creates the repository, then pushes the initial commit
  default: 30_000,
  reviewDetails: 10_000,
  diff: 60_000,
} as const);

export const GH_MAX_BUFFER_BYTES = Object.freeze({
  agentSources: 10 * 1024 * 1024, // Bounded paginated repository label discovery
  diff: 10 * 1024 * 1024, // 10MB buffer for large diffs
  reviews: 10 * 1024 * 1024, // 10MB buffer for paginated reviews
  reviewComments: 10 * 1024 * 1024, // 10MB buffer for paginated review comments
  fullPRDetails: 10 * 1024 * 1024, // 10MB buffer for paginated PR metadata
} as const);
