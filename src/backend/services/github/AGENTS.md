# GitHub capsule

Every `gh` call the backend makes goes through this capsule's shared process
budget; Git's own `fetch` and `push` to a GitHub remote do not. Authentication
is the local `gh` login; no GitHub token is stored. Issue lists and issue search
return no body because the Kanban board polls the list from phones, where 50
bodies were about 185 KB a minute.

## Decisions

- [Review-request and gh health caching](../../../../docs/decisions/2026-11-13-review-request-and-gh-health-caching.md)
- [Core-only observation while monitoring is off](../../../../docs/decisions/2026-11-13-core-only-pr-observation-while-monitoring-is-off.md)
