# Keyboard shortcuts

Press `?` outside a text field to open the keyboard reference. Search (`⌘K` on
macOS, `Ctrl+K` elsewhere) also lists commands available on the current screen.
Commands share handlers with keyboard shortcuts.

- `⌘B` / `Ctrl+B`: toggle the sidebar.
- `⌘P` / `Ctrl+P`: switch workspace or project, from any page. The switcher
  lists up to five recently visited workspaces from any project first, so `⌘P`
  then `Enter` returns to the previous workspace even in another project. Then
  come the current project's other workspaces, the other projects (`Enter` opens
  a project's board), and each other project's workspaces, in sidebar order.
  Typing searches all of them by name, branch, issue identifier, PR number or
  project name, including fuzzy name matches such as `fxlg` for "Fix login";
  `factory login` finds the login workspace in the factory project. Other
  projects' lists load when the switcher opens. Press `⌘P` again or `Esc` to
  close. The shortcut replaces the browser's Print. In a focused terminal `⌘P`
  still opens the switcher, but Ctrl+P stays with the shell.
- `Alt+↑` and `Alt+↓` (Option on Mac) move one row up or down through Needs
  attention, Working and Done in sidebar order, wrapping at either end. With the
  sidebar open, these work even in drafts, inline prompts, menus and terminals.
  Modal dialogs keep their own keys. Hide the sidebar with `⌘B` or `Ctrl+B` to
  use Option arrows for text editing or terminal commands.
- `Shift+↑` and `Shift+↓` also move through workspaces outside text fields and
  in an empty chat composer.
- `Alt+Shift+↑` and `Alt+Shift+↓` visit the previous or next item in Needs
  attention, including recovery steps and other chats in the current workspace.
- `Alt+Shift+Enter` marks the current item done and advances to the next one in
  Needs attention.
- `Alt+[` / `Alt+]`: previous / next chat.
- In a focused terminal on macOS, Option+Left and Option+Right move by a word in
  shells that bind Meta+B and Meta+F to word movement.
- `Esc` leaves the composer and keeps your draft. If a suggestion menu is open,
  the first press closes it. Press `/` outside a text field to resume typing.
- `Alt+Shift+P`: toggle planning; `Alt+Shift+E`: toggle thinking; `Alt+Shift+Q`:
  open quick actions when those controls are available.

The browser keeps `Mod+Shift+P`, `Mod+Shift+T`, `Mod+Shift+A` and `Ctrl+Tab`
(`Mod` means Command on macOS and Ctrl elsewhere).

Tab bars have one Tab stop. Left/Right and Home/End move focus; Enter/Space
select the focused tab. Delete (the Mac Backspace key) closes a focused tab when
it offers a close action, with the existing confirmation when it has active work
or queued messages. Close controls sit beside their tabs, never inside the tab
control. Selection tab bars (workspace chats and open files, desktop right-panel
tools, log sources, and Logs with the terminals) render `TabList` and
`TabButton` from [`tab-button.tsx`](../src/client/components/tab-button.tsx),
which own this behavior. Tabs that switch panels, such as the PR detail panel
and the mobile tool switcher, use the shadcn `Tabs` (Radix).
`factory/no-raw-tab-role` rejects `role="tab"` and `role="tablist"` written
anywhere else ([rule](../lint-rules/rules/no-raw-tab-role.mjs)).

Workspace shortcuts that include Shift leave text selection intact when the
composer contains text or attachments. Plain keys yield to text fields,
typeahead widgets and modal dialogs. `?` and `/` remain available on ordinary
buttons and links. Alt brackets yield to text fields for punctuation entry.
Search and sidebar toggling remain available in terminals. Review approval
requires Shift+A. Modifier combinations such as `⌘D` do not invoke review
actions.

Definitions live in `src/client/lib/shortcut-definitions.ts`; matching, platform
labels and context guards are in `keyboard-shortcuts.ts`. Feature handlers
register through `useShortcut` from the shortcuts feature. The help sheet,
tooltips, accessible key labels and command palette use those same definitions.
Add a registry definition and context tests when adding a shortcut.
