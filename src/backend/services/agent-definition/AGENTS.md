# Agent-definition capsule

Event-triggered automations: saved instructions that start a fresh workspace
when a GitHub issue event or a Slack message matches one of their triggers. The
UI calls an `AgentDefinition` an automation. A `QUEUED` run is a reservation,
not a started agent.

Trusted-local checks the socket address, Origin and forwarding headers, so any
local process passes it, an agent included.

The classifier's replay fixtures and gate record are in
`src/backend/services/agent-definition/testing/`;
`src/backend/services/session/service/acp/agent-event-classifier.manual.integration.test.ts`
runs the live gate, and its header has the command.

## Hazards

- GitHub's offset pages are not a snapshot: the source checks detect observed
  discontinuity, not every deletion or reordering. Pruning is not erasure;
  provider conversations and evaluation snapshots have their own lifetimes.
- A Slack gap means events may have been missed: Slack can lose events while no
  connection is open, and nothing recovers them.
- Slack context reads are Tier 3 for internal apps; Slack's limits for
  commercially distributed non-Marketplace apps would rate-limit them.
- The gate test does not notice changed classifier prompt text under the same
  version: the comment on the version in
  `src/backend/prompts/agent-event-classification.ts` is the only guard.

## Decisions

- [GitHub source proof is retained](../../../../docs/decisions/2026-11-13-github-source-proof-is-retained.md)
- [Source reset opens a new epoch](../../../../docs/decisions/2026-11-13-source-reset-opens-a-new-epoch.md)
- [Slack triggers activate on a posted test message](../../../../docs/decisions/2026-11-14-slack-triggers-activate-on-a-posted-test-message.md)
- [Natural-language filters pass a fixture gate per provider](../../../../docs/decisions/2026-11-14-natural-language-filters-pass-a-fixture-gate-per-provider.md)
