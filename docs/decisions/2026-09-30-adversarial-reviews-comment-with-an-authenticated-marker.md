# Adversarial reviews comment with an authenticated marker

Originally decided on 2026-09-30 in #2308.

## Context

An adversarial review critiques a workspace's open PR with a different provider
or model than the one that built it, and its findings should be acted on like a
reviewer's changes request. The review is posted with the application's `gh`
identity, which is usually also the PR's author. GitHub blocks `APPROVE` and
`REQUEST_CHANGES` reviews from a PR's own author ("Can not request changes on
your own pull request"), so the native review state cannot carry the signal.

## Decision

- The review is always one `COMMENT`-event review: a summary and inline threads.
  Only a 422 that explicitly rejects a self-review falls back to individual line
  comments plus one summary comment. A finding on a line outside the diff is
  folded into the summary with a note, not dropped.
- The summary starts with `ADVERSARIAL_REVIEW_MARKER`
  (`src/shared/adversarial-review.ts`). A marker-tagged review counts as
  actionable feedback only when its author is the application's authenticated
  `gh` identity (`isOwnAdversarialReviewMarker`), because the marker text is
  public and anyone could copy it into their own review.
- A marker-tagged review is actionable whatever the review trigger mode:
  starting a review is an explicit request for feedback.
- The review session is read-only by contract. Startup enforces plan mode, and
  for Codex the `never` approval policy with a `read-only` sandbox; it aborts if
  a restriction is rejected, and configured presets cannot loosen it.

## Consequences

- Ordinary self-authored comments still never trigger PR fixes; the marker is a
  narrow exception for the application's own output.
- The `COMMENT` path and its fallback are covered by mocks, not yet exercised
  against a live self-authored PR.
