# Backend process

The files in this directory own composition, startup order, the one teardown
plan both shutdown paths run, and fatal-error handling. A job owns its own `run`
and what it does when its signal aborts.

## Recurring work

- Register a loop that reads the database, sessions or the network with
  `jobRunner` (`src/backend/services/job-runner.service.ts`), not `setInterval`;
  follow [add-background-job](../../docs/recipes/add-background-job.md).
- A new job adds a `ShutdownJob` entry, or a step, in `application-shutdown.ts`,
  and is named in the `after` of each step that tears down what it uses. No
  check catches a job left out of the plan.

## Shutdown and startup

The step order is pinned by tests; read the comments in `createShutdownPlan`
before moving one. Why:
[shutdown is one plan](../../docs/decisions/2026-11-13-shutdown-is-one-plan-with-concurrent-job-drains.md).
`load-env.ts` stays the first import of `index.ts` and `db.ts`, so configuration
sees `.env`.
