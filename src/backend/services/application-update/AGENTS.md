# Application update capsule

Release checks for the running installation. The update job and its IPC with the
CLI supervisor are in `src/backend/orchestration/application-update.service.ts`;
the admission gate the job closes is root infrastructure, and its rule for new
code is in the [services guide](../AGENTS.md). The legacy `checkFactoryUpdate`
procedure in `src/backend/trpc/admin.trpc.ts` uses its own checker,
`src/backend/lib/factory-update.ts`.

## Decisions

- [Update admission reopens only on the supervisor's word](../../../../docs/decisions/2026-11-13-update-admission-reopens-on-the-supervisor.md)
- [Provider runtimes update with Factory Factory](../../../../docs/decisions/2026-11-13-provider-runtimes-update-with-factory-factory.md)
