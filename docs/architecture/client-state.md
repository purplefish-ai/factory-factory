# Client State and Effects

How client components keep state in step with props and hold the latest values
for effects and handlers. The rules below are enforced by Oxlint where they can
be checked ([rules](../../lint-rules/rules/)).

## State that follows an identity

An effect that sets state from props runs after the commit, so for one commit
the screen shows the previous identity's state (and other effects in that commit
act on it). Instead:

- **Reset with `key`** when the whole subtree belongs to one identity.
  `QuestionPrompt` keys its form by request id and the review dashboard keys
  `ReviewDetail` by PR, so a new request or PR starts from fresh state.
- **Adjust state during render** when a remount is too costly or only part of
  the state resets: keep the identity the state belongs to and update both in
  the same render.

  ```ts
  const [stateAgentId, setStateAgentId] = useState(id);
  if (stateAgentId !== id) {
    setStateAgentId(id);
    setMode('detail');
  }
  ```

  React re-renders before committing, so no commit shows stale state. Examples:
  `useAgentsController`, `usePaletteKeyboardNavigation`, `useIssueLaunchDraft`
  in the issue launch sheet, `useLastLogsTab` in the right panel, the new
  workspace form in `AppSidebar` and the chat composer's `useChatPersistence`,
  which loads the next session's draft and attachments.

- **Derive** values that are a function of props and state instead of storing
  them.

Effects remain the place for synchronising with something outside React:
subscriptions, timers, DOM measurement, network requests and toasts.
`factory/no-state-sync-effect` reports an effect with dependencies whose body
only calls state setters with values that were already known while rendering. It
ignores setters fed by a function call or a `.current` read, which may be
external, so it does not catch every case.

## Latest values in effects and handlers

`useLatestRef(value)` in `src/client/hooks/use-stable-callback.ts` returns a ref
updated in an insertion effect, before any layout effect, so effects,
subscriptions and handlers read the latest committed value without re-running.
`useStableCallback(callback)` builds on it to give a handler a permanent
identity. Both identities never change, so listing them in a dependency array,
as `react/exhaustive-deps` requires, never re-runs an effect.

Do not write `ref.current` while rendering: a render can be discarded or
repeated. `factory/no-render-ref-write` reports such writes in a component or
hook body; writes in effects, handlers and callbacks are fine, as is lazy
initialisation (`if (ref.current === null) ref.current = …` or `??=`).

A value read while rendering cannot come from `useLatestRef`, which updates
after render. `usePersistedState` (its `getSnapshot` runs during render) and
`useWorkspaceToolExpansionState` (transcript rows call its getter while
rendering) keep a render-time write and are listed as exceptions.

`useWebSocketTransport` still updates its callback refs in a passive effect. Its
URL-change cleanup closes the previous socket before clearing it, so a socket
that reports `onclose` synchronously reaches `onDisconnected` during that
cleanup; with the passive update that is still the previous session's handler.
Its settings rollback is ignored because the chat state's visit has already
moved on, while its connection cleanup (load requests, loading state, controls
hydration) still applies. An earlier update sent a chat settings rollback to the
newly selected session (`use-chat-websocket.integration.test.tsx`), so the
passive update stays.

Setting state after unmount is a no-op, so a "mounted" ref is only needed to
skip a real side effect, such as a toast, navigation or a parent callback. Each
one uses `useMounted` (`src/client/hooks/use-mounted.ts`) and says which.

## Streamed state and layout

A component that calls a streaming hook re-renders on every event, along with
every child it creates. Own the stream in a provider that wraps the layout as
`children`: an update re-renders the provider, and React skips the unchanged
`children` element down to the context consumers. Layout that needs a little of
the stream subscribes to a store with `useSyncExternalStore`, which re-renders
it only when its value changes; `kanban-family-highlight.tsx` and
`chat-session-provider.tsx` follow this shape.

The workspace route mounts `ChatSessionProvider` around the layout. The chat
reads the session with `useChatSessionState`; the route reads a summary
(runtime, request type, queue length, connection and hydration) with
`useChatSessionSummary`, published in a layout effect so it updates before
paint. Route code may not call or value-import `useChatWebSocket`; type imports
remain allowed.

## Context values

Every consumer of a context re-renders when its `value` changes identity, even
inside `memo`. Keep the value stable and let consumers subscribe narrowly:

- **Memoize the value**, and give commands one identity for the provider's
  lifetime with `useStableCallback`. A command that reads state through its
  closure (`openTab` reading the tabs) would otherwise change with that state.
- **Split state from commands** when consumers want only one side, and server
  data from UI state when it refetches on its own schedule. `KanbanProvider`
  serves `useKanbanState` (board UI), `useKanbanWorkspaces`, `useKanbanIssues`
  and `useKanbanActions`, so an issue refetch leaves the header controls alone;
  `WorkspacePanelProvider` serves `useWorkspacePanelState`,
  `useWorkspacePanelActions` and `useWorkspacePanelScroll`. A component that
  only opens tabs never re-renders when a tab changes. Split state by how often
  it changes, too: `AppNavigationProvider` (`src/client/features/navigation/`)
  serves projects, commands, the selected project's workspaces and badge counts
  separately, so a workspace snapshot that leaves the badge counts unchanged
  leaves the project header alone. `AppHeaderProvider`
  (`src/client/components/app-header-context.tsx`) serves the header's state and
  setters apart, and `useAppHeader` reads only the setters.
- **Subscribe per item** when many consumers each want one fact from a shared
  set. Keep the set in a small store behind a stable context value and read each
  item's answer with `useSyncExternalStore`, as the Kanban family highlight and
  the file tree's expanded folders do; only the items whose answer changes
  re-render. The workspace panel keeps the live summary of each open sub-agent
  tab this way (`live-subagent-tabs.ts`): it renders one tracker per tab, which
  follows the session's subagent list and publishes to the store from a layout
  effect, and the tab bar and transcript view read it with `useLiveSubagentTab`.
  The panel subscribes and stores what it learns, because the stored summary is
  the freshness baseline after a reload. It loads the trackers lazily, since the
  subagents feature reaches the chat transcript and the panel is in the startup
  bundle.
- **Lift state to its owner** instead of pushing it up from a child in an
  effect. The right panel's model hook (`useRightPanelModel`) calls
  `useTerminalTabs`, and `RightPanelView` renders both the tab bar and a
  controlled `TerminalPanel` from it, so they change in the same commit.

`factory/stable-context-value` rejects a context `value` built in the JSX: an
object, array or JSX literal, a function, `new`, or a call other than a hook
that keeps its result (`useMemo`, `useCallback`, `useRef`, `useStableCallback`,
`useLatestRef`).

## Shared behaviours

- `useDebouncedValue(value, delayMs, { immediate })` returns a value once it has
  stopped changing. `immediate` adopts the current value at once, for example a
  search cleared when its dialog closes.
- `useFollowOutput()` returns a callback ref for a scrolling log. It starts at
  the end and follows new content only while the reader is at the end; scrolling
  up stops following and scrolling back resumes it. It follows DOM changes and,
  where `ResizeObserver` exists, size changes such as a narrower view rewrapping
  long lines. Smooth scrolling comes from the element's CSS (`scroll-smooth`).
  The chat transcript has its own controller because it also restores saved
  positions in a virtualized list. Plain-text logs (dev, post-run, setup and
  init output) render through the workspace feature's `FollowLog`, which adds
  the shared mono style and placeholder.

## Window events

Components with no other view into each other, such as the app-root notification
manager and the voice toggle, talk through typed window events. A channel is one
`defineBrowserEvent(name, schema)` (`src/client/lib/browser-events.ts`) in its
own `src/client/lib/*-events.ts` module; subscribers receive only details that
pass the schema. In `src/client/`, `src/components/`, `src/hooks/` and
`src/lib/`, `factory/typed-browser-events` rejects `new CustomEvent`, dispatches
on the window, `globalThis`, `self` or the document, and listeners for a literal
custom event name (one with `-` or `:`) everywhere but `browser-events.ts`.
Tests, test helpers and stories are exempt, and its exceptions file lists the
one listener for an event Vite dispatches.
