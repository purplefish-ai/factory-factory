# Session selection feature

- The server checks explicit access again before the workspace is saved
  (`src/backend/orchestration/workspace-lifecycle/workspace-launch.orchestrator.ts`).
- Once options are confirmed, a saved permission preset with no matching native
  access blocks launch; launch never substitutes the provider's native default,
  which may grant more access than the preset.
