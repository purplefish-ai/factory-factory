# Search capsule

Metadata search over projects, workspaces, named agent sessions and attached
pull requests. The capsule owns no models and writes nothing; it reads the
workspace and session capsules' tables with read-only raw SQL (`dataDependsOn`
in `../registry.ts`). Transcript and repository content are out of scope.

## Invariants

- Matching, ranking and `LIMIT` run in SQLite, so only the bounded result set is
  hydrated; never fall back to loading every candidate into JavaScript, Unicode
  queries included. `resources/metadata-search.accessor.ts`.

## Client

The dialog is in `src/client/features/search/`.

- GitHub text search runs only after the user submits **Search GitHub issues**,
  never per keystroke, because each query fans out to every linked repository; a
  bare number or `#123` looks up that exact issue without submitting.
- cmdk's Enter handler consumes events, so header and footer buttons sit outside
  the command root, and buttons inside it handle Enter themselves.
