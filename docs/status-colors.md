# Status colors

Status color comes from theme tokens, never Tailwind's fixed palette, so one
state looks the same everywhere and follows the selected color scheme. Use the
shared tokens rather than adjusting contrast per component; the palette test
checks them in every preset and mode.

## Tokens

| Token         | Meaning                                    |
| ------------- | ------------------------------------------ |
| `attention`   | A decision or action for the user          |
| `success`     | Passed, approved, ready, open PR           |
| `warning`     | Caution                                    |
| `destructive` | Failed, error, changes requested, closed   |
| `info`        | Waiting on something else, informational   |
| `merged`      | Merged pull requests                       |
| `working`     | Live agent work (cyan, no other status)    |
| `brand`       | Brand accent for the selected scheme       |
| `ring`        | Focus rings; neutral so it is never status |

`*-foreground` is the text color on a solid fill of its token only; text on a
tint uses the base token. A preset must redeclare every status token in its dark
block, because a light-block declaration outranks `.dark`.

## Tones

`src/client/lib/status-tones.ts` maps each tone to a token:

| Tone        | Used for                                  |
| ----------- | ----------------------------------------- |
| `neutral`   | Idle, draft, unknown, archived            |
| `working`   | Live agent or setup work (the only sweep) |
| `waiting`   | CI running, checking a PR, queued updates |
| `attention` | User actions, including PR decisions      |
| `success`   | Passing CI and granted approvals          |
| `warning`   | Caution messages                          |
| `danger`    | Failures, errors, changes requested       |
| `info`      | Informational messages                    |
| `merged`    | Merged pull requests                      |

Board chips show `attention` when a PR needs a review, a merge decision, resumed
updates or action on feedback or failing checks. A delivery failure keeps its
`danger` tone. Passive CI checks and queued updates use `waiting`.

The Board link, project selector and project header use `BoardCountBadges` to
show Needs attention in `warning` and Working in `secondary`. On the Board link,
a pending question, permission request or plan approval adds the request icon
and changes the Needs attention badge to `attention`. The count still includes
every workspace in Needs attention.

Reserve the neutral row background for selection. Factory uses yellow for a
decision or request, with a darker gold for readable light-mode text. Other
schemes supply their own `attention` colors. Use orange for a caution and red
for a failure. Live work is cyan, a hue no other status uses, so it never
competes with yellow decisions or blue waits. The sidebar shows a waveform only
while an agent works: a cyan icon with a bright band sweeping left to right
across it (`WORKING_MOTION_CLASS`), so live work never reads as stuck. Board
chips for live work tint cyan and sweep their icon too. With reduced motion the
icon stays solid cyan. Setup, passive CI checks and queued delivery alone show
no waveform. Done uses a muted check. Compact indicators use distinct icons with
accessible labels, so their meaning survives monochrome display. Review surfaces
never show raw GitHub enums.

A session blocked on the user shows the same icon, from
`getPendingRequestPresentation`, wherever it appears: the prompt that asks, the
session tab, the thinking footer, the workspace's card chip and sidebar row, and
the Needs attention column header, phone section link, sidebar label and Board
link. The last four mark themselves only while a workspace in Needs attention
has a pending request, not while it waits on CI or a merge. `PendingRequestIcon`
(`src/client/components/pending-request-icon.tsx`) draws it in the `attention`
tone where no status component does already. Each request kind keeps one icon; a
mix of kinds or an unknown kind uses the `attention` tone's own bell.

An async question keeps the request icon alongside the glowing waveform while
the same chat works. The waveform disappears independently when the work
finishes. A blocking prompt alone never shows it. A separate blue dot beside the
workspace name uses the `info` token (`bg-info`) for an unread chat request,
model-suggested action (`TURN_ACTION`), or session error. Opening the chat
clears only the blue dot. Workspace and PR statuses alone never show an unread
dot.

## Callouts and chips

Each kind of status surface has one component:

| Need                                     | Use                                                          |
| ---------------------------------------- | ------------------------------------------------------------ |
| An error, warning, success or info box   | `StatusCallout` (`src/client/components/status-callout.tsx`) |
| An error under a field or form           | `FieldError` (`src/client/components/field-error.tsx`)       |
| A status word on a card, row or PR panel | `StatusChip`                                                 |
| A number beside a nav item, tab or title | `Badge size="count"` (`secondary`, `outline` or a tone)      |
| A progress or usage bar                  | `Progress` (`src/components/ui/progress.tsx`)                |
| A query that failed                      | `QueryErrorState` / `QueryRefreshError` (both callouts)      |

Pass `role="alert"` to a `StatusCallout` for an error raised by an action and
`role="status"` for a polite live update. `FieldError` is for a rejected value
or a failed submit of its form; give it an `id` and point the field's
`aria-describedby` at it. A failed load, a failed action outside a form, and an
error with a title or actions are danger `StatusCallout`s. The callout family
stays in `src/client/components/`, not the design system, because no primitive
renders a status message.

## Small text

`text-2xs` (11px) is the one step below `text-xs`, for chips, section labels and
dense metadata. It replaced a mix of `text-[10px]` and `text-[11px]` used for
the same roles: a 1px difference is not a distinguishable step, and 11px keeps
uppercase labels legible. `SectionLabel` is the uppercase heading for groups of
rows.

## Lint guard

`factory/no-raw-palette-classes` rejects fixed palette hues and color literals.
Add an exception only for color that is not a status and has no theme token,
such as categorical subagent hues, with its reason in the exceptions file.

## Fonts

Fonts are served locally so text works offline, with each license in
`public/fonts/<family>`. Geist comes from `vercel/geist-font` commit
`a2357c1398c81d88ff84823a2f50af3152ee8733`; the optional Appearance families are
the Fontsource 5.3.0 builds.
