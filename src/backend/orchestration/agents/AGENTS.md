# Event automation orchestration

This directory owns the event runtime's jobs, the order of each pass and how the
runtime stops, and the provider wiring behind the agent-definition capsule's
ports (GitHub reads, the classifier, Slack context and sockets), source
discovery and draft validation.

`event-run/` owns one run's launch order, the in-process tasks that hold
committed claims, the rule for when a child workspace is at rest, and the
stop-and-prove step of recovery. Its integration tests that span directories
live in `src/backend/testing/` as `event-*.integration.test.ts`.

Why:
[draft validation is a POST mutation](../../../../docs/decisions/2026-11-14-draft-validation-is-a-post-mutation.md).
