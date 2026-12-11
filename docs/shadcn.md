# Maintaining shadcn components

`src/components/ui/` holds source copies of
[new-york-v4 registry](https://ui.shadcn.com/r/styles/new-york-v4/button.json)
components, so bumping package versions does not update them. Only registry
components live there; app components built from them, even widely used ones,
live in `src/client/components/`. Pass app-specific UI into a primitive through
props.

## Local adaptations

Keep these when refreshing:

- Individual `@radix-ui/react-*` imports, never the `radix-ui` umbrella, which
  would install primitives removed by the dependency cleanup. Label, Separator,
  Toggle, Progress and Slider wrap native elements instead of Radix.
- The application theme, compact cards and dialog spacing, semantic status
  badges (following [status colors](status-colors.md)), the Badge `count` size,
  tooltip delay and offset, and full-width popper selects. Messages use the
  app's `StatusCallout`, not the upstream `Alert`.
- Default sizes stay overridable through `className`.
- ScrollArea's `viewportRef`, viewport `onScroll` and `smoothScroll`: the file
  and diff viewers depend on them.

## Buttons, icon buttons and tooltips

`Button`'s `size` sets the icon size too, so icons inside a `Button` carry no
size classes: its `[&_svg:not([class*='size-'])]` selector outranks `h-*`/`w-*`
utilities, so an `h-3 w-3` icon class is silently ignored.

| Size                       | Use                                               |
| -------------------------- | ------------------------------------------------- |
| `xs` / `icon-xs`           | Dense row and card actions                        |
| `compact` / `icon-compact` | Toolbars, composer controls, pane headers         |
| `sm` / `icon-sm`           | Header controls and secondary actions             |
| `default` / `icon`         | Forms and dialogs                                 |
| `lg` / `icon-lg`           | Prominent calls to action                         |
| `inline`                   | Text actions within a line, with `variant="link"` |

Fixed-shape controls that render as buttons (switches, checkboxes, radios) are
exempt from the 36px coarse-pointer minimum, so they must provide their own
touch affordance. Tooltips render under one `TooltipProvider` at the app root: a
nested provider without props resets the open delay to Radix's 700 ms default.
Pressed toggles use `Toggle`.

## Radius and icon sizing

| Token          | Use                                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| `rounded-sm`   | Rows and marks inside another surface: menu, select and tree rows, `Kbd`, focus targets around inline text |
| `rounded-md`   | Controls and small surfaces: buttons, inputs, badges, status chips and labels, popovers, output blocks     |
| `rounded-lg`   | Cards, panels, dialogs and board columns                                                                   |
| `rounded-full` | Dots, avatars, pills and switches                                                                          |

Avoid arbitrary radii such as `rounded-[4px]`. Menu, select, command and tab
items size every svg without a `size-*` class, like `Button`, so leave an item's
own icon unsized.

## Disclosures, output and copy

Outside chat agent activity, where `OutputBlock` is enforced, code viewers,
terminals, diff lines and log panels keep their own `<pre>`. A copy action is
`CopyButton`.

## Keyboard focus

Focusable controls use the `focus-ring` utility. Lists that move a highlight
rather than tab focus (`Select`, `DropdownMenu`, `ContextMenu` and `Command`
items, and the `Command` input) use `highlight-outline` instead, and composite
widgets that ring their container (`TabButton`, `InputGroup`) keep their own
rings at the same width and color. Add `focus-visible:ring-inset` where an outer
ring would be clipped, and `focus-visible:ring-offset-2` to set the ring off the
control, as tab panels and dialog close buttons do. A stretched link, whose
`::after` covers its card or row, uses `focus-ring-stretched`.

## Page shell

Every top-level page renders inside `PageShell`, which owns the page's one
`<h1>`. Use `content` for forms, tables or cards in one scrolling column, and
`tool` for a full-height working surface whose content owns its scrolling. A
page never shows its name twice: pass `hideTitle` when the app header already
names the page. Headings inside a page start at `<h2>`; side panels use
`PanelHeader`.

## Touch and keyboard action visibility

Secondary actions use the `hover-reveal` utility, not unconditional `opacity-0`
or width-only hover rules: it hides them only for a fine, hovering pointer at
desktop widths, so touch and hybrid devices always see them.

## Future refreshes

Inspect changes with `pnpm dlx shadcn@latest add <component> --diff` and merge
them with the adaptations above; do not overwrite all wrappers or switch
component libraries. Then run `pnpm knip`, `pnpm build` and
`pnpm build:storybook`, and check the `UI/Primitives`,
`UI/PrimitivesAccessibility`, `UI/Button`, `UI/Badge` and `UI/Dialog` stories in
light and dark themes, narrow screens, keyboard use and reduced motion.
