# Pull request orchestration

This directory owns PR polling and retention, observation pacing, historical
recovery, monitoring bindings, delivery and receipt recovery. "Ratchet"
(`ratchet.service.ts`, the `RATCHET_*` events) is the legacy name for PR
monitoring.

There is no barrel. Production code outside it imports only the entry points
`src/backend/app-context.ts` composes, the delivery and observation ports
`src/backend/orchestration/domain-bridges.orchestrator.ts` wires, and the
`RATCHET_*` events and `RatchetService` type the snapshot collector uses; keep
new imports to those.

## Decisions

- [PR updates go to the workspace's own conversations](../../../../docs/decisions/2026-11-13-pr-updates-go-to-workspace-conversations.md)
- [A destination change cancels and restates PR facts](../../../../docs/decisions/2026-11-22-a-destination-change-cancels-and-restates-pr-facts.md)
- [PR updates do not grant merge authorization](../../../../docs/decisions/2026-11-13-pr-updates-do-not-grant-merge-authorization.md)
- [Deliveries are frozen and proven by receipt](../../../../docs/decisions/2026-11-13-pr-deliveries-are-frozen-and-proven-by-receipt.md)
- [Delivery resumes the exact conversation](../../../../docs/decisions/2026-11-13-pr-delivery-resumes-the-exact-conversation.md)
- [Delivery failures are typed](../../../../docs/decisions/2026-11-13-pr-delivery-failures-are-typed.md)
- [Observation receives explicit capabilities](../../../../docs/decisions/2026-11-13-pr-observation-receives-explicit-capabilities.md)
- [Terminal PR polling backoff](../../../../docs/decisions/2026-11-13-terminal-pr-polling-backoff.md)
- [Stable PR polling backoff](../../../../docs/decisions/2026-11-13-stable-pr-polling-backoff.md)
- [Core-only observation while monitoring is off](../../../../docs/decisions/2026-11-13-core-only-pr-observation-while-monitoring-is-off.md)
- [Polling reads observation presence only](../../../../docs/decisions/2026-11-13-pr-polling-reads-observation-presence-only.md)
- [Event retention without VACUUM](../../../../docs/decisions/2026-11-13-pr-event-retention-without-vacuum.md)
- [Review-request and gh health caching](../../../../docs/decisions/2026-11-13-review-request-and-gh-health-caching.md)
