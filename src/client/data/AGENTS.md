# Client data layer

Reads and writes of `workspace.get` and `workspace.listForProject` go through
`workspace-queries.ts`, so every read installs the snapshot reconciler; its
header says why.

- A poll for state the `/snapshots` stream also carries reads the live snapshot
  (`use-live-workspace-snapshot.ts`): it polls less while the stream is live and
  refetches when the stream reports a change. The run-script status and the
  session list do this, and the page-load PR sync skips its `workspace.get`
  refetch while the stream carries the workspace.
- `createTrpcClient` streams query results within a batch but keeps mutations on
  ordinary batching, because response headers and cookies need it.
- An external proxy that buffers responses still holds streamed query results
  until the whole batch finishes.
