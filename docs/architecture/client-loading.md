# Client Loading

Pages are lazy imports in `src/client/router.tsx`. Keep page imports at these
split points: an eager import through another module pulls a page's dependencies
back into the startup bundle. `pnpm check:client-chunks` (part of `pnpm build`)
budgets the startup closure. To see why a chunk grew, run
`pnpm exec vite build --manifest` and follow the entry's static imports in
`dist/client/.vite/manifest.json`; smoke-test direct page navigation after
moving a split point.

Keep `MainViewContent`, `WorkspaceContentView`, `RightPanel`, file viewers and
diff viewers out of the workspace feature's public `index.ts`; re-exporting them
bypasses the route and viewer lazy imports.

The server picks compressed static files by `Accept-Encoding` only: remote
clients (`tailscale serve`, `ff proxy`) connect from loopback, so the peer
address cannot tell them apart.

## Loading, empty and error states

Pick the loading pattern by what the user is waiting for:

- **`Skeleton`** when the content's layout is known: list rows, cards,
  thumbnails, dashboard columns. It keeps the layout from jumping when data
  arrives.
- **`Spinner`** for inline pending: a tree row that is expanding, a status line
  next to text, an inline editor that is saving. Pass `aria-hidden` when nearby
  text already says what is pending.
- **`Loading`** for a route or panel with no known layout. Give it a specific
  message ("Loading diff…"); `size="compact"` suits side panels.

Keep inline fallbacks inline: image and link previews can appear inside Markdown
paragraphs, so use a `Spinner` beside their label rather than a `Loading` block
inside a `span`. Disabled select options and input placeholders that already say
they are loading do not need a second spinner.

Spinners inherit the surrounding text color. Don't color them with `text-brand`:
the default themes use brand for the `running` status (`docs/status-colors.md`),
so a brand spinner reads as an agent at work.

Use `EmptyState` when a loaded list or panel has nothing to show. Its title has
no trailing period ("No screenshots yet"). When the user can create the missing
thing, the action is that creation button ("New child workspace").

Use `QueryState` (`src/client/components/query-state.tsx`) for one query's
loading, error, empty and data branches. Render it only when the request is
enabled; a disabled query belongs in the caller's conditional UI. Supply an
`EmptyState` when the user needs an empty message or next action. Pass
`notFound` to show a tRPC `NOT_FOUND` as not found even over cached data; any
other error is a failure. Write the branches by hand when a panel combines
several queries or the states must fit a menu or tree row; handle `NOT_FOUND`
first, gate other errors on missing data (`error && !data`) and reuse
`QueryErrorState` and `QueryRefreshError`. Retry buttons say "Retry".

Render errors are caught by `ErrorBoundary` (`src/client/error-boundary.tsx`);
do not add another boundary class. A boundary around lazy route imports offers
Reload, not Try again, because a rejected lazy import stays rejected until the
app reloads. Offer `showRetry` only where re-rendering can succeed. Lazy
components outside a panel boundary get a local boundary.

## Live connection

`ConnectionBanner` never reloads by itself; the user may be typing. A channel
joins it with `announceConnectionLoss` only when every page depends on it;
channels with their own disconnect UI, such as the terminals, do not.

## Pending controls

Every control that fires an RPC shows that it is in flight the same way: pass
the mutation's state to `pending` on `Button` and `DropdownMenuItem`, and to
`isPending` on `ConfirmDialog`, instead of placing a `Spinner` inside them.

Prefer the mutation's own `isPending`. When one mutation serves several rows,
compare `mutation.variables` or use `useMutationState` so only the row in flight
shows pending. Keep local pending state only where it covers more than the
mutation, such as a refetch the user must see first or a second submit before
React commits.

## Query and mutation failures

A failed query must not render its empty state, and never gate content on
`isError`, which stays true while cached data is on screen.

`createAppQueryClient` installs a `MutationCache.onError` fallback so that no
mutation fails silently. The cache sees only options passed to
`useMutation(...)`: per-call `mutate(vars, { onError })` callbacks and
`mutateAsync` rejections go elsewhere. Report each mutation's failure through
one channel:

- An options-level `onError` handles its own errors; the fallback stays quiet.
- A mutation that reports errors per call, through a `mutateAsync` try/catch, or
  with inline error UI sets `meta: { errorToast: false }`.
- Otherwise a failure shows an error toast. For a specific title, set
  `meta: { errorToast: "Couldn't start dev server." }`; the server message
  becomes the description.

Prefer `toast.error(title, { description: error.message })` over raw server text
as the title.

## Query retries and polling

The app `QueryClient` sets retry and focus defaults once; don't restate them at
a call site. When a query must not retry, name the reason with `QUERY_RETRY` in
`src/client/data/query-options.ts`. Pick a polling interval from
`POLL_INTERVAL_MS` by what the user is waiting for, and a stale time from
`STALE_TIME_MS` by how long a cached result may be reused; define a new tier
there rather than a local numeric constant. `REVIEW_REQUESTS_POLL_MS` is the
deliberate exception: it matches the server's review-request cache lifetime.

## Query owners

A procedure that several features read, or whose readers must agree on a policy,
has one owner module, listed in `factory/query-owner` in `.oxlintrc.json`.
Invalidation stays free. Workspace reads and user settings have their owners in
the [client data layer guide](../../src/client/data/AGENTS.md).

## Settings sections

Settings cards use `SettingsSection`
(`src/client/components/settings-section.tsx`) with `SettingRow`, `SettingField`
and `SettingSelect`; given a `query`, it keeps controls from rendering editable
defaults before the query resolves.
