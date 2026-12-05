# Client data layer

The tRPC client, the QueryClient and the owners of cached tRPC resources; most
of this guide covers the workspace query cache (`workspace.listForProject` and
`workspace.get` and their reconciliation with the `/snapshots` stream). Modules
here may use `src/client/lib/` and the design system, but no feature, app
component, layout or `src/client/hooks/` hook
(`client-data-imports-no-app-layers` in `.dependency-cruiser.cjs`). Bare file
names are in this directory; other paths are from the repository root.

## Owns, and does not own

The workspace cache modules own the options, fetches and writes for those two
keys, the snapshot socket that feeds them (`use-project-snapshot-sync.ts`), the
commit hook that reconciles HTTP responses with accepted snapshots, live-list
departures and their detail resets, the optimistic archive overlay and the
projection of a snapshot entry into a list row or a detail. They do not own:

- The summary and snapshot contracts: `src/shared/workspace-summary.ts`,
  `src/shared/workspace-snapshot.ts`,
  `src/shared/workspace-projection-fields.ts`.
- What the server streams: the snapshot store
  ([guide](../../backend/services/workspace/service/snapshot/AGENTS.md)) and
  `src/backend/routers/websocket/snapshots.handler.ts`.
- The archive command and its route and board callers:
  `src/client/features/workspace/use-workspace-archive-command.ts`.

Other owners: the other `*-queries.ts`, `project-cache.ts`,
`agent-query-cache.ts`, `cli-health-cache.ts`, `use-cli-health-refresh.ts`,
`use-port-sharing.ts`, `optimistic-patch.ts`, `pending-workspace.ts`.

## Public surface

Everything goes through `workspace-queries.ts` or the hook readers that wrap it:

- Readers: `useProjectWorkspaceQuery` (`use-project-workspace-query.ts`,
  observer-only `staleTime`), `useWorkspaceDetailQuery`
  (`use-workspace-detail-query.ts`, observer-only `enabled`, `refetchInterval`
  and `staleTime`), `fetchWorkspaceDetail` and `ensureWorkspaceDetail`.
- Writers: `setProjectWorkspaceList` for optimistic rows, `seedWorkspaceDetail`
  for creation seeds, `mergeWorkspaceDetailSnapshot` for stream merges.
- Connection changes: `restartPendingProjectWorkspaceReads` restarts a project's
  list and owned detail reads that are in flight or have no data, and leaves
  cached data for the next baseline.
- Key operations: `resetWorkspaceDetail`, `invalidateWorkspaceDetail`,
  `cancelWorkspaceDetail`, `refetchActiveWorkspaceDetail`,
  `getCachedWorkspaceDetails`, `cancelProjectWorkspaceList`.
- Live stream reads: `getLiveWorkspaceSnapshot` and
  `subscribeLiveWorkspaceSnapshots`, read through `useLiveWorkspaceSnapshot`
  (`use-live-workspace-snapshot.ts`). Polls for state the stream also carries
  use them to poll less while the stream is live and to refetch when it reports
  a change: the run-script status stops polling while the script is idle, and
  the session list drops to the slow tier. The page-load PR sync skips its
  `workspace.get` refetch while the stream carries the workspace, since the
  synced PR facts arrive as deltas.

Other tRPC invalidation, cancellation and cache reads may stay as they are,
because they reuse the options already installed. Query options carry their key
for `useQuery`; never pass it to a raw QueryClient fetch or write.

## Invariants

- `createTrpcClient` streams query results within a batch, so a completed query
  never waits for a slow sibling, and keeps mutations on ordinary batching for
  response headers and cookies, directly and through the authenticated proxy.
  `trpc.integration.test.ts`.
- Only `workspace-queries.ts` and `workspace-cache-reconciler.ts` use tRPC's
  option, fetch and write helpers or `getQueryKey` for either procedure;
  `factory/query-owner` in `.oxlintrc.json` rejects any other use outside tests.
  `pnpm lint`, `lint-rules/rules/query-owner.test.ts`.
- Before the current connection's full baseline, HTTP owns list membership and
  live fields; after it, HTTP only hydrates metadata that snapshots omit and
  cannot restore removed rows or replace live fields.
  `workspace-cache-reconciler.test.ts`,
  `workspace-cache-reconciler.integration.test.tsx`.
- Each HTTP response is recognised once, at its first commit, so an explicit
  write of the same object keeps default sharing.
  `workspace-cache-reconciler.test.ts`.
- HTTP that began under a retired connection never commits.
  `workspace-cache-reconciler.test.ts`.
- A live stream entry is readable only while a connection with a full baseline
  is current, so a poll gated on it resumes while the socket is down.
  `workspace-cache-reconciler.test.ts`,
  `src/client/features/workspace/use-run-script-status.test.tsx`,
  `src/client/routes/projects/workspaces/use-workspace-sessions.test.tsx`.
- An archive's success is not undone by an overlapping archive's failure or by a
  later accepted base while the overlap is pending.
  `workspace-archive-operation.test.ts`,
  `src/client/features/workspace/use-workspace-archive-command.test.tsx`.
- A snapshot removal resets an existing detail once until a snapshot
  reintroduces the workspace, and a snapshot never creates a missing detail.
  `workspace-detail-snapshot-transitions.test.ts`,
  `workspace-detail-removal.integration.test.ts`.

An external proxy that buffers responses still holds streamed query results
until the whole batch finishes.

## Map

- `trpc.ts`: the tRPC client and its transport; `query-client.ts` and
  `query-options.ts`: the QueryClient defaults and named tiers.
- `workspace-queries.ts`: the only entry point (its header says why).
- `workspace-cache-reconciler.ts`: one reconciler per QueryClient and project,
  scoped to a connection; the `structuralSharing` commit hook for list and
  detail, HTTP provenance and the archive overlay.
- `workspace-detail-snapshot-transitions.ts`: per hook mount departure history
  and exact detail resets.
- `snapshot-to-workspace.ts`: snapshot entry to list row and detail.
- `src/client/lib/workspace-summary.ts`: optimistic list rows;
  `workspace-cache-helpers.ts`: creation seeds;
  `workspace-archive-operation.ts`: archive capture.

## Checks

`query-core-commit-contract.test.ts` pins the three React Query behaviours the
reconciler depends on: a function `structuralSharing` runs synchronously at the
success commit; a thrown `CancelledError({ revert: true })` commits nothing and
sets no error state; and the latest fetch or observer of a key installs the
options later refetches and writes use. A React Query upgrade that changes one
of them fails this test instead of silently disabling reconciliation.
