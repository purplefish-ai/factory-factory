# Client State and Effects

How client components keep state in step with props and hold the latest values
for effects and handlers. Oxlint enforces what it can check
([rules](../../lint-rules/rules/)).

## State that follows an identity

An effect that sets state from props runs after the commit, so for one commit
the screen shows the previous identity's state (and other effects in that commit
act on it). Instead:

- **Reset with `key`** when the whole subtree belongs to one identity.
- **Adjust state during render** when a remount is too costly or only part of
  the state resets: keep the identity the state belongs to and update both in
  the same render. React re-renders before committing, so no commit shows stale
  state.

  ```ts
  const [stateAgentId, setStateAgentId] = useState(id);
  if (stateAgentId !== id) {
    setStateAgentId(id);
    setMode('detail');
  }
  ```

- **Derive** values that are a function of props and state instead of storing
  them.

Effects remain the place for synchronising with something outside React:
subscriptions, timers, DOM measurement, network requests and toasts.

## Latest values in effects and handlers

Read the latest value in an effect or handler with `useLatestRef` or
`useStableCallback`, never by writing `ref.current` while rendering (lazy
initialisation and the exceptions `factory/no-render-ref-write` lists aside): a
render can be discarded or repeated.

Setting state after unmount is a no-op, so a "mounted" ref is only needed to
skip a real side effect, such as a toast, navigation or a parent callback. Use
`useMounted` and say which.

## Streamed state and layout

A component that calls a streaming hook re-renders on every event, along with
every child it creates. Own the stream in a provider that wraps the layout as
`children`: an update re-renders the provider, and React skips the unchanged
`children` element down to the context consumers. Layout that needs a little of
the stream subscribes to a store with `useSyncExternalStore`, which re-renders
it only when its value changes.

## Context values

Every consumer of a context re-renders when its `value` changes identity, even
inside `memo`. Keep the value stable and let consumers subscribe narrowly:

- **Memoize the value**, and give commands one identity for the provider's
  lifetime with `useStableCallback`. A command that reads state through its
  closure would otherwise change with that state.
- **Split state from commands** when consumers want only one side, server data
  from UI state when it refetches on its own schedule, and state by how often it
  changes.
- **Subscribe per item** when many consumers each want one fact from a shared
  set: keep the set in a small store behind a stable context value and read each
  item's answer with `useSyncExternalStore`, so only the items whose answer
  changes re-render.
- **Lift state to its owner** instead of pushing it up from a child in an
  effect, so both sides change in the same commit.

## Window events

Components with no other view into each other talk through typed window events:
one `defineBrowserEvent(name, schema)` (`src/client/lib/browser-events.ts`) per
channel, in its own `src/client/lib/*-events.ts` module.
