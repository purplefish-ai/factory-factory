# Agents feature: the Automations page

- Which cached reads each write invalidates belongs to
  `src/client/data/agent-query-cache.ts`.
- The barrel exports `EventRunItem` lazily so event history stays out of the
  board's scheduling bundle.
