# Chat feature

Main chat composition, its transcript readiness and the error strip's actions
belong to `src/client/routes/projects/workspaces/`.

## Public surface

Callers in routes and other features must:

- Give `ChatTranscript` a `scroll` identity of workspace, session and surface,
  with visibility, hydration readiness and optional position persistence, and
  add no message-count scroll effects or composer-height scroll writes.
- Send through `useTranscriptSend`, which asks the transcript to follow again.
- Keep `ChatTranscript` and `ChatInput` props identity-stable: memoize derived
  lists, callbacks and `leadingControls`, never inline JSX.
- Replace the message array and each changed message on an edit:
  `useGroupedChatMessages` detects appends and truncation by length and misses
  same-length in-place edits.

## Invariants

- After hydration, the virtualized window starts near the tail or saved message
  and stays measurable and hidden until positioning resolves or stalls.
  `e2e/transcript-scroll.spec.ts`, `e2e/sandbox/reload.spec.ts`.

## Checks

CI runs neither suite below, so run them by hand.

- `pnpm test:e2e:scroll` drives the real virtualizer against the
  `/__transcript-scroll` fixture. Run it when `@tanstack/react-virtual` changes:
  `transcript-scroll-events.ts` classifies native writes by their options, never
  by `isTrusted` or a one-frame programmatic flag. It does not replace a check
  on an iOS device.
- `pnpm exec playwright test --config=playwright.chat.config.ts` covers composer
  growth, queued-message actions and jump-button reachability in Storybook.

## Decisions

- [Chat frames are validated in full](../../../../docs/decisions/2026-11-13-chat-frames-are-validated-in-full.md)
- [Targeted session-state deltas](../../../../docs/decisions/2026-11-13-targeted-session-state-deltas.md)
- [Chat metadata is acknowledged per viewer](../../../../docs/decisions/2026-11-23-chat-metadata-is-acknowledged-per-viewer.md)
- [Message rows offer no rewind](../../../../docs/decisions/2026-11-13-message-rows-offer-no-rewind.md)
