# Run-script capsule

The processes that run a project's own commands for a workspace: the setup and
startup scripts, the dev server (run script), and its postRun and cleanup
commands. The `WorkspaceRunScript` row belongs to the workspace capsule.

## Decisions

- [Run-script processes have one local owner](../../../../docs/decisions/2026-11-13-run-script-processes-have-one-local-owner.md)
- [The run-script row caches config and persists runtime](../../../../docs/decisions/2026-11-13-run-script-row-caches-config-and-persists-runtime.md)
- [User processes omit the launcher environment](../../../../docs/decisions/2026-11-13-user-processes-omit-the-launcher-environment.md)
- [Startup provisioning follows the shell's exit](../../../../docs/decisions/2026-11-13-startup-provisioning-follows-the-shell-exit.md)
