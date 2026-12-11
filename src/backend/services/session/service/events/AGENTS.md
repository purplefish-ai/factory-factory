# Session events module

- The pending permission request is kept in memory in `../store/`: it survives a
  viewer reconnect while the session exists, but not a server restart.
- `../acp/codex-hook-relay.mjs` ships with the app and forwards the live Codex
  hook events that the pinned adapter otherwise drops.
