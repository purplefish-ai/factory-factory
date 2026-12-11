# Backend services

Domain code lives in capsules under `src/backend/services/`; to add one, follow
[add-service-capsule](../../../docs/recipes/add-service-capsule.md).

## Capsule boundaries

dependency-cruiser, `pnpm check:service-registry` and `pnpm check:ownership`
enforce the barrels, the dependencies declared in `registry.ts`, one owner per
Prisma model, one writer per side table and transport-neutral services; their
messages say what to change. The one barrel exception:
`src/backend/orchestration/data-backup/data-backup.service.ts` imports
`src/backend/services/settings/resources/data-backup.accessor.ts` directly.
Cross-capsule Prisma reads are not modelled in `registry.ts` yet, so no check
sees them.

## Operational contracts

- New code that starts agent work (sessions, messages, dispatch, workspace
  initialization or launch) runs it inside `applicationUpdateAdmission.run`
  (`application-update-admission.service.ts`), so an update waits for it.
- Application `gh` calls go through the [GitHub capsule](github/AGENTS.md) for
  the shared process budget.
- Reads on hot and polled paths leave out the blob columns (`initOutput`,
  `creationMetadata`, session `providerMetadata`, the PR `observation` and
  settings `cachedSlashCommands`); narrow any new read with `select` or `omit`,
  since the Prisma client sets no default
  ([why](../../../docs/decisions/2026-11-13-hot-reads-leave-out-blob-columns.md)).
