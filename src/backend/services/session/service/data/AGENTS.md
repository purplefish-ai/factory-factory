# Session data module

Session records, provider and launch resolution, and provider history: reading
Claude Code and Codex history files and projecting them into transcripts. The
[capsule guide](../../AGENTS.md) covers the capsule, and `../../modules.ts`
describes this module in one line. This guide so far covers provider history and
the provider identity. Bare file names below are in this directory; paths that
start with `src/` are from the repository root.

## Owns, and does not own

The module owns reading a provider history file, sharing one read and projection
among concurrent callers, the cache of completed projections, and hydrating a
session store through its history fences. It persists and restores local
question-response summaries alongside provider history. It does not own:

- The projection itself (`buildTranscriptFromHistoryCooperatively`) and the
  stores: `../store/session-transcript.ts`, `../store/`.
- When history is hydrated: passive loads (`../chat/session-load.service.ts`),
  startup and its history barrier (`../lifecycle/session-startup-history.ts`)
  and workflow finalization (`../lifecycle/session-workflow-finalizer.ts`).
- Wiring the cache to store clearing and permanent deletion:
  `../composition/session-core-services.ts`.

## Public surface

The capsule barrel exports the session data and provider resolver services, with
their factories, and `sessionRepository` from here. The session domain uses
`createSessionTranscriptHydrator` (`session-question-response-history.ts`) to
restore provider history and merge local question summaries. PR receipt lookup
(`../delivery/session-pr-receipt.ts`) calls the two loaders directly, reading
only lines that contain its marker.

## Invariants

- Concurrent callers for the same session, provider, provider session ID,
  worktree and account share one read and projection, and a caller never joins a
  read that already has a stale caller.
  `provider-history-transcript-loader.test.ts`,
  `../lifecycle/session-startup.history.test.ts`.
- New interactive Claude sessions persist a profile through the account
  reservation before provider startup. History searches only that profile's
  directory, including when it scans other projects. Existing rows without a
  Claude account ID use the Native default. Missing or unlinked profiles leave
  passive history unavailable. `session-data.construction.test.ts`,
  `session-history-loader.service.test.ts`.
- A shared read stops only when every caller is stale, and a stopped read is
  never cached. `provider-history-transcript-loader.test.ts`.
- A cached projection is served only for the exact file identity (path, size,
  modification time, inode) seen both before and after its read, and each store
  receives its own top-level copy of every entry.
  `provider-history-transcript-cache.test.ts`, `session-history-file.test.ts`,
  `provider-history-transcript-loader.test.ts`.
- A cached projection does not expire while a store holds it, including a store
  kept after its last viewer left; clearing the store starts its TTL, reopening
  holds it again, and permanent deletion drops it.
  `provider-history-transcript-cache.test.ts`,
  `../composition/session-services.composition.test.ts`.
- Codex tool backfill never replaces the transcript while the runtime is
  starting, running or stopping, including a phase entered during the read.
  `session-provider-history-hydrator.test.ts`.
- Claude's structured question result is correlated by tool-use ID and replaces
  the tool call at its original position. The session-owned question response
  history stores only summaries, and provider-marked answer values are omitted.
  `claude-history-question-responses.test.ts`,
  `session-question-response-history.integration.test.ts`.
- Codex async question replies are restored from the delivered steer in the
  rollout at the first delivery position, correlated by tool-use ID and question
  index. An acknowledgment without delivery leaves the outcome unavailable.
  Older locally persisted async summaries replace the provider card when the
  full questions and submitted text match exactly once on each side.
  `codex-session-history-loader.messages.test.ts`,
  `session-question-response-history.integration.test.ts`.
- Each provider's loader reads every recording of a real session of that
  provider (`src/backend/testing/fixtures/upstream/`), and the transcript
  reloaded from its history file equals the one built from its live ACP stream,
  apart from the differences listed in the test with their reasons.
  `upstream-recordings.test.ts`, and `scripts/record-upstream/fidelity.test.ts`
  from the repository root.
- A `SessionRepository` update can set a provider identity but never change or
  clear one; only `rolloverProviderIdentity`, a compare-and-set that the
  lifecycle module's reconciliation uses, replaces it.
  `session.repository.test.ts`,
  `../../resources/provider-identity-rollover.integration.test.ts`.

## Map

- `session-history-loader.service.ts`,
  `codex-session-history-loader.service.ts`: find and parse each provider's
  history file, restoring prompt images through `history-image-attachment.ts`.
- `claude-history-question-responses.ts` restores structured provider answers.
  `codex-history-question-responses.ts` projects async acknowledgments and
  replies. `session-question-response-history.ts` persists and restores local
  summaries.
- `session-history-jsonl-reader.ts`: the cooperative line reader both use.
- `claude-tool-history.ts`: reads the parent and native child history for a
  scoped Claude identity and pairs tool results within each file. Historical PR
  recovery supplies the time window, cancellation and shared read budget.
- `session-history-file.ts`: the file identity a read observed.
- `provider-history-transcript-loader.ts`: the shared read and projection.
- `provider-history-transcript-cache.ts`: completed projections, bounded by
  entries, estimated bytes and a TTL.
- `session-provider-history-hydrator.ts`: applies a result through a domain's
  fences and backfills missing Codex tools.

## Decisions

- [Shared provider history reads exclude stale callers](../../../../../../docs/decisions/2026-11-13-shared-provider-history-reads-exclude-stale-callers.md)
