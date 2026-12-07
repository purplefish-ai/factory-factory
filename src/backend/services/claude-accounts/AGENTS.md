# Claude accounts

This capsule owns registered local Claude Code profiles, their verified account
and organization identity, and the choice of profile for new Claude sessions.
Claude Code owns sign-in, credential storage, and refresh.

- The Native default is virtual. Sessions with a null account ID inherit the
  server's Claude environment. Explicit Native default remains available for API
  keys and supported third-party providers. Managed subscription profiles
  receive a canonical `CLAUDE_CONFIG_DIR` and a child environment scoped to the
  profile.
- A missing profile directory or a changed auth method or identity blocks
  managed session startup. Backups carry profile metadata and references. An
  imported account without a matching local profile needs to be linked by
  signing in to the original account and registering its directory.
- Auto considers enabled verified subscription profiles. It checks account model
  availability, uses known limits applicable to the selected model, and skips
  exhausted accounts. When usage is unavailable, a verified account can be
  assigned after eligible accounts with known headroom. Native default is an
  explicit choice and supplies the launch environment when no registered profile
  is enabled.
- A launch reservation covers session insertion. Selection and reservation are
  one synchronous step after probes complete so concurrent launches can spread
  across profiles. Session startup and resume resolve the saved account ID.
- Usage and model observations are cached per profile. Identity is rechecked for
  managed session startup and observations. The service checks that auth status
  reports the exact registered config directory.

`resources/claude-account.accessor.ts` owns the `ClaudeAccount` table.
`service/claude-account-profile.ts` defines identity and environment scoping.
`service/claude-account-auth.ts` runs the installed runtime's auth command.
`service/claude-account.service.ts` coordinates registration, observations, and
Auto. The trusted-local transport is `src/backend/trpc/claude-accounts.trpc.ts`.
