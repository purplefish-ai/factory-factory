# Session capsule

`modules.ts` describes each module under `service/`; a module may have its own
guide.

## Boundaries

- Delivery to viewers belongs to `src/backend/routers/websocket/`; the capsule
  only publishes through `sessionEventBus`.
- When a PR update is sent, and to which conversation, belongs to
  `src/backend/orchestration/pull-requests/`; the capsule only delivers it.

## Invariants

- Opening history from a provider (`src/backend/trpc/session.trpc.ts`) reserves
  a session slot: a pending reservation stays hidden and cannot start through
  ordinary entry points, a failed or abandoned one frees its slot, and PID
  liveness stays conservative when the system reuses a dead owner's PID.
  `src/backend/trpc/session.router.test.ts`,
  `resources/agent-session-slots.integration.test.ts`.
- An archived provider identity only selects which history PR receipt lookup
  (`service/delivery/`) searches: delivery is proven by a user message carrying
  the marker, and the live session's Codex account must equal the archived one
  (an unknown live account does not match).
  `service/delivery/session-pr-receipt.test.ts`.

- New per-session in-memory state registers a `sessionScope` disposer instead of
  adding a call to a coordinator.
- Provider-native subagents are read back from the provider when a parent
  session loads, never persisted here; whether a stopped session's native
  history can be browsed depends on what the provider exposes.
- Workspace mail bodies are never injected into a conversation: the wake is a
  body-free signal, and a body an agent reads through `read_mail` stays
  untrusted data. `service/delivery/session-notification-delivery.mail.test.ts`.
