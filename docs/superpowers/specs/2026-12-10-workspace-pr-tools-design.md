# Workspace PR linking and MCP audit

## Design

Give agents a reliable way to register and verify a GitHub PR on the workspace
they are working in, including when the PR uses a different branch. The audit
confirmed 17 missed links across five workspaces. Fifteen came from native
Claude subagents. Eleven saved creation results pass the current parser, four
additional commands printed a URL the parser missed, and two creation attempts
were immediately followed by an exact-head lookup that returned the new PR.
GitHub confirmed all 17. Two older PR references in Claude's link records lacked
creation evidence for those sessions.

Three approaches fit parts of the problem. Better shell and ACP capture helps
unmodified agent workflows but remains dependent on what a provider emits. A
Workspace MCP tool gives the agent a direct, verifiable result, but native
subagents may lack the injected tool. A repository sweep catches PRs tied to the
saved workspace branch but cannot attribute arbitrary off-branch work. Ship the
explicit tools and preserve automatic capture as complementary paths. Keep
historical recovery as an operator-invoked follow-up with a preview and
selective apply.

- `link_pull_request({ url })` registers a canonical GitHub PR link against the
  runtime's workspace. The backend derives workspace identity from a live
  session grant. A native child using that grant links to the same workspace. A
  Factory Factory child workspace gets its own grant. The link can refer to
  another branch or repository. An existing link returns its ID. An agent or
  discovery path honors an explicit detach. The existing human attach action can
  restore it.
- `list_linked_pull_requests({ cursor?, limit? })` reads a bounded page of local
  attached PR metadata, including sync state. It uses the same workspace
  identity and makes no GitHub requests. Agents can report an exact URL to their
  owning session when they cannot invoke the tool themselves.
- Linking uses the existing PR attachment, observation and monitoring machinery.
  Distinguish durable attachment from the initial status refresh. A transient
  refresh failure returns a pending status when the association exists.
  Duplicate calls converge on one row and one attachment event.
- Instrument the live path with bounded outcomes that locate missing ACP tool
  events, incomplete inputs, parser misses and attachment failures. Use
  sanitized transcripts or faithful provider fixtures to reproduce and fix
  demonstrated gaps. Keep timed GitHub lookup narrow and require repository,
  head, base and creation evidence.
- Recovery previews an explicit set of workspaces and time range. Apply selected
  repository and PR identities only after rechecking evidence, current workspace
  eligibility and detach state. Reuse the existing application path for
  attachment. A bare URL in prose, a Claude `pr-link` annotation or a matching
  branch name alone is insufficient evidence.

## Code audit and scope

| Area                        | Finding                                                                                                                                                                                                                                                                                                                                                                           | Disposition                                                                                                                                                                                                                                                                                                  |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| PR detection and attachment | The [direct tool result path](../../../src/backend/interceptors/pr-detection.interceptor.ts) uses human attach semantics. The fallback preserves detaches, but returns the same null for duplicates, detaches and stale workspaces. [The accessor](../../../src/backend/services/workspace/resources/workspace-pr.accessor.ts) already owns equivalence and transactional writes. | Share a typed, detach-preserving operation across agent links, direct detection and recovery. Keep the human restore and scheduler claim semantics.                                                                                                                                                          |
| Workspace MCP registration  | The [stdio server](../../../src/backend/mcp/workspace-mcp-server.ts) repeats child tool names in the advertisement, settings check and dispatch. Mail and automation already group definitions with handlers.                                                                                                                                                                     | Introduce a small PR-tool module with shared listing and dispatch definitions. Use the same definition pattern for child tools to remove duplicated names and gating branches.                                                                                                                               |
| Grant composition and HTTP  | [Application composition](../../../src/backend/app-context.ts) handles Slack and optional widget grants with special cases. [Slack](../../../src/backend/mcp/slack-thread-tools.ts), [widgets](../../../src/backend/mcp/widget-tools.ts) and the stdio server each issue loopback HTTP calls.                                                                                     | Compose PR access using the existing runtime grant lifecycle and one secret per runtime. Share query and mutation HTTP framing with the new PR tools. Migrate other transports only where tests show identical contracts. Keep Slack-specific permissions and widget checks at their application boundaries. |
| Linked issue context        | [The Linear tool](../../../src/backend/mcp/linear-issue-tool.ts) fetches a whole workspace DTO to obtain three fields, then calls the issue API.                                                                                                                                                                                                                                  | Resolve the linked issue server-side and return a narrow DTO in one call.                                                                                                                                                                                                                                    |
| Child workflows and mail    | [The child prompt](../../../src/backend/services/session/service/prompt/session.prompt-builder.ts) and [notification delivery](../../../src/backend/services/session/service/delivery/session-notification-delivery.service.ts) already point agents to the existing tools. Both mail send directions already reuse the delivery operation.                                       | Improve the completion handoff by reporting registered PR URLs using existing mail. Browser and background code should continue calling application operations directly through their existing boundaries.                                                                                                   |
| GitHub operations           | The repository's own contribution workflow uses `gh`, and background jobs use the GitHub service's shared budget. Shell/MCP creation results already enter the detector.                                                                                                                                                                                                          | Keep creation, push, review and monitoring on their existing paths. The workspace tool records the association. Register it explicitly after creation wherever a workspace-aware agent can use the tool.                                                                                                     |

The audit covered the stdio server and tool modules, session prompts and
lifecycle, backend attachment and monitoring paths, workspace UI actions, CLI
entry points and contributor guidance. It found no checked-in agent prompt
sending raw workspace tRPC requests in place of the existing mail, child or
automation tools.
