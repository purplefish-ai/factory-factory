# Session configuration module

- `../acp/` applies the startup model before a runtime is returned and owns the
  readiness barrier. `../lifecycle/session-startup-config-failure.ts` stops a
  runtime whose startup configuration failed, and
  `../data/session.repository.ts` holds the write that compares launch intent.
- The mapping from a saved permission preset to a native access mode is
  `src/shared/session-launch.ts`, which the launcher shares.
