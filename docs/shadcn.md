# Maintaining shadcn components

Refreshed on 2026-09-09 against the official
[new-york-v4 registry](https://ui.shadcn.com/r/styles/new-york-v4/button.json),
using the matching component JSON for each retained primitive. These are source
copies, so updating package versions alone does not update the wrappers.

The refresh brings React 19 ref props, data-slot attributes, focus and
invalid-state styling, slider thumbs, dialog close controls, command dialog
accessible labels and current toast styling. The calendar it refreshed was later
removed: the server logs date filter uses a native date input.

## Local adaptations

- Keep individual `@radix-ui/react-*` imports. The upstream `radix-ui` umbrella
  would install primitives removed by the dependency cleanup.
- Use Phosphor icons and the existing `@/lib/utils` helper. Do not add Lucide or
  the upstream `cn` package. `components.json` records the Phosphor preference.
- Keep the application theme, compact cards and dialog/sheet spacing, semantic
  success/warning/info/danger badges (tinted with the status chip classes,
  following [status colors](status-colors.md)), the Badge `count` size, tooltip
  delay/offset, and full-width popper selects. The upstream `Alert` is not
  installed: messages use the app's `StatusCallout`.
- Keep default sizes overridable through `className`; data-state and responsive
  size selectors must not override compact controls or wide attachment dialogs.
  Alert actions merge caller classes through Button to retain destructive
  styling.
- Dialogs and sheets honor reduced-motion preferences. Sheets open in 200ms and
  close in 150ms, faster than upstream. Command dialog titles and descriptions
  belong inside the modal so outside-content hiding does not hide their
  accessible labels.
- ScrollArea retains `viewportRef`, viewport `onScroll`, `smoothScroll`,
  both-axis scrollbars and hover visibility on fine-pointer devices. Touch
  scrollbars remain visible while mounted. File and diff viewers depend on
  these.
- Sidebar retains localStorage/cookie persistence, its 18rem width, full-width
  mobile layout, keyboard shortcut, and application height/overflow behavior.
  Its CSS variable utilities now use Tailwind 4 syntax.
- Resizable retains layout persistence, direction compatibility, and handle hit
  targets. InputGroup retains native fieldset semantics and the compact focus
  treatment; Spinner retains its brand color.
- Label, Separator, Toggle, Progress and Slider wrap native elements instead of
  Radix. Label, Separator, Toggle and Progress keep the registry classes and
  data attributes; Slider keeps only `data-slot="slider"` on the input, with no
  track, range or thumb elements or slots. Label is a `<label>` with
  `select-none`; Radix's `mousedown` guard against a double-click selecting the
  text around it is not kept, as jsx-a11y rejects handlers on a label. Separator
  is an `<hr>` (`role="none"` when decorative). Toggle is a `<button>` with
  `aria-pressed` and `data-state="on|off"`; a wrapping trigger such as
  `TooltipTrigger asChild` may still set its own `data-state`. Progress is a
  `role="progressbar"` `<div>` whose only child is the indicator. Slider is a
  single-thumb `<input type="range">` taking numbers rather than arrays:
  `onValueChange` follows the `input` event and `onValueCommit` the native
  `change` (release, or each keyboard step). An omitted value starts at `min`,
  as Radix's did, and `globals.css` draws its track and thumb, the thumb on the
  application background in both themes.
- Menu inset attributes are present only when enabled. Keep semantic popover
  headings, visible tab-panel focus rings, and the existing sheet title size.
- `PopoverContent`, `DropdownMenuContent` and `DropdownMenuSubContent` cap their
  width at the viewport less 2rem (`max-w-[calc(100vw-2rem)]`), so a fixed `w-*`
  from the caller still fits a phone; callers do not repeat the cap.

## Design-system boundary

`src/components/ui/` holds only registry components, adapted as listed above.
App components built from them live in `src/client/components/`, even widely
used ones: `ConfirmDialog`, `TabButton` and `TabList`, `StatusCallout` with its
layout, and the status dot, icon and chip. A primitive may import any module in
`src/client/lib/`, which holds no data, app or design-system code, but no
feature, app component, hook, layout, data or testing module
(`design-system-imports-no-app-ui` in `.dependency-cruiser.cjs`). Three
primitives import from it: `badge.tsx` imports `status-tones.ts` for its
semantic tints, `resizable.tsx` and `sidebar.tsx` import `browser-storage.ts` to
persist sizes and open state, and `sidebar.tsx` imports `shortcut-registry.ts`
for its toggle shortcut. Pass app-specific UI into a primitive through props.

## Buttons, icon buttons and tooltips

`Button`'s `size` variant sets both the button's dimensions and its icon size,
so icons inside a `Button` carry no size classes. Its
`[&_svg:not([class*='size-'])]` selector outranks `h-*`/`w-*` utilities, so an
`h-3 w-3` icon class would be silently ignored; only a `size-*` class opts out,
and only a deliberate exception should use one.

| Size                       | Height | Icons | Use                                               |
| -------------------------- | ------ | ----- | ------------------------------------------------- |
| `xs` / `icon-xs`           | 24px   | 12px  | Dense row and card actions                        |
| `compact` / `icon-compact` | 28px   | 14px  | Toolbars, composer controls, pane headers         |
| `sm` / `icon-sm`           | 32px   | 16px  | Header controls and secondary actions             |
| `default` / `icon`         | 36px   | 16px  | Forms and dialogs                                 |
| `lg` / `icon-lg`           | 40px   | 16px  | Prominent calls to action                         |
| `inline`                   | auto   | 16px  | Text actions within a line, with `variant="link"` |

`compact` is a local addition for the 28px controls the dense layouts already
used. Layout widths (`w-full`, `sm:w-auto`, `max-w-*`) stay in `className`;
heights and widths do not. On coarse pointers `src/client/globals.css` raises
buttons to a 36px minimum target; fixed-shape controls that render as buttons
(switches, checkboxes, radios and the toast close circle) are exempt and keep
their own size; their implementation must provide an appropriate touch
affordance instead.

An icon-only button with a tooltip is `IconButton` from
`src/client/components/icon-button.tsx`: its `label` is both the accessible name
and the tooltip, `tooltip` takes richer content such as a shortcut, and it
forwards props and its ref, so it works inside `DropdownMenuTrigger asChild`. A
disabled button takes no pointer events, so its tooltip only shows while it is
enabled; `tooltipWhileDisabled` opens it from a wrapper span instead, as the
chat Stop button does while stopping. Icons sit directly in the button with no
horizontal margin: the size variant's `gap` spaces icon and label. Tooltips
render under one `TooltipProvider` at the app root (`AppLayout`,
`delayDuration={0}`; the sidebar's provider uses the same delay). A nested
provider without props would reset the open delay to Radix's 700ms default, so
only the roots, fixture routes and the GitHub link preview (a deliberate 350ms
delay) render one;
[`tooltip-provider-root.exceptions.json`](../lint-rules/rules/tooltip-provider-root.exceptions.json)
lists each exception and its reason. Tests that mount a component directly wrap
it in a provider.

Raw `<button>`s are for rows, overlay hit targets and primitive internals; a raw
button that shows only an icon (also in a wrapper, or beside `sr-only` text) is
an `IconButton` instead. Their keyboard focus uses the `focus-ring` utility
described below. Pressed toggles use `Toggle`.

The `factory/button-icon-size`, `factory/button-size-variant`,
`factory/icon-button-tooltip`, `factory/tooltip-provider-root` and
`factory/focus-ring` lint rules enforce this ([rules](../lint-rules/rules/)).

## Radius and icon sizing

Radii come from the theme's `--radius` (0.375rem) through the `rounded-*`
tokens. Pick the token by what the element is:

| Token          | Radius | Use                                                                                                        |
| -------------- | ------ | ---------------------------------------------------------------------------------------------------------- |
| `rounded-sm`   | 2px    | Rows and marks inside another surface: menu, select and tree rows, `Kbd`, focus targets around inline text |
| `rounded-md`   | 4px    | Controls and small surfaces: buttons, inputs, badges, status chips and labels, popovers, output blocks     |
| `rounded-lg`   | 6px    | Cards, panels, dialogs and board columns                                                                   |
| `rounded-full` |        | Dots, avatars, pills and switches                                                                          |

Bare `rounded` is Tailwind's fixed 0.25rem: it matches `rounded-md` today but
does not follow `--radius`, so code uses a token instead. The
`factory/radius-scale` lint rule rejects it and its bare side forms such as
`rounded-t`. Avoid arbitrary radii such as `rounded-[4px]`.

A square element, an icon above all, takes one `size-*` class rather than an
equal `h-*`/`w-*` pair. Like `Button`, the menu, select, command and tab items,
toggles, input groups and `Kbd` size every svg inside them that has no `size-*`
class (`[&_svg:not([class*='size-'])]`), so an `h-3 w-3` icon in a menu item
renders at the item's 16px while a `size-3` one keeps 12px. Leave an item's own
icon unsized; a shared component with a fixed size, such as a status chip's
icon, keeps it wherever it is placed. A shared icon that should instead follow
its host control's icon size, such as `Spinner`, keeps its `h-*`/`w-*` pair and
is listed in
[`size-utility.exceptions.json`](../lint-rules/rules/size-utility.exceptions.json).
`factory/size-utility` rejects an equal `h-*`/`w-*` pair with a length value in
`src/client` and `src/components`, outside tests; keyword pairs such as
`h-full w-full` pass.

## Disclosures, output and copy

Show-and-hide sections use `Disclosure` from
`src/client/components/disclosure.tsx`, built on `Collapsible`: one summary
button with the shared chevron and `focus-ring`. Closed content stays mounted
and hidden, as in `<details>`; `lazy` mounts it only while open. A trigger
placed away from its content composes `DisclosureRoot`, `DisclosureTrigger`,
`DisclosureContent` and `DisclosureChevron`. `factory/no-raw-details` rejects
`<details>` in `src/client`, outside tests and stories.

Preformatted tool output, commands and raw JSON use `OutputBlock` from
`src/client/components/output-block.tsx`, with a `tone` and a `maxHeight` (no
cap by default, or `xs`, `sm`, `md` or `lg`); `factory/no-raw-pre` enforces it
in `src/client/features/chat/agent-activity`, outside tests and stories. Code
viewers, terminals, diff lines and log panels keep their own `<pre>`. A copy
action is `CopyButton` from `src/client/components/copy-button.tsx`: labelled or
icon-only, with a check while copied and a polite announcement.

## Keyboard focus

Buttons, links, form fields, toggles, tabs, sliders, resize handles, close
buttons and sidebar items show one focus: the `focus-ring` utility from
`src/client/globals.css`, a solid 2px ring in the theme's `--ring` color. The
primitives among them use it in place of upstream's 3px half-opacity ring and
its `focus-visible:border-ring` and destructive or invalid ring tints; an
invalid field keeps its destructive border. Add `focus-visible:ring-inset` where
an outer ring would be clipped, and `focus-visible:ring-offset-2` to set the
ring off the control, as tab panels and dialog close buttons do.

A stretched link, whose `::after` covers its card or row, uses
`focus-ring-stretched`: the ring is drawn inset on the pseudo-element, so the
card's `overflow-hidden` does not clip it.

Two kinds of control keep their own focus treatment:

- Items in lists that move a highlight rather than tab focus (`Select`,
  `DropdownMenu`, `ContextMenu` and `Command` items, and the `Command` input)
  keep `focus:`/`data-[highlighted]`/`data-[selected=true]` background styling
  with the `highlight-outline` utility in place of upstream's `outline-hidden`.
  `Popover` content panels keep `outline-hidden`.
- Composite widgets that ring their container (`TabButton`, `InputGroup`) keep
  their `has-[…]`, `group-*` or `data-*` rings, at the same 2px width and
  `--ring` color.

Forced-colors mode removes box-shadow rings and background highlights, so these
utilities also set a transparent 2px outline, which that mode paints in the
system color. They set it only while focused or highlighted: an outline set on
an unfocused element would show on every control in that mode, as the old
unconditional `focus-ring` outline and upstream's `outline-hidden` on menu items
did.

`factory/focus-ring` checks `src/client` and `src/components`. Under
`focus-visible:` or `focus:`, also behind stacked or arbitrary variants
(`focus-visible:after:`, `focus-visible:[&>svg]:`), it rejects a ring width
(`ring`, `ring-1`…, `ring-[3px]`) and every outline utility: `outline`,
`outline-none`, `outline-hidden`, widths, styles, colors, `outline-offset-*` and
arbitrary values. Ring colors, `ring-0`, `ring-inset` and `ring-offset-*` pass,
as do unprefixed outline classes and focus styles behind `has-[…]`, `group-*` or
`peer-*`.

## Page shell

Every top-level page renders inside `PageShell` from
`src/client/components/page-shell.tsx`, which owns the page's one `<h1>`, an
optional description, the actions slot and the padding (`PAGE_PADDING`,
`p-3 md:p-6`). Pick the variant by what the page holds:

- `content`: forms, tables or cards in one scrolling, padded column, such as
  Projects, Add project and Settings. Pass `className` for a maximum width.
- `tool`: a full-height working surface, such as Automations and Reviews. The
  title row is a bar across the top; the content fills the rest, owns its
  scrolling and pads its panes with `PAGE_PADDING`.

The app header is navigation: its breadcrumb or title says where you are. A page
never shows its name twice, so pass `hideTitle` when the header already names
the page; the `<h1>` stays for assistive technology and the description and
actions stay visible. Pages the header does not name, such as Add project and
Page not found, show the title. Headings inside a page start at `<h2>`; a
section's title, such as an automation's name above its details, is
`PageSectionTitle`. Side panels use `PanelHeader`. `factory/no-raw-h1` rejects
`<h1>` in `src/client` outside the shell, tests, stories and the files in
[`no-raw-h1.exceptions.json`](../lint-rules/rules/no-raw-h1.exceptions.json),
such as a Playwright fixture that renders without the app shell.

## Touch and keyboard action visibility

Secondary actions use the `hover-reveal` utility from `src/client/globals.css`.
It hides actions only at desktop widths with a fine pointer, hover support, and
no coarse pointer (the shared `mouse-only` variant), and reveals them when their
parent `group` is hovered or contains keyboard focus. On touch devices
(including wide tablets) and narrow screens, actions remain visible, including
hybrid devices with both touch and a mouse. Sidebar action hit-area expansion
follows the same rule. Use this for card, message, screenshot and tab actions
rather than unconditional `opacity-0` or width-only hover rules. Named sidebar
and scrollbar groups use equivalent pointer media queries.

The `Shared/HoverActions` Storybook story and
`pnpm test:e2e:mobile e2e/hover-actions.spec.ts` exercise these states.

## CSS and dependencies

Vite and Storybook use `@tailwindcss/vite`; there is no parallel PostCSS
pipeline or legacy JavaScript Tailwind configuration. CSS uses `tw-animate-css`
alone. Typography and animation CSS packages are development dependencies
because Vite compiles their output into the distributed frontend. The PostCSS
security override still applies to transitive versions.

Removed 18 unused catalog files and 15 direct dependencies, including their Knip
exclusions. Generate components when needed instead of retaining an unused
catalog.

## Future refreshes

Use the [CLI diff workflow](https://ui.shadcn.com/docs/cli) to inspect changes:

```sh
pnpm dlx shadcn@latest add button --diff
```

Review and merge changes with the local adaptations above. Do not blindly
overwrite all wrappers or switch component libraries. Keep `rsc: false` and omit
Next.js client/server directives.

Run the root AGENTS.md checks, `pnpm knip`, `pnpm build`, and
`pnpm build:storybook`. The `UI/Primitives`, `UI/Button`, `UI/Badge`, and
`UI/Dialog` stories cover the refreshed controls. `UI/PrimitivesAccessibility`
adds browser regressions for menu padding, keyboard focus, themed sliders, and
sheet headings. Check light/dark themes, narrow screens, keyboard interaction,
overlays, and reduced motion. The co-located primitive and persistence tests
protect behavioral contracts.
