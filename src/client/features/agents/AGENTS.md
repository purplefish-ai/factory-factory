# Agents feature: the Automations page

- Which cached reads each write invalidates belongs to
  `src/client/data/agent-query-cache.ts`.
- The barrel's `EventRunItem` is a wrapper (`lazy-event-run-item.tsx`) that
  lazy-loads the run renderer, so event history stays out of the board's
  scheduling bundle.
