# Chat message flow

The chat path is described by the guides beside the code: the
[chat feature](../src/client/features/chat/AGENTS.md) and the
[session capsule](../src/backend/services/session/AGENTS.md) with its module
guides. This page holds the WebSocket router's rules until
`src/backend/routers/websocket/` has a guide; that guide takes these entries and
this page is deleted.

## Held for the WebSocket router guide

- `chat-command-adapter.ts` silently ignores `message_not_queued` outcomes so
  repeated removal clicks or queue dispatch races do not add errors to the
  transcript.
- The outgoing queue is bounded per viewer, which permits large history and
  project baselines. Serialization happens before measurement, so the limit
  bounds outgoing frames, not the cost of building authoritative state.
- Framing bounds each message; it does not reduce total replay bytes or add
  pagination, and a replay over `MAX_REPLAY_BYTES` (128 MiB) is rejected.
- A load's replay capture (`SessionLoadService.captureReplay`) is synchronous
  and the adapter publishes it without yielding, so a queued live update cannot
  precede a stale replay.
- `OUT_TO_CLIENT` log records describe successful local socket writes, not
  application-level peer receipts.
- Each snapshot WebSocket starts from a full read of current store state.
  Changes emitted before that baseline are already in the read and are not
  replayed: an older removal must not override a workspace restored in the full
  snapshot.
