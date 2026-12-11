# Session dispatch module

A steer of a human message that is not acknowledged within 10 seconds stops the
runtime before the queue is released, and leaves the message queued with no
automatic resend, because the provider may already have consumed it.

## Invariants

- Slash commands stay standalone turns so provider commands such as `/compact`
  keep their meaning. `session-dispatch-batch.ts`.
- Bulk server shutdown runs no per-session stops, so `shutdown` cancels pending
  retries, refuses new ones and waits for retries already dispatching before the
  database closes. `session-dispatch.service.ts`.
- One mail wake is outstanding per workspace. A wake that fails after the
  provider may have accepted it stays ambiguous and is never replayed
  automatically, even after restart; only the inbox's explicit retry resends it.
  `../delivery/session-notification-delivery.service.ts`.
