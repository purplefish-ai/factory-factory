# Session data module

- The history projection itself (`buildTranscriptFromHistoryCooperatively`)
  lives in `../store/session-transcript.ts`.
- The projection cache is wired to store clearing and permanent deletion in
  `../composition/session-core-services.ts`.

## Decisions

- [Shared provider history reads exclude stale callers](../../../../../../docs/decisions/2026-11-13-shared-provider-history-reads-exclude-stale-callers.md)
