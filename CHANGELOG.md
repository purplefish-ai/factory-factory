# Changelog

All notable changes to Factory Factory will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [0.6.0] - 2026-12-28

**Upgrading from 0.5.18 or earlier:** queued messages in those versions live
only in memory. Pause new submissions and
[drain the running server](CONTRIBUTING.md#upgrading-a-server-with-in-memory-prompt-queues)
before updating. Automatic rollback stops once the live database or update
snapshot contains the new prompt schema.

### Added

- Keep accepted messages and their attachments across server restarts, and send
  them when the session is ready, even with no browser open. When delivery is
  uncertain, the session pauses and lets you continue without resending or send
  again (#3652).
- Retry queued messages after agent delivery failures, show delivery status in
  chat, and offer recovery when a provider conversation is missing (#3660).
- Switch to any project or workspace with `⌘P` / `Ctrl+P`, with recently visited
  workspaces first and fuzzy name matching (#3582, #3585, #3591).
- Move through workspaces from the chat composer, drafts and terminals with
  Option/Alt + Up and Down, step through Needs attention with Shift added, and
  mark an item done and advance with Alt+Shift+Enter (#3573, #3579, #3581,
  #3587).
- Start adversarial reviews of child workspaces' open PRs from a parent agent or
  the **Review children** button, see each review's status, and set how many run
  at once in Settings (#3604, #3632).
- Let parent agents wake child workspaces that have unhandled mail (#3670).
- Trace automation events to their decisions, runs and workspaces in a new
  Events view (#3602).
- Group bursts of Slack messages by thread, sender or channel before an
  automation evaluates them (#3603).
- Choose whether a new scheduled automation runs immediately or waits for its
  first scheduled time (#3598).
- Download files from the file viewer, including binaries it cannot preview
  (#3583).

### Changed

- Replace Waiting with **Needs attention**, listed first on the board, sidebar
  and phone drawer. It collects questions, approvals, decisions, errors, PRs
  that need action, changes without a PR, and standalone answers until you reply
  or select **Mark done** (#3571, #3574, #3576, #3577, #3579, #3590, #3600,
  #3618).
- Sort Done by when each workspace finished, collapse it in the sidebar by
  default, and remember whether it is expanded for each project (#3579, #3588,
  #3592).
- Redesign board cards around the title, one status line and the next action
  (#3589, #3596, #3601, #3654).
- Show running agents with a moving cyan indicator, and show Needs attention and
  Working counts as matching colored badges across navigation (#3584, #3586,
  #3593, #3595).
- Explain automation types and when they start on the empty Automations page
  (#3599).
- Use the same model and thinking labels before and after a session starts
  (#3673).
- Group repeated provider errors in chat and repeated entries in server logs
  (#3660).
- Speed up long archived transcripts, subagent refreshes, search, file mentions,
  workspace selection, streaming chat and diff scrolling (#3657, #3672).
- Reconnect stalled WebSockets faster when the server is reachable (#3658).
- Refuse to start a second server on the same database or worktree directory,
  and confirm that a previous agent process has exited before replacing it
  (#3650, #3651).
- Stop accepting new messages while an update starts, cancel the update if any
  are still queued, and refuse automatic rollback to a version that cannot read
  the database (#3649).
- Refuse to start when Factory Factory and Prisma load different copies of
  `better-sqlite3` (#3661).
- Update Claude ACP to 0.119.2 with the Claude Agent SDK 0.3.355, Codex ACP to
  2.18.0 with Codex 0.180.0, Mermaid to 13, and other eligible dependencies
  (#3682).

### Removed

- Remove the unused Claude request limiter with its API usage panel, admin
  procedures (`getSystemStats`, `updateRateLimits`, `getApiUsageByAgent` and
  `resetApiUsageStats`) and settings (`CLAUDE_RATE_LIMIT_PER_MINUTE`,
  `CLAUDE_RATE_LIMIT_PER_HOUR`, `RATE_LIMIT_QUEUE_SIZE` and
  `RATE_LIMIT_QUEUE_TIMEOUT_MS`) (#3636).

### Fixed

- Accept follow-up messages right after stopping a response (#3671).
- Restore the chat scroll position when switching workspaces, and put the caret
  at the end of a restored draft (#3575, #3653).
- Stop pending image retries from resending in a chat you have left and reopened
  (#3619).
- Keep a delayed PR update from completing a Linear issue after a newer PR has
  opened (#3624).
- Stop showing failed or stopping sessions as working, and keep provider errors
  visible after reconnecting (#3628).
- Show raw Codex file citations as links to workspace files (#3633).
- Skip empty thinking rows when reloading Claude history (#3681).
- Send settings for background Claude calls, such as workspace summaries, over
  stdin instead of the command line, which also stops a Claude Agent SDK
  deprecation warning in the server log (#3684).
- Return 404 for missing hashed assets instead of the app's HTML page (#3580).
- Keep launch buttons visible in narrow layouts and show accurate messages in
  empty board columns (#3597).

### Security

- Open workspace files through their resolved path so a symlink swapped in after
  validation cannot expose files outside the worktree (#3583).
- Update the locked versions of mysql2 to 3.27.0, Hono to 4.13.28 and
  postcss-selector-parser to 7.2.1 to address published advisories (#3682).

## [0.5.18] - 2026-12-14

### Added

- Show GPT-6.3 Astra in the Codex model picker (#3553).
- Open existing Claude and Codex conversations from workspace history, with a
  read-only preview of saved conversation text (#3526, #3529).
- Show cumulative session cost in the chat usage popover, show provider session
  notices as chat toasts, and sync chat renames to providers that support it
  (#3527, #3528, #3532).
- Show the pending request's icon on the Waiting column, section and sidebar
  labels while a workspace needs an answer (#3568).
- Add Workspace MCP tools for agents to link pull requests, and recover missing
  PR links from workspace sessions (#3534, #3535).
- Suspend idle agent sessions to free their processes; the next message, mail or
  PR update resumes them (#3520, #3521).

### Changed

- Turn PR updates on by default for new workspaces (#3523).
- Open the board from the project name in the desktop header (#3517).
- Keep merged or closed workspaces with running background processes in Waiting
  (#3519).
- Support ACP v1 subagent lifecycle events, identified checklist and Markdown
  plans, and session options for launch settings (#3525, #3530, #3533).
- Shorten the phone board's new-workspace button to "New", use border-only hover
  for issue cards, and show every character in monospace text without ligatures
  (#3518, #3522, #3565).
- Reduce renders in the chat transcript, Kanban board, and project and
  autocomplete selection (#3562, #3563, #3564).
- Update Claude ACP to 0.116.0 with the Claude Agent SDK 0.3.337, Codex ACP to
  2.14.1 with Codex 0.177.3, and other eligible dependencies, including tRPC and
  React Router (#3552, #3553, #3556, #3557).

### Fixed

- Keep nested menu submenus on screen on narrow viewports (#3558).
- Keep cached refreshes from delaying PR check updates (#3524).

### Security

- Stop sending `Access-Control-Allow-Credentials` from the CORS middleware
  (#3536).
- Update ws to 8.23.2 to address denial-of-service advisories (#3554).

## [0.5.17] - 2026-12-08

### Added

- Configure multiple Claude profiles and use quota-aware Auto selection for
  sessions (#3512).
- Create projects from a name, with an optional GitHub repository (#3503).
- Create reaction automations directly from Slack setup and follow the new Slack
  setup guide (#3430).
- Paste clipboard images into chat composers using compact suggestions (#3493).

### Changed

- Apply session configuration changes during active turns and color the usage
  indicator based on the plan limit closest to being reached (#3511, #3509).
- Remove Quick Chat from the Kanban board and use more compact question choices
  on mobile (#3492, #3491).
- Standardize page and panel headers, timestamps, focus styling, and shared
  controls across the app (#3431, #3432, #3435, #3438, #3439, #3442, #3443,
  #3446, #3454, #3482).
- Render Markdown through Streamdown, render agent widgets locally, and use
  native date inputs and relative time formatting (#3437, #3464, #3466, #3469,
  #3481).
- Remove the bundled Prisma Studio command (`ff db:studio`) and move the Prisma
  CLI to development dependencies (#3458).
- Update Claude ACP to 0.114.0 and the Claude Agent SDK to 0.3.333. Add sandbox
  coverage for Claude provider subagents (#3465, #3496, #3508).
- Consolidate JavaScript and TypeScript linting in Oxlint, expand rule coverage,
  and enforce client layering (#3426, #3451, #3479, #3484, #3487, #3488, #3489,
  #3490).
- Update Storybook, Vite's React plugin, resizable panels, lint-staged and
  SuperJSON, and reduce runtime dependencies (#3423, #3459, #3470, #3471, #3473,
  #3475, #3476, #3477, #3480, #3497).

### Fixed

- Preserve the shape of switches and other fixed-shape controls on touch screens
  (#3514).
- Keep workspace setup retries responsive and show setup output for
  `factory-factory.json` (#3510, #3445).
- Stabilize the initial chat frame, refresh closed sessions, archive their
  widgets, and clear stale Codex hook activity (#3424, #3445, #3495, #3501).
- Recover PR links from Claude subagent commands, show consistent issue and PR
  links in the sidebar and board, and wait for the ACP process group to exit
  when stopping a session (#3429, #3444, #3456).
- Restore keyboard scrolling after clicks, fix a React 19 theme error, keep
  internal props off rendered code, and delay the reconnect banner when
  returning to the app (#3452, #3462, #3494, #3506).
- Count idle chats in workspace session badges, name the busiest workspace, size
  the Kanban loading skeleton, and preserve prompt focus while saving settings
  (#3453, #3504, #3507).
- Start terminals on macOS when install scripts are disabled and allow
  `node-pty` to build during Linux in-app updates (#3468, #3483).

### Security

- Audit the dependency graph installed by npm users before publishing. Reduce
  install-script approvals and route shared Git hooks through the current
  worktree (#3463, #3467, #3478).
- Update cross-spawn, DOMPurify and minimatch to address dependency advisories
  (#3460, #3461, #3472).

## [0.5.16] - 2026-12-02

### Added

- Start workspaces from configured Slack emoji reactions. Agents can read the
  linked thread and reply when permitted. Slack can notify the reactor about
  questions and run outcomes (#3394).
- Continue an existing workspace session by replying in its linked Slack thread
  when follow-ups are enabled (#3400).
- See Codex hook activity while a turn is running and hook notices in the chat
  transcript (#3420).

### Changed

- Queue workspace setup one at a time by default, prioritize manual launches and
  retries, and show where each workspace is in the queue (#3397).
- Combine Send and Stop in the chat composer, align workspace tab heights, and
  compact the Ratchet control in the issue launch sheet (#3395, #3396, #3418).
- Add inline A2UI cards to the development sandbox, including interactive test
  review cards with filters and follow-up drafts (#3398, #3399).
- Strengthen checks for Prisma write ownership, Slack application wiring,
  concurrent backups, packed server startup and teardown, and chat after a
  restart. Add a pre-PR review recipe and stabilize widget renderer tests
  (#3401, #3402, #3403, #3404, #3405, #3406, #3408).
- Update Storybook, Node.js types, Playwright, resizable panels, and
  tailwind-merge (#3385, #3386, #3387, #3388, #3389).

### Fixed

- Resume interrupted workspace archives from saved checkpoints and prevent stale
  attempts from overwriting newer archive state (#3407).
- Apply project factory configuration saved in Admin to existing workspace
  worktrees (#3412).
- Resume Codex sessions with the saved model and treat provider exits during an
  intentional stop as expected (#3414, #3415).
- Keep ACP history replay from rerunning tool interceptors and reject question
  validation ranges whose minimum exceeds their maximum (#3410, #3411).
- Skip Slack verification messages that already have thread replies (#3417).
- Keep the header visible while creating a workspace (#3419).

### Security

- Keep browser origin checks enabled for `ff proxy` launches (#3416).
- Update cross-spawn, glob, and minimatch and patch the Zod 3 version used by
  A2UI to address dependency advisories (#3409).

## [0.5.15] - 2026-11-28

### Added

- Run `ff backup` to back up the SQLite database, encryption key and Codex
  accounts while the server is running (#3341).
- Search workspace files by fuzzy filename or path (#3328).
- See when the agent is compacting context above the chat input (#3355).

### Changed

- Support Node.js 24 alongside Node.js 26.8.1 and later, recover stale `npx`
  installations on first launch, and bundle the Prisma adapter against the
  packaged SQLite driver (#3331, #3332).
- Match workspace logs to the active theme, compact the terminal tabs, and
  remove the first-workspace prompt from the board (#3329, #3333).
- Update the Slack Socket Mode and Linear SDKs, resizable panels, Vite,
  Storybook and CodeQL (#3373, #3374, #3375, #3376, #3377, #3378).
- Verify packed CLI startup and workspace turns, test upgrades from the last
  published database, and generate GitHub releases from verified npm provenance
  (#3330, #3337, #3346, #3347, #3350).
- Expand sandbox smoke coverage for chat, permissions, archiving and server
  restarts, run it in two CI shards, keep a CI verdict for each push to `main`,
  and check Claude, Codex and GitHub CLI parsers against recorded output (#3335,
  #3342, #3349, #3353, #3356, #3362, #3364, #3365, #3371, #3379, #3380, #3381).
- Record the architecture consolidation plan, document repository checks, and
  tighten runtime and service boundary checks (#3334, #3348, #3351, #3352,
  #3354).

### Fixed

- Keep retrying lost connections and show their status in one app-wide banner
  (#3345).
- Stop database migrations when the pre-migration backup fails unless explicitly
  overridden. For in-app updates started from this release onward, keep the
  updater's database snapshot if migrations were pending and the migration
  produced no backup (#3336, #3382).
- Forward live child tool results after a session resumes and link workspace PRs
  created through the GitHub connector or compound shell commands (#3338,
  #3339).
- Report physical RAM usage on macOS (#3366).

### Removed

- Retire the desktop app and Docker image. Use
  `npx factory-factory@latest serve` to run Factory Factory (#3343, #3344).

## [0.5.14] - 2026-11-26

### Added

- Select and archive multiple workspaces from the Kanban board (#3317)
- Clean up merged branches from archived workspaces and prune archive snapshots
  and deleted-branch pins from System Settings (#3314, #3320)
- See answered questions in the session transcript (#3313)

### Changed

- Use more compact forms for agent questions (#3312)
- Show automation run history using Kanban cards (#3323)
- Move archived worktrees to trash and reclaim disk space in the background
  (#3315)

### Fixed

- Preserve worktree changes when archiving, show incomplete archives on the
  board and in archive dialogs, and automatically retry interrupted archives
  (#3316, #3318, #3319)
- Keep asynchronous Codex question replies consistent when replaying sessions
  and leave replayed subagent completion times unknown (#3325, #3326)
- Open temporary file links in the workspace viewer on supported hosts (#3324)
- Remove the gap above mobile Kanban tabs and center tab close icons in their
  touch targets (#3321, #3322)

## [0.5.13] - 2026-11-23

### Added

- Show agent provider notices in the session transcript (#3276)

### Changed

- Reduce chat reload and reconnect traffic by reusing cached images and
  configuration, sending requested replay data only to the requesting viewer,
  and skipping unchanged slash-command scans (#3298, #3303, #3308)
- Resize large still-image attachments in the browser before upload. The 10 MB
  limit applies after resizing (#3297)
- Speed up chat by reusing recently viewed idle sessions and reducing database
  work when accepting, dispatching and processing messages (#3307, #3309, #3310)
- Reduce bandwidth by compressing tRPC responses and large chat, snapshot and
  log WebSocket messages, sending only new host load samples during steady
  polling, and shrinking settings and issue list responses (#3294, #3295, #3296,
  #3301, #3305)
- Reduce duplicate workspace reads and idle polling by using live workspace
  snapshots to keep project, session and run-script data current (#3300, #3302,
  #3304)
- Load the Quick Chat transcript renderer when Quick Chat first opens, reducing
  the JavaScript downloaded when opening the Kanban board (#3299)
- Reduce database reads during PR update delivery and prune obsolete delivery
  records and payload data (#3290, #3291, #3292)
- Update the Claude Agent SDK, SQLite driver and development tooling, and make
  test fixtures wait for explicit events (#3272, #3273, #3274, #3275, #3282,
  #3283, #3284, #3285, #3286)

### Fixed

- Preserve message boundaries, tool results, reasoning and queued messages
  across live Agent Client Protocol (ACP) updates, dispatch and transcript
  replay (#3277, #3278, #3279, #3280, #3281)
- Prevent missed, stale and duplicate PR updates across new commits, reopened
  PRs and unreadable stored observations. Consolidate CI failure notices per run
  (#3288, #3289)
- Restore Option–Left Arrow and Option–Right Arrow word movement in terminals on
  macOS (#3293)

### Security

- Keep the encrypted Deepgram API key out of browser settings responses (#3306)
- Patch Prisma Config's Effect dependency to address GHSA-7589-6fvf-x4pw (#3287)

## [0.5.12] - 2026-11-17

### Changed

- Update agent SDKs, UI virtualization, Storybook and development tooling
  dependencies (#3265, #3266, #3267, #3268, #3269, #3270)
- Update pnpm setup and Docker login actions (#3263, #3264)

### Fixed

- Show GPT-6.2 Sol and Astra in the model picker by updating the bundled Codex
  runtime (#3270)
- Keep pinned chat context tied to the request above the current reading
  position when scrolling through conversation history (#3262)

## [0.5.11] - 2026-11-14

### Added

- Show host CPU and memory percentages in the header, with recent history and a
  breakdown of the workspaces, apps and processes using the machine (#3218,
  #3260)
- Keep the latest user request visible while scrolling through chat (#3216)
- Add an isolated application sandbox with scripted Codex scenarios and a
  browser smoke test for verifying changes (#3207, #3208, #3228, #3232, #3233,
  #3236)
- Add agent workflow metrics and weekly reports, guidance checks and recipes for
  common development tasks (#3200, #3204, #3206, #3224, #3255, #3256, #3257,
  #3259)

### Changed

- Align warning banner icons, messages and controls across the UI (#3214)
- Clarify service capsule APIs and module boundaries, and move subsystem
  guidance closer to the code it describes (#3212, #3222, #3231, #3234, #3235,
  #3237, #3241, #3251, #3252, #3253)

### Fixed

- Fence stale run-script work and keep execution ownership through cleanup and
  stop (#3202)
- Restore image previews in the workspace file viewer (#3215)
- Rediscover pull requests after switching a workspace's branch (#3223)
- Focus new workspace prompts after their drafts load and preserve mobile board
  section navigation (#3227)
- Stop the CLI's child process when a signal arrives during startup (#3246)

### Security

- Update Hono and its Node.js server adapter to address Dependabot
  vulnerabilities (#3196)

## [0.5.10] - 2026-11-13

### Added

- Add Enable, Pause, Reset source and Delete controls for event automations,
  with GitHub issue reopen events and natural-language event filters (#3177,
  #3180, #3181, #3183, #3184, #3187, #3190)
- Add Slack Socket Mode event intake behind an opt-in gate, app-level token
  storage, channel activation by test message, bounded conversation context and
  file shares for event runs (#3178, #3185, #3188, #3191)
- Show event automation runs, event explanations and workspace links, with
  paginated history, run recovery and an explicit abandon action when stopping
  cannot be confirmed (#3179, #3189, #3192, #3193)

### Changed

- Keep the CLI's minimum supported Node.js version separate from the development
  version pin (#3170)

### Fixed

- Review attached pull requests against their own checkout when available, with
  a consistent PR snapshot and a diff-only fallback (#3080)
- Allow repeated adversarial reviews without finished reviews consuming session
  slots (#3095)
- Preserve thinking options across restarts and refreshes, and show cached
  launch options for every model without blocking launch (#3173, #3174)
- Give ACP session creation a separate, longer timeout so slow provider startup
  does not exhaust the initialization budget (#3175)
- Settle event automation runs after their child workspaces are at rest (#3182)
- Show the workspace name in the workspace header so renames appear immediately;
  the branch moves to the header's hover text (#3171)

## [0.5.9] - 2026-11-10

### Added

- Make the turn duration limit configurable in settings, with unlimited turns by
  default (#3145)
- Show subagent models in the main chat and side panel (#3093)
- Explain blocked PR update deliveries and offer a confirmed discard action to
  resume monitoring (#3114)

### Changed

- Rename Agents to Automations across the UI, MCP tools and public APIs, and
  default automations to explicit Auto review permissions (#3090, #3092, #3096)
- Label scheduled automation tool tabs Runs and align run history and recovery
  report terminology (#3168)
- Improve chat streaming and terminal responsiveness by batching chat deltas,
  keeping the composer stable, writing terminal output directly to xterm, and
  narrowing context subscriptions (#3120, #3124, #3130, #3161, #3163)
- Speed up workspace and session reads by skipping large blob columns, sharing
  provider history hydration, and caching launcher thinking levels (#3094,
  #3108, #3134, #3138)
- Reduce GitHub CLI polling overhead with cached health and review requests,
  fewer subprocesses, and backoff for stable pull requests (#3119, #3123)
- Serve compressed web assets to remote clients and self-host optional
  Appearance fonts (#3132, #3135)
- Standardize tabs, buttons, status indicators, settings sections, pending
  controls and browser state persistence across the UI (#3149, #3151, #3153,
  #3155, #3156, #3157, #3158, #3160)
- Rotate server logs by size and keep test runs out of the server log (#3122)
- Use consistent sentence case in tool activity summaries and provider icons for
  issue links (#3165, #3167)
- Simplify the context compaction divider with a centered label and dotted waves
  (#3169)

### Fixed

- Back up the database before migrations on every entry point and refuse
  production startup against a database migrated by a newer version (#3099,
  #3111)
- Coordinate session teardown and cancel queue retries during shutdown; prevent
  startup lease changes from blocking queue dispatch (#3100, #3110, #3131)
- Terminate leftover worktree processes, release attachments and setup logs, and
  prune undeliverable PR events when workspaces are archived (#3121, #3137,
  #3148)
- Keep pinned workspace renames from retaining a generated-name key (#3144)
- Prevent repeated Steer clicks while delivery is pending (#3125)
- Display query failures explicitly and contain rendering failures to the
  affected message or panel (#3146, #3147, #3150)
- Remove excess space below the mobile Kanban board (#3089)
- Explain when subagent browsing or history is unavailable instead of showing a
  blank tab (#3166)
- Fix the startup-script background process cleanup and bootstrap process ID
  race (#3140, #3152)

### Security

- Bind the backend to loopback by default and validate browser Origin and
  loopback Host headers for every tRPC procedure (#3102, #3112, #3118)
- Require a password for `ff proxy` by default; make explicit `--public` tunnels
  read-only and block chat, terminal and sensitive query access (#3128)
- Restore full access through password-protected tunnels with tunnel-origin
  validation, hardened session cookies and bounded password-attempt limits
  (#3142)

## [0.5.8] - 2026-11-06

### Changed

- Sort the Done column by latest message activity, newest first (#3073)
- Tighten mobile Kanban card control spacing (#3074)
- Record the supplied Socket security baseline and reviewed dependency
  dispositions, and add the latest Socket badge to the README (#3070, #3075)

### Fixed

- Select newly launched workspaces immediately while creation completes (#3076)
- Fix mobile Board tab stacking and use outlined count badges (#3068)

### Security

- Validate backend port probes and invoke port helpers without a shell (#3069)
- Exclude development files from production artifacts and verify the packaged
  output during publishing (#3071)
- Omit disabled fixture routes from production browser chunks (#3072)

## [0.5.7] - 2026-11-05

### Changed

- Show Working and Waiting counts for all active projects inside the project
  menu, open the menu by clicking the project name, and expand mobile project
  names when space permits (#3064, #3066)
- Reduce published runtime dependencies and constrain native-helper permission
  repair to the installed dependency and current platform (#3063)

### Security

- Verify published npm artifact integrity, provenance, version and source commit
  against the staged package before finalizing a release (#3059)
- Pin the container base image and executable downloads, ship a pruned
  production dependency graph, and publish image provenance and an SBOM (#3060)
- Enforce dependency release-age and trust policies with reviewed
  lifecycle-script approvals (#3062)
- Require code signing and Apple notarization for public macOS releases, and
  verify desktop release source and tag identity (#3061)

## [0.5.6] - 2026-11-05

### Changed

- Simplify the update banner and collapse manual restart instructions into an
  accessible disclosure (#3049)
- Refresh the README with the current application screenshot (#3050)

### Fixed

- Show sent messages immediately in the chat transcript while awaiting server
  confirmation (#3051)
- Clarify new-file markers in Changes and enumerate untracked files using Git
  ignore rules, including nested dependency directories (#3052)
- Prevent Linux backend stalls during startup and workspace archiving by keeping
  filesystem watches shallow, refreshing nested changes through bounded cache
  expiry, and suspending watchers throughout worktree deletion (#3054)

## [0.5.5] - 2026-11-05

### Changed

- Stack mobile Board columns as vertical sections with sticky section navigation
  and counts, and reveal the relevant section when creating a workspace (#3046)
- Place mobile navigation above page controls, simplify shared headers, and
  reserve touch target space in workspace family breadcrumbs (#3045, #3046)
- Balance two CI test shards using measured durations and reduce coverage
  aggregation setup while verifying complete, unique test reporting (#3044)
- Replace event fixture polling with provider notifications and drain background
  PR wakes before database teardown (#3043)

### Fixed

- Keep chat following new output through message bursts and mobile viewport
  resizing while preserving user scroll control through slow touch momentum
  (#3047)
- Preserve mobile composer focus and avoid stale Board section reveals (#3046)

## [0.5.4] - 2026-11-04

### Added

- Open agent localhost links and the Run button from other devices under
  `ff tailscale` by sharing the port through Tailscale Serve (#2924)
- Show dismissible release notices with supervised CLI updates, restart, and
  recovery controls (#2972, #2976)
- Guide `ff serve` users through missing prerequisites and offer fixes that
  require explicit acceptance (#2973, #2975)
- Add native desktop menus and restore window preferences (#2987)
- Add searchable commands, centralized keyboard shortcuts, accessible tab
  navigation, and a keyboard toggle for native planning modes (#2964, #2989)
- Add opt-in workspace completion notifications, per-session needs-input
  indicators, and workspace unread inbox counts across navigation (#2965, #2967,
  #2990)
- Rename chats inline, improve composer and setup access, and load older chat
  history when scrolling up (#2988, #2992)
- Recover periodic task configuration, workspace links, execution history, and
  automation definition bodies while keeping recovered scheduling and
  definitions disabled and historical runs inert (#2929, #2931, #2932, #2933)
- Make the ticket dispatch prompt configurable in Settings (#2974)
- Add persisted sort options for the Waiting Kanban column, synchronized across
  browser tabs (#3006)
- Open Claude sign-in directly from the CLI health banner (#3022)

### Changed

- `ff tailscale` no longer starts public cloudflared tunnels for run scripts
  (#2924)
- Smooth streamed Markdown with Streamdown and animate workspace tools and side
  panels (#2909, #2921)
- Unify sidebar and Board navigation, simplify workspace headers and quick
  actions, keep the IDE action in the overflow menu, and remove board-wide sort
  and workspace selection controls (#2948, #2977, #2982, #2985, #2995, #2998)
- Show compact working and waiting counts in Board navigation with hover and
  keyboard-focus labels, move the board filter into the top navigation, and hide
  the launch button while its creation form is open (#3005, #3014, #3016, #3019)
- Place sidebar Todo below workspace groups, move the right sidebar toggle after
  search, and keep workspace editor actions in the overflow menu (#3008, #3010,
  #3015)
- Group Settings into URL-addressable sections, scope project configuration,
  improve first-run setup and project navigation recovery, and group scheduled
  and event agent navigation (#2981, #2983, #2984)
- Expand project settings inline in the shared Settings layout, preserve project
  breadcrumbs in global settings, and remove the separate project settings
  screen (#3003, #3007, #3017)
- Unify navigation surfaces and header separators, match installed-window
  corners, keep terminal tabs compact, improve shared color contrast, and reduce
  the chat send button height (#3004, #3011, #3012, #3020, #3024)
- Load earlier chat messages automatically without history labels while
  preserving the reading position (#3001)
- Apply shared appearance and status tokens across PR, CI, review, Markdown,
  Mermaid, terminal, and setup-log surfaces; improve touch targets, accessible
  status indicators, and offline fonts (#2947, #2949, #2951, #2977, #2978,
  #2979, #2980, #2986)
- Standardize loading, empty, error, pending-action, and date displays, surface
  failed queries and mutations, and clarify autosave and destructive-action
  feedback (#2946, #2966, #2968, #2969, #2970)
- Align server logs with Settings and hide the sidebar Todo section when no
  assigned issues are available (#2996, #2999)
- Unify PR polling policy and CLI child supervision with bounded shutdown; make
  `ff build` use the canonical production pipeline and separate checkout Prisma
  generation from packaged installation (#2902, #2911, #2912, #2917)
- Add staged unused-code and production reachability checks, organize Storybook
  titles, and render every Storybook story in CI (#2922, #2925, #2944, #2950)
- Keep workspace archiving in the overflow menu at every screen width (#3037)
- Hide failure indicators in collapsed command groups (#3041)
- Reduce repeated test setup and process launches with migrated SQLite
  templates, narrower fixtures, reusable MCP processes, and isolated browser VM
  workers; tighten pagination, contention, and terminal-event test handling
  (#3027, #3028, #3029, #3030, #3031, #3032, #3033, #3034)

### Fixed

- Withhold remote localhost links when port-sharing status fails, including
  failed refreshes with cached status (#2955, #2961)
- Fix image attachments while agents are working, composer scroll jumps, and
  scrolling to the latest message after sending (#2903, #2956, #2971)
- Pin agent errors above the composer with recovery actions and guard
  one-keystroke approvals and running-session closes (#2945, #2957)
- Fix phone workspace context and scrolling on Agents pages (#2991)
- Open external Electron links in the system browser, keep PWA overlays below
  native window controls, and restore themes correctly after refresh (#2915,
  #2930, #2942)
- Fix primary button hover contrast in chat and calendars (#2997)
- Preserve SQL and JSON nulls in workspace, PR, and session metadata, and accept
  compatible Claude workspace metadata schemas (#2900, #2923, #2926)
- Fix Prisma Studio database selection and launch failures (#2904)
- Recover disconnected Slack connection metadata and wrap long workspace
  identities (#2943, #2960)
- Honor workspace permissions for event agents and fix GitHub event intake after
  resumed capture overlap shifts (#2962, #2963)
- Preserve dispatched initial prompts when stopping a workspace and restore
  prompts proven not to have been sent (#3002)
- Keep follow-up workspaces waiting after PR completion and recover failed
  direct input for the requesting user (#3009)
- Prevent history-loading flicker when opening a workspace and keep the
  scroll-to-bottom button from reserving transcript space (#3018, #3023)
- Start terminals when a workspace has no running terminals (#3021)
- Correct desktop PWA notices and clarify temporary Codex provider availability
  errors while preserving actionable account and recovery errors (#3022, #3025)
- Align Kanban column headers and card starting positions (#3026)
- Fix compact touch controls and mobile chat clipping, keep composer actions
  from overlapping, and prevent terminals from stealing keyboard focus (#3035,
  #3036)
- Suppress stale queued-message removal errors caused by repeated clicks or
  queue dispatch races (#3038)
- Stabilize mobile headers, Board navigation, and compact chat controls (#3039)
- Preserve previously granted merge authorization in PR-event prompts, including
  after CI recovers (#3040)

## [0.5.3] - 2026-11-03

### Added

- Create agent proposals from workspace chat and manage saved event agents
  alongside scheduled agents, with GitHub label triggers, durable run history,
  fair queue admission, recovery controls, and retained PR results (#2746,
  #2750, #2776, #2779, #2780, #2786, #2788, #2791, #2794, #2796, #2797)
- Add encrypted Slack bot credential settings with connection validation (#2746)
- Add a durable workspace inbox and agent mail, with compact expandable
  notifications (#2831, #2877)
- Show workspace parentage and family navigation, and make child workspace
  creation optional in Settings (#2826, #2827)
- Add explicit steering for queued messages and targeted Stop controls for
  background agent work (#2749, #2775, #2784)
- Open running sub-agent transcripts and tabs directly from chat activity,
  remember expanded rows, and reuse released sub-agent icons (#2781, #2787,
  #2806, #2812)
- Render agent-generated images inline in chat and route image drops to
  workspace creation or the active conversation (#2800, #2863)
- Add opt-in expiry for completed agent run context, with a preview and retained
  recovery evidence (#2816)

### Changed

- Generate clearer workspace names and conversation summaries (#2752)
- Reduce chat rendering work with throttled Markdown blocks, a bounded
  transcript window, indexed tool activity, cached sub-agent timestamps, and
  isolated composer updates (#2855, #2866, #2867, #2871, #2876)
- Reduce workspace polling payloads, publish targeted state updates, memoize
  Kanban cards, and coalesce Git snapshots across invalidations (#2808, #2825,
  #2861, #2869, #2872, #2873)
- Back off terminal PR polling, avoid forced GitHub reads on automatic
  refreshes, skip review reads when monitoring is disabled, and prune obsolete
  terminal PR events in bounded batches (#2810, #2817, #2821, #2852, #2856,
  #2858, #2860)
- Lazy-load workspace viewers and the sidebar creation form, strip unused icon
  weights, show the desktop window while its backend starts, initialize new
  workspaces in the background, and drain shutdown jobs concurrently (#2809,
  #2859, #2868, #2870, #2874, #2875)
- Simplify task and tool activity summaries, improve MCP tool labels and file
  listing previews, remove message copy icons and the draft discard button, and
  integrate the installed PWA title bar with navigation (#2748, #2756, #2757,
  #2811, #2830, #2851, #2862, #2878)
- Export backup format v8 with explicit partial recovery coverage, exclusions,
  and import warnings; preserve import results across navigation (#2865, #2879)
- Refresh dependencies, including ACP SDK 2.2, Claude Agent SDK 0.3.316, and
  Electron 45.2.1 (#2778)
- Cancel superseded checks on main and make Docker workflows manual (#2753)

### Fixed

- Keep active chats from leaving workspaces in Done, prevent long Kanban titles
  from overflowing, smooth workspace launch handoffs, and reset canceled task
  drafts to defaults (#2747, #2755, #2798, #2803)
- Restore complete Codex replies during history backfill, keep history hydration
  responsive, bound replay frames, hide background notification XML, and prevent
  queued message handoffs from flickering (#2774, #2802, #2804, #2813, #2822)
- Fix thinking preview boundaries and formatting, hide the scroll button when no
  content remains below, and keep running sub-agent icons consistent (#2751,
  #2754, #2850)
- Avoid ACP startup buffer overflow when resuming long sessions and remove the
  four-hour limit on Codex turns (#2799, #2849)
- Preserve image tool results and concurrent attachment pastes, fail queued
  messages when an agent crashes, and deliver saved initial prompts verbatim
  (#2805)
- Preserve known merge conflicts during unknown GitHub mergeability, avoid
  duplicate delivered review feedback, reject stale dispatch batches, and
  validate frozen PR delivery batches during recovery (#2805, #2824, #2839)
- Preserve pending scheduled runs and weekly schedules across edits and resume,
  use canonical task snapshots for admission, and fix event-agent query
  validation (#2805, #2815, #2828)
- Fence event-agent setup retries and runtime cleanup, preserve source ordering
  and recovery proof during retention, and keep archive recovery from blocking
  backend startup (#2782, #2783, #2785, #2792, #2793, #2795, #2801, #2818)
- Bound fatal logging when console pipes break, preserve diagnostics when file
  logging fails, clean up failed atomic writes, prevent duplicate log replay,
  and decode UTF-8 across script output chunks (#2805, #2807, #2820, #2838)
- Read legacy archives through validated compatible views and project archived
  transcripts without restoring live runtime behavior (#2843, #2844, #2847,
  #2854)

### Security

- Export backups from a read-only SQLite snapshot, isolate imports in bounded
  transactions, validate source ownership and collisions, and restore runtime
  metadata with processes stopped and pending PR delivery inert (#2840, #2841,
  #2842, #2845, #2846, #2848)
- Strip Factory Factory environment variables from user terminals and scripts
  (#2805)
- Update vulnerable transitive dependencies, including minimatch, glob, ASAR,
  and Joi, with compatibility patches for legacy callers (#2778)

## [0.5.2] - 2026-10-31

### Added

- Add first-class Tailscale access with CLI setup and diagnostics (#2728)
- Support standalone web app installation on mobile (#2729)
- Show GitHub issue previews on conversation links (#2719)

### Changed

- Reduce React re-renders while sessions stream (#2713)
- Show agent icons on Kanban cards and distinct sub-agent icons across lists,
  timelines, and workspace tabs (#2714, #2715, #2725)
- Simplify collapsed tool activity summaries, model previews, and chat account
  labels (#2726, #2737)
- Align workspace switcher groups with Kanban columns (#2731)
- Add a tabbed mobile tools drawer and tighten workspace tool navigation (#2733,
  #2740)
- Use the gear logo across the app and installation icons, with Jost Black for
  the stacked wordmark (#2734, #2739)

### Fixed

- Preserve task creation drafts across navigation and failed submissions, and
  keep setup retry and cleanup controls available without a chat session (#2741)
- Keep newly created workspaces in Working through initial session launch and
  show newly created tasks in Working on mobile (#2727, #2732)
- Restore chat messages without dropping or merging replies, preserve transcript
  order, and exclude injected provider context and compaction summaries from
  restored history (#2721)
- Restore complete transcripts for resumed Codex sub-agents (#2724)
- Keep thinking updates from shifting the chat conversation (#2736)
- Keep Codex accounts usable when another account's login ends or native
  credentials move from keyring to file storage, and reject stale identity
  observations (#2718)
- Fix desktop backend races during window closing and application shutdown
  (#2717)
- Keep the backend running when run scripts fail to spawn, preserve dev-log
  subscriptions across restarts, and clean up worktrees after initialization
  failures (#2722)
- Avoid misreporting GitHub CLI failures as authentication errors, skip
  repositories with Issues disabled in issue search, and prevent duplicate PR
  attachments caused by URL casing (#2723)
- Wait for the complete backend port announcement before starting the proxy
  (#2720)
- Prevent settings menu overflow on narrow screens and keep hover-only actions
  accessible on phones, tablets, and hybrid devices (#2730, #2738)
- Accept JPEG attachments with trailing capture metadata (#2735)
- Stabilize tests that time out under full-suite load (#2716)

### Security

- Enforce proxy login lockouts for in-flight attempts and preserve active
  lockouts when concurrent requests fail (#2720)

## [0.5.1] - 2026-10-30

### Added

- Add multiple Codex accounts with usage-aware session selection (#2663)
- Show Claude and Codex tasks inline in chat and expose sub-agent lifecycle
  events (#2689, #2691)

### Changed

- Run the desktop backend in an Electron utility process and reduce event-loop
  stalls during concurrent sub-agent activity and session-history loading
  (#2698, #2703, #2704)
- Reduce per-event backend work during concurrent sessions by coalescing
  workspace refreshes and thought chunks, skipping unobserved session snapshots,
  and sampling terminal resources on demand (#2711)
- Manage the bundled Claude runtime consistently with Codex, including sign-in,
  terminal resizing, shutdown, and exit-status handling (#2668)
- Use botanical sub-agent icons and active counts, simplify chat activity, and
  refresh sub-agent lists from live session events (#2670, #2690, #2691)
- Tighten the new workspace form, unify Files and Changes tree rows, and remove
  the scheduled agents banner from Settings (#2666, #2702, #2707)
- Share GitHub issue search results across projects (#2684)
- Refresh dependencies, including Claude ACP 0.99.1, Codex ACP 2.5.0, ACP SDK
  2.1.0, and Electron 45.1, while retaining Prisma 7 compatibility (#2667)

### Fixed

- Preserve Codex project trust across managed account profiles and avoid false
  "no remaining capacity" account errors (#2669, #2700)
- Keep resumed history separate from live activity, exclude harness metadata
  from restored Claude history, and prevent historical sub-agent activity from
  appearing when reopening workspaces (#2682, #2688, #2706)
- Restore saved chat drafts on initial mount, improve transcript follow and
  scroll restoration, and hide cancelled PR updates from chat (#2686, #2692,
  #2701)
- Normalize Claude AIR plan approvals, restore pending permission requests,
  preserve busy-turn tool tracking, and correct queue positions and settings
  replay behavior (#2680, #2697)
- Preserve sessions when provider history cannot be archived and handle
  overlapping workspace archives without spurious failure notifications (#2687,
  #2705)
- Reject workspace creation in archived projects, preserve new workspaces during
  reconciliation, recover missing worktrees on retry, and fix late scheduled
  runs and initial settings saves (#2685, #2699)
- Keep overdue periodic tasks on their original schedule by selecting the next
  due slot after a catch-up run (#2710)
- Make Windows workspace file path links clickable in chat Markdown, including
  paths with encoded backslashes (#2709)
- Correct pending CI detection, retain in-flight PR fetch claims, notify parent
  workspaces about draft PRs, and decode review-diff paths correctly (#2695)
- Verify port availability after ambiguous checks, detect loopback listeners
  when allocating run-script ports, and handle failed or timed-out IDE launches
  (#2683, #2694)
- Correct public tunnel URL detection, preserve proxied cookies, and format IPv6
  serve origins correctly (#2693)
- Preserve structured error logging, handle invalid dates and Windows file
  links, validate question lengths by Unicode code points, and make subscription
  cleanup idempotent (#2696)
- Hide the Claude update button after successful upgrades (#2665)

### Security

- Block privileged HTTP access through public tunnels and isolate tunnel trust
  from inherited proxy settings (#2681)
- Prevent symlink paths from escaping worktrees (#2694)

## [0.5.0] - 2026-10-29

### Added

- Add project-scoped Agents management with editable instructions and schedules,
  pause and delete controls, run history, and counts and failure badges; scope
  Reviews and its navigation badge to the selected project (#2643)
- Add permission mode selection when launching a workspace (#2655)
- Open the Sessions panel from running sub-agent activity and show decorative
  activity icons (#2623, #2643, #2657)

### Changed

- Make planning and fast mode direct toggles, simplify the Claude toolbar with
  native ACP controls, and use Claude Auto mode for the Relaxed permission
  preset with a fallback for unsupported models (#2620, #2641, #2642)
- Batch queued chat messages and PR updates into one agent turn and consolidate
  PR controls into the monitoring dropdown (#2630, #2638)
- Collapse background process commands by default and animate the new workspace
  form entrance (#2618, #2625)
- Treat agent runs that finish without a PR as completed when their session
  succeeds, including archived runs, while retaining failures for setup and
  session startup errors (#2659)
- Share background dispatch for PR updates and scheduled agents (#2640)
- Shard CI tests with merged coverage enforcement, cache ABI-specific native
  binaries, batch guardrail fixtures, and reuse workers only for audited shared
  tests (#2629, #2632, #2633, #2634, #2635, #2636, #2637)
- Remove unused initialization components, chat protocol types, and Claude test
  fixture helpers (#2660, #2661, #2662)

### Removed

- Remove the auto-iteration workspace workflow and its controls. Existing loop
  workspaces become standard workspaces; normal workspace and session data and
  on-disk insight and logbook files remain available (#2639)

### Fixed

- Wait for workspace setup and startup scripts before starting agents, and keep
  queued messages visible during session initialization (#2622, #2652)
- Keep background apps from marking workspaces as working (#2619)
- Preserve conversation history ordering after resume, restore Codex prompt
  images during history replay, and fix streamed sub-agent transcript formatting
  (#2624, #2631, #2656)
- Preserve busy Codex sessions, recover fallback startup, and restore usage and
  context snapshots when resuming idle sessions (#2649, #2653)
- Populate streamed ACP tool call inputs and attach PRs created by native
  sub-agents to their workspace (#2654, #2658)
- Keep workspace detail mounted until archiving finishes so Git lock errors and
  recovery controls remain visible (#2651)
- Exclude archived GitHub repositories from review requests (#2621)
- Let Ctrl+K close global search and skip the legacy thinking shortcut when
  native effort controls replace it (#2648, #2650)
- Correct React update handling and lifecycle mocks in workspace and startup
  tests (#2626, #2627, #2628)

## [0.4.12] - 2026-10-28

### Added

- Add global metadata search, improve pull request and source issue search, and
  launch workspaces from GitHub issue results (#2608, #2616)
- Show provider usage limits and context usage with native compaction controls
  (#2561)
- Add native thinking and Plan controls when launching workspaces, with
  provider-grouped model menus and consistent chat toolbar controls (#2579,
  #2600, #2603, #2604, #2612)
- Add GitHub pull request hover previews in chat (#2601)

### Changed

- Allow configuration changes while agents are working, preserving accepted
  next-turn settings across reconnects and runtime changes (#2609)
- Show named background activity separately from agent turns, clarify queued
  message wording, simplify PR update notices, and hide thinking boxes from
  session history (#2595, #2598, #2606, #2611, #2615)
- Consolidate workspace snapshots, cache reconciliation, session dispatch,
  launch policies, configuration, and PR observation behind explicit ownership
  boundaries; remove obsolete helpers and UI components (#2501, #2502, #2543,
  #2544, #2545, #2547, #2548, #2549, #2550, #2552, #2555, #2556, #2557, #2558,
  #2559, #2560, #2562, #2563, #2564, #2565, #2566, #2567, #2568, #2569, #2570,
  #2572, #2573, #2575, #2578, #2580, #2584, #2587)
- Refresh stable dependencies and transitive compatibility overrides, including
  Electron 45, Claude ACP 0.98, Codex ACP 2.3, Anthropic SDK 1, and the Node.js
  26.12.1/pnpm 12.15.0 toolchain; retain Prisma 7 and supported Babel/Picomatch
  dependency lines (#2518, #2519, #2520, #2521, #2523, #2524, #2554)
- Update CodeQL actions together (#2522)

### Fixed

- Keep provider, model, and effort selections consistent across workspace
  startup and new chats; warn when saved model defaults are unavailable (#2571,
  #2588, #2589, #2590, #2597)
- Preserve configuration updates during session creation and startup, resolve
  configuration once per load, and separate optional CLI updates from setup
  warnings (#2574, #2581, #2582, #2583)
- Handle missing worktrees and preserve ACP resume diagnostics, validate working
  directories before adapter startup, and treat provider capacity errors as
  failed turns (#2586, #2592, #2613)
- Restore Claude image attachments, keep desktop image upload available, fix
  large permission request layouts and command rendering, and prevent
  elicitation answer permission collisions (#2528, #2535, #2596, #2607)
- Keep failed and cancelled PR updates visible, observe CI independently of
  optional review enrichment, retry GitHub connectivity failures with backoff,
  reset discovery after successful turns, and wake and queue delivery only for
  actionable events (#2539, #2553, #2599, #2605, #2610, #2614)
- Keep auto-iteration state and workspace renames current, establish snapshots
  before streaming deltas, reset stale detail queries, and scope reconnect
  recovery to the owning project (#2540, #2546, #2551, #2576, #2577)
- Preserve unsettled workspace notifications across restarts, restore terminal
  output on reconnect, and keep slash commands scoped to their workspace (#2531,
  #2532, #2534)
- Refresh file browser listings, decode Git filenames, and recover unavailable
  workspace panel tabs (#2529, #2530, #2538)
- Fix Reviews back navigation and exclude archived workspaces from Reviews and
  archived projects from child workspace creation (#2527, #2536, #2602)
- Fix streaming query CORS preflight, periodic task calendar scheduling across
  daylight saving changes, relative server log query bounds, and independent
  voice settings saves (#2525, #2526, #2533, #2537)
- Complete permission request state within the permission service (#2542)
- Prevent duplicate workspace creation spinners, overlapping sidebar PR menus,
  and mismatched chat and Changes toolbar heights (#2591, #2593, #2594)
- Preserve Calendar DOM, focus, and custom day state across parent rerenders;
  select backend integration tests through a dedicated Vitest configuration
  (#2554)

### Security

- Update vulnerable transitive dependencies and compatibility overrides,
  including Undici, Hono, body-parser, fast-uri, xmldom, KaTeX, and the MCP SDK
  (#2541, #2554)

### Documentation

- Remove obsolete app-server adapter references from workspace state guidance
  (#2500)

## [0.4.11] - 2026-10-21

### Added

- Add orphaned worktree cleanup in General Settings, with a preview of unowned
  workspace folders, removal confirmation, and repository ownership checks
  (#2498)

### Changed

- Replace the internal Codex adapter with upstream Codex ACP, preserving native
  session modes, saved conversations, plan approvals, structured questions,
  terminal output, and subagent visibility; keep workspace MCP configuration
  scoped to each session (#2496)
- Stream completed tRPC reads within HTTP batches so slower queries do not hold
  up independent results; preserve ordinary batching for mutations (#2485)
- Keep large file previews responsive with worker-based syntax blocks, deferred
  grammar loading, bounded highlighting, and preserved selection and scroll
  behavior (#2478, #2487)
- Reduce icon loading overhead with direct module imports, overlap Git snapshot
  commands with bounded concurrency, and bound subagent transcript processing
  and retention (#2481, #2488, #2489, #2496)
- Refresh the Node.js 26.12.0 and pnpm 12.14.0 toolchain and stable
  dependencies, including Claude ACP 0.93.0, ACP SDK 1.9.0, Electron 44.9,
  Prisma 7.10.1, Storybook 10.6.2, and Vitest 5.0.5 (#2479, #2480, #2484)
- Update Oxlint and Oxfmt, enforce type-aware promise checks, and make pending
  ACP request checks explicit (#2477, #2483, #2486)
- Remove unused chat tool components, workspace list helpers, agent activity
  exports, and obsolete types (#2463, #2464, #2465)
- Update CodeQL actions together to 4.39.0 and coverage reporting to 2.13.1
  (#2492, #2493)

### Fixed

- Preserve screenshot paths when opening workspace tabs and reuse existing
  screenshot tabs (#2467)
- Keep workspace snapshots stable when PR ordering changes, with regression
  coverage for multi-PR timestamp agreement and retained attachment refresh
  races (#2466, #2468, #2472)
- Preserve explicitly detached PRs during discovery and retry failed GitHub
  identity lookups before observing PRs (#2469, #2470)
- Preserve PR merge transitions when sibling refreshes fail, serialize manual
  syncs, and notify parent workspaces from individual PR-open transitions
  (#2471, #2474)
- Recover PR update deliveries after provider identity rollover and prevent
  approval stalls in scheduled Codex tasks (#2473, #2475)
- Include dependency patches in Docker builds and validate images for merge
  queue commits (#2490)

### Security

- Restore application dependency visibility for Dependabot, enforce the pinned
  pnpm version, and add regression coverage for the existing braces depth
  mitigation (#2491)

### Documentation

- Clarify current documentation, retire obsolete agent guidance, and consolidate
  contributor verification instructions (#2476, #2495)
- Record measured xterm WebGL renderer tradeoffs (#2482)

## [0.4.10] - 2026-10-14

### Added

- Support multiple pull requests per workspace with independent PR state,
  targeted automation, aggregate status, and backup support (#2443)
- Add Appearance settings with color scheme presets, background and text color
  overrides, adjustable font scale, and preset or custom interface and monospace
  fonts, including matching terminal and file viewer styling (#2450)
- Add on-demand adversarial PR reviews using a different agent provider (#2308)
- Add a local development option to disable Origin validation while preserving
  trusted-network checks (#2357)

### Changed

- Replace the Ratchet fixer workflow with durable PR monitoring updates queued
  in a selected main conversation or one reusable dedicated conversation per PR,
  preserving human-message priority, queued updates across destination changes,
  and delivery recovery (#2447)
- Refresh dependencies, including ACP SDK 1.7, Claude ACP 0.88, Linear SDK 97.1,
  Electron 44.7, Storybook 10.6.1, and Vitest 5.0.3 (#2384, #2439)
- Upgrade Mermaid to 12 while preserving diagram appearance (#2440)
- Adopt Oxlint and Oxfmt while preserving lint guardrails, and upgrade and pin
  GitHub Actions dependencies (#2441, #2442)
- Cache the Claude model catalog and prefer project slash command descriptions
  (#2358, #2411)
- Remove unused UI components, helpers, state fields, service methods, and
  GitHub API procedures (#2337, #2338, #2339, #2340, #2341, #2342, #2352, #2353,
  #2354, #2355, #2356, #2403, #2404, #2405, #2406, #2444, #2445, #2446)

### Fixed

- Preserve workspace split panel preferences, keep scroll-to-bottom reachable
  above tall composers, prevent duplicate inline renames, and clear stale Kanban
  state when switching projects (#2380, #2402, #2408, #2409)
- Recover from project list errors, resync failed issue provider selections, and
  resolve deep links for projects named `new` (#2397, #2398, #2432)
- Preserve diff filenames and quoted paths, and avoid phantom context rows in
  unified diffs (#2400, #2427)
- Keep Linear keys and team settings consistent, preserve validated settings
  after failed saves, and sanitize archived project issue tracker configuration
  (#2390, #2396, #2428)
- Validate GitHub authentication, reuse clones across URL casing, and coordinate
  concurrent clones by destination (#2394, #2407, #2438)
- Handle large PR detail payloads and deleted review authors, clear stale PR
  fields after attachment fetch failures, and reset Ratchet state on PR switches
  (#2381, #2383, #2386, #2391)
- Preserve startup failure CI conclusions, normalize legacy CI contexts, and
  order same-second review supersession correctly (#2392, #2393, #2429)
- Deliver adversarial fallback summaries to Ratchet, keep reviews read-only
  across session starts, respect workspace session limits, and stop reviewer
  startup after concurrent permission failures (#2385, #2395, #2431, #2433)
- Hide adversarial review without a worktree and keep reviewers independent of
  other bots' clean verdicts (#2359, #2401)
- Repair provider identity after ACP resume fallback, protect newer default chat
  model selections, and preserve Codex answers for normalized question IDs
  (#2387, #2399, #2436)
- Release bulk shutdown reservations, avoid duplicate stop history, classify
  clean session exits correctly, reject signal-terminated ACP process handles,
  and report deleted workspace provider updates as not found (#2412, #2430,
  #2434, #2435, #2437)
- Exclude runtime files from auto-iteration change detection (#2350)

### Security

- Patch registry advisories in brace-expansion, fast-uri, ip-address, DOMPurify,
  proxy-addr, MCP SDK, source-map-js, http-cache-semantics,
  postcss-selector-parser, and KaTeX; remove vulnerable sprintf-js from the
  Electron download path and mitigate braces recursion with a local depth patch
  (#2384, #2439)
- Restrict custom IDE command tests to trusted callers, validate user-question
  requests before bypassing approval, share strict GitHub URL validation with
  the project form, and treat adversarial review PR URLs as untrusted data
  (#2379, #2410, #2413, #2414)

### Documentation

- Document Claude model catalog caching (#2389)
- Clarify multi-PR workspace state, PR cache ownership, and backup behavior
  (#2448)

## [0.4.9] - 2026-09-17

### Changed

- Upgrade Deepgram TTS to Flux voices (#2209)
- Update dependencies, including Vite's native config loading path (#2307)
- Simplify agent prompts, remove obsolete workflow scaffolding, remove unused
  reducer cases and UI helpers, and centralize diff scroll restoration (#2289,
  #2290, #2291, #2292, #2293, #2294, #2305, #2306)
- Automate Markdown formatting and prose wrapping (#2304)
- Use unattended permissions for auto-iteration and load all accessible Linear
  teams (#2311, #2317, #2326, #2330)

### Fixed

- Handle non-Error Electron exceptions safely (#2264, #2276)
- Resolve symlinked worktree bases before branch checks, preserve idle status
  during graceful shutdown, and suppress completion notifications after archive
  and workspace cleanup (#2260, #2275, #2277, #2278, #2281, #2302)
- Preserve startup-script output across phases, show script failure banners once
  per workspace, and isolate workspace snapshot reconciliation failures (#2265,
  #2266, #2272, #2282, #2286, #2287)
- Reject empty derived project slugs, validate backup projects, and restrict
  imports to local clients (#2259, #2279, #2298, #2303)
- Stop voice capture when the selected session closes (#2285)
- Show and cancel queued messages in Quick Chat and preserve Kanban Quick Chat
  attachments (#2280, #2309, #2331)
- Refresh CLI authentication after terminal login and ignore superseded CLI
  health refresh results (#2288, #2320, #2328)
- Deduplicate Linear completion for merged pull request snapshots and during
  startup (#2261, #2283, #2300)
- Avoid counting duplicate result token usage twice (#2284)
- Restore queued message dispatch after setup failure, wait for projects before
  showing onboarding, and restore ready state when setup retry has no scripts
  (#2296, #2301, #2318, #2319, #2325, #2329)
- Preserve new drafts during message rejection recovery and preserve plan exit
  settings on approval turns (#2316, #2321, #2334, #2335)
- Preserve idle pull request cooldowns at cache capacity (#2313, #2333)
- Use accurate chat runtime error wording (#2315, #2332)
- Preserve header-like content in diff hunks (#2310, #2323)
- Normalize IPv6 wildcard MCP destinations (#2312, #2324)
- Stop agent sessions after auto-iteration loop failures (#2327)

### Documentation

- Align Node.js, large-module, and Vite/Vitest documentation with the current
  project state (#2256, #2257, #2258)

## [0.4.8] - 2026-09-09

### Changed

- Upgrade the supported runtime to Node.js 26.8.1 and pnpm 12.3.4, updating
  release environments, dependency build permissions, and the verified Docker
  bootstrap (#2230, #2234)
- Upgrade the application toolchain to TypeScript 7.0.2, Vite 8.2.2, Vitest
  5.0.0, jsdom 30.0.1, Biome 2.5.12, Knip 6.35.0, dependency-cruiser 18.2.0, and
  related development tools (#2220, #2222, #2247, #2248)
- Upgrade the ACP SDK to 1.4.0 and Claude ACP to 0.75.1, migrate model switching
  to the supported configuration API, validate ACP snapshots, share Codex model
  discovery, and remove transitional runtime callbacks (#2223, #2225, #2226)
- Refresh Prisma, Storybook, and other compatible dependencies; update the Codex
  CLI compatibility baseline to 0.153.4 and regenerate its app-server method
  snapshot (#2218)
- Upgrade Electron to 44.3.0 and require macOS 13 or newer; migrate clipboard
  image paste to the asynchronous API and repair desktop packaging (#2249)
- Upgrade Linear SDK to 94, better-sqlite3 to 13, Chalk to 6, Commander to 15,
  and DayPicker to 10; migrate the calendar to `@daypicker/react` and preserve
  its behavior and styling (#2252)
- Lazy-load application routes and Mermaid diagrams, reuse chat groups during
  streaming, and skip grouping scans when message arrays are unchanged (#2224,
  #2233, #2250)
- Stream workspace snapshots before Git refreshes complete, narrow Git cache
  invalidation, and extract the authoritative Ratchet projection worker (#2228,
  #2229, #2232)
- Extract Admin settings into focused sections and refresh shadcn components
  while removing unused dependencies (#2227, #2254)
- Bound workspace file previews and untracked diffs, virtualize large diffs, and
  move syntax highlighting to a worker (#2251, #2253)

### Fixed

- Recover reordered tool results without dropping valid transcript content
  (#2236)
- Preserve stopped session status on clean runtime exits, cancel pending ACP
  permissions during soft stops, wait for child processes after SIGKILL, and
  ignore late notifications from cancelled Codex turns (#2235, #2239, #2243,
  #2246)
- Show Electron rejection stack traces and stop the backend before quitting
  after fatal Electron errors (#2238, #2241)
- Keep the latest pull-request review activity when results reach the pagination
  limit (#2242)
- Clean worktrees correctly under symlinked base directories (#2237)
- Complete startup scripts after their shell exits and count working agents
  accurately in completion notifications (#2240, #2244)
- Rebuild and cache Prisma's separate SQLite driver for Electron alongside the
  N-API driver, and fix calendar cell sizing with Tailwind 4 (#2252)

### Security

- Resolve Dependabot alerts for fast-uri, xmldom, qs, MySQL2, and deepmerge-ts
  with patched dependency resolutions (#2218)
- Update Claude ACP's bundled Claude Agent SDK to 0.3.266 for upstream
  permission-handling fixes through a scoped dependency override (#2252)

### Documentation

- Clarify duplicate list-key stability and refresh agent guidance for current
  Claude, Codex, and frontier-model practices (#2221, #2245)

## [0.4.7] - 2026-09-08

### Changed

- Publish npm releases through OIDC-authenticated staging, require maintainer
  approval on npm, and finalize the GitHub release from the original staging
  run's commit (#2199)
- Modularize session lifecycle and ACP runtime management into focused services
  for context, notification delivery, startup, termination, runtime exits,
  workflow finalization, configuration, prompting, sub-agent browsing, and
  supervision, with smaller compatibility facades and focused contract suites
  (#2165, #2170, #2173, #2174, #2175, #2176, #2177, #2179, #2180, #2184)
- Keep workspaces in Working while Codex goals remain active, including between
  prompts and after session resume (#2182)
- Enforce a 1,000-line ceiling for new JavaScript and TypeScript files, ratchet
  oversized legacy files downward, and reject dangling symlinks from file-length
  checks (#2155, #2156)
- Remove obsolete lifecycle test stubs, Electron preload APIs, Git and shell
  helpers, file traversal utilities, decision-log accessors, GitHub schemas, and
  issue-closing code (#2178, #2188, #2189, #2190, #2191, #2192, #2193, #2194)
- Remove unused file-lock and provider-runtime abstractions, session and
  permission helpers, project and workspace accessors, workspace re-exports, PR
  review procedures, and file-reference parsing code (#2204, #2205, #2206,
  #2207, #2210, #2211, #2212, #2213, #2214)

### Fixed

- Resolve the staged npm tarball as a local file instead of a GitHub repository
  during release publishing
- Prevent npm package installation and release smoke tests from deadlocking by
  running the installed Prisma CLI directly during postinstall
- Preserve Codex notification ordering, serialize turn completion behind earlier
  item events, reject empty sub-agent receiver IDs, and validate permission
  request options before rendering (#2157, #2166, #2167, #2187)
- Prevent disconnected terminal creation, stale sub-agent tabs after refetch
  failures, stale voice worklet callbacks, and orphaned Git worktrees after
  workspace deletion (#2168, #2169, #2171, #2172)
- Stop sub-agent activity events from canceling long turns and prevent command
  handoffs from emitting duplicate tool completions (#2186, #2196)
- Respect deliberate Ratchet stops when settling fixer exits (#2195)
- Finalize unmatched running tool calls when loading sessions that stopped or
  crashed (#2197)

### Documentation

- Refresh the agent guide for current Claude and Codex workflows, move subsystem
  detail into focused architecture notes, and add scoped backend and client
  guidance (#2154)

## [0.4.6] - 2026-08-11

### Added

- Add optional BYOK Deepgram voice mode for workspace sessions, with spoken
  replies and reasoning, voice interruption and barge-in, conversational
  response shaping, configurable voices, speed and speech sensitivity, and
  coordinated audio cues (#2126, #2127, #2144)
- Show session-scoped provider sub-agents alongside child workspaces in the
  Agents panel, with live status and read-only transcripts that open in
  persisted workspace tabs (#2145, #2147)
- Discover available Claude models dynamically, label their resolved family and
  version in selectors, and update the bundled Claude ACP to expose Opus 5
  (#2152, #2153)

### Changed

- Render session lifecycle notices as compact single-line rows with
  right-aligned timestamps (#2148)

### Fixed

- Harden chat and session lifecycle by rejecting malformed snapshots, clearing
  ACP state after managed stops, recovering messages interrupted during
  dispatch, and preventing queued WebSocket messages from replaying into another
  session (#2137, #2138, #2140, #2143)
- Prevent chat shortcuts from firing while IME text composition is active
  (#2141)
- Clean stale Git worktree registrations when workspace directories are missing
  and stop reconciliation from starting another workspace during shutdown
  (#2139, #2142)
- Hide non-renderable Claude usage telemetry that produced blank transcript rows
  while preserving usage data and tool pairing (#2149)

### Security

- Upgrade Electron, Mermaid, PostCSS, and transitive dependency overrides to
  patched releases (#2151)

## [0.4.5] - 2026-07-30

### Added

- Persist structured session stop reasons in chat transcripts and extend normal
  agent turns to a four-hour timeout (#2124)

### Changed

- Follow repository title conventions when creating pull requests from issues
  (#2112)

### Fixed

- Preserve manual workspace provider selections, plan-mode approvals and
  first-message settings, dismissed slash palettes, and empty agent question
  prompts (#2101, #2102, #2104, #2109, #2111)
- Release inactive session lifecycle state, clear stale Quick Chat sessions, and
  cover cleanup while sessions are being viewed (#2105, #2107, #2114)
- Prevent approval state from leaking across pull requests and refresh the
  Create PR action after sessions finish (#2106, #2108)
- Protect retry worktrees from stale cleanup and recover orphaned worktrees left
  by interrupted provisioning (#2103, #2123)
- Validate VP8 partition bounds, recover failed screenshot loading, and guard
  Linear screenshot URLs when GitHub metadata is unavailable (#2110, #2113,
  #2117)
- Preserve valid local branches that share a remote name and resolve Windows
  workspace file links (#2115, #2116)
- Reject invalid starting ports and trim repository paths during project
  creation (#2119, #2122)
- Keep monthly periodic tasks aligned to their configured timezone near month
  boundaries (#2120)
- Keep project archive failures visible and available for retry (#2121)
- Deduplicate Git-reported and inferred folders in the Changes panel (#2118)

## [0.4.4] - 2026-07-29

### Changed

- Normalize Kanban card status chips and tighten their metadata layout (#2073)
- Show issue creators consistently across GitHub and Linear Todo cards, and
  clarify the provider-specific column heading (#2066)

### Fixed

- Preserve failed dispatch drafts after runtime crashes (#2072)
- Await run-script cleanup during server shutdown (#2071)
- Keep monthly periodic tasks anchored to their configured day (#2070)
- Guard Ratchet observations against pull-request URL changes and clean up
  completed fixer sessions correctly (#2068, #2069)

### Documentation

- Correct the documented Ratchet observation guard to reflect pull-request URL
  keying (#2074)

## [0.4.3] - 2026-07-29

### Added

- Show linked GitHub and Linear issues on Kanban task cards (#2055)

### Changed

- Serve Kanban Git statistics from the workspace cache and project columns from
  the shared status reason (#2053, #2063)
- Commit workspace changes before archiving and enforce foreign-key index
  coverage (#2051, #2059)
- Update the bundled Codex CLI schemas to 0.145.0 (#2064)

### Fixed

- Preserve macOS screenshot media types when pasting images into task and chat
  inputs (#2042, #2052)
- Correct dark-mode status banner colors and center modal animations (#2054,
  #2058)
- Stop Ratchet sessions after pull requests merge and prevent ACP dispatch
  errors from retrying indefinitely (#2056, #2057)
- Publish auto-iteration status changes immediately to the workspace snapshot
  stream (#2065)

### Documentation

- Correct the project structure documented in the contributor guide (#2041)

## [0.4.2] - 2026-07-27

### Changed

- Upgrade React Router and raise the supported Node.js baseline (#2012)
- Remove unused core and Next.js remnants, dead endpoints, and duplicated
  handlers (#2023, #2024)
- Derive Kanban and Ratchet state, share workspace list data, and split Ratchet,
  pull-request, run-script, and auto-iteration persistence into focused records
  (#2025, #2026, #2027, #2028, #2029, #2031, #2034)
- Split session responsibilities into focused services and consolidate branch
  naming, background polling, and pull-request fetch coordination (#2032, #2033,
  #2035, #2036)
- Move client UI into feature-owned modules and enforce public cross-feature
  boundaries (#2037, #2038)

### Fixed

- Prevent duplicate child-workspace messages and preserve workspace hierarchy
  during backup and restore (#1986, #2006)
- Preserve ACP model selection and custom IDE commands, and insert file-mention
  whitespace correctly (#1987, #2003, #2004)
- Stabilize chat and session lifecycle by ignoring summary-order drift,
  preventing error-order collisions and stopped-prompt revival, and closing
  unused session logs (#2005, #2008, #2009, #2011)
- Publish attached pull-request URLs and prompt-failure dispatch state promptly,
  initialize Ratchet settings correctly, and stop mismatched Ratchet sessions
  after aborts (#2010, #2016, #2017, #2020)
- Clean up failed auto-iteration and terminated runtime state while preserving
  required runtime files and clearing stale terminal PIDs and crashed proxy URLs
  (#2014, #2015, #2019, #2021)
- Distinguish retry compare-and-swap failures, guard TCP port fallback
  exhaustion, and prevent false process-timeout reports (#2013, #2018, #2022)

### Security

- Update dependencies and resolve security alerts (#2007)

### Documentation

- Archive stale design documents (#2030)

## [0.4.1] - 2026-07-17

### Added

- Add configurable Ratchet review-trigger modes for changes-requested feedback,
  unresolved inline threads, and optional commented review summaries (#1969)
- Add `TRUST_PROXY_HEADERS` support for deployments behind trusted reverse
  proxies (#1976)

### Changed

- Derive Kanban columns from next-action ownership so automated CI and Ratchet
  work remains in Working while explicit human attention moves to Waiting
  (#1978)
- Centralize workspace Git reads behind a shared, invalidation-aware snapshot
  cache (#1968)
- Batch pull-request discovery by repository with bounded backoff, jitter, and
  non-overlapping scheduling (#1974)
- Consolidate backend composition, service ownership, persistence boundaries,
  application errors, shared snapshot contracts, project issue loading, and
  child-workspace messaging (#1970, #1972, #1973, #1975, #1979, #1980, #1981)
- Tighten backend dead-code coverage and remove unused dependencies and
  request-scoping residue (#1971)

### Fixed

- Harden ACP rendering, initialization cleanup, thinking-budget validation,
  completed tool-call persistence, and assistant-text streaming (#1925, #1927,
  #1930, #1938, #1954)
- Preserve concurrent slash-command caches, reset reopened palette selection,
  and revalidate file mentions at the live cursor (#1926, #1929, #1935)
- Preserve closed-session tabs, prevent dismissed setup-warning flashes, keep
  workspace links from changing selection, and prevent header overlap on smaller
  displays (#1928, #1931, #1933, #1937)
- Use unsaved custom IDE commands during testing and preserve agent-selected
  Codex branch renames (#1939, #1940)
- Prevent stale auto-iteration cleanup from deleting replacement loops (#1936)
- Scope pull-request synchronization and Ratchet dispatch snapshots correctly
  across projects and pull requests (#1932, #1951)
- Deliver child-workspace report-back instructions and surface actionable
  child-workspace errors (#1941, #1950)
- Handle Kanban archive failures, suppress no-op snapshot fan-out, and bound
  archived-workspace caches (#1952, #1953, #1967)
- Throttle hidden-workspace log updates while preserving bounded output and live
  status indicators (#1955)
- Preserve live Ratchet fixer turns after ACP startup (#1977)

### Documentation

- Refresh the README and product screenshot, and correct chat-flow,
  child-message-delivery, and coverage documentation (#1934, #1964, #1965,
  #1966)

## [0.4.0] - 2026-07-16

### Added

- Add child workspaces with cross-project spawning, live and persisted
  messaging, UI management, and archive safeguards (#1706, #1708, #1713, #1718,
  #1892)
- Add Fable to the default Claude model options (#1845, #1846)
- Add project default branch detection (#1824)
- Add WebSocket output backpressure handling (#1882)

### Changed

- Consolidate WebSocket consumers and handlers around shared transport and topic
  broadcasting (#1879, #1881, #1883)
- Strengthen ratchet dispatch and reconciliation with explicit dispatch records,
  resolved-thread filtering, bounded checks, and compare-and-set transitions
  (#1857, #1858, #1863, #1864, #1865, #1866, #1894)
- Bound resource-intensive searches, pagination, output buffers, and shell
  execution (#1776, #1782, #1784, #1786, #1797, #1800, #1802, #1805, #1806,
  #1850)
- Migrate the interface icon set to Phosphor (#1878)
- Enforce test coverage minimums (#1880)

### Fixed

- Harden session startup, shutdown, recovery, and failed-exit persistence
  (#1740, #1791, #1794, #1826, #1829, #1830, #1831, #1832, #1833, #1835)
- Preserve run-script exit state and retry terminal process cleanup (#1767,
  #1855, #1856)
- Prevent lost periodic-task dispatches and overlapping terminal resource scans
  (#1798, #1799)
- Keep workspace, Kanban, pull-request, review-badge, and snapshot state
  synchronized across concurrent transitions (#1783, #1789, #1790, #1803, #1828,
  #1891, #1893)
- Make branch rename metadata atomic and clear stale automatic-rename state
  (#1775, #1804, #1822, #1849)
- Fix workspace slash-command isolation, precedence, and non-file command
  filtering (#1719, #1834, #1848)
- Fix workspace cleanup, deletion, and archive rollback behavior (#1787, #1793,
  #1825)
- Fix chat hydration, attachment autosave warnings, rejected-message replay, and
  empty tool-result history (#1788, #1792, #1823, #1829)
- Fix CORS and port binding for explicit, wildcard, and all-interface hosts
  (#1721, #1795, #1827, #1854)
- Make the first user-settings read atomic (#1781)
- Resolve nested configuration path variables (#1852)
- Deduplicate persisted workspace notifications (#1851)
- Shut down cleanly on unhandled rejections (#1853)
- Prevent parent/child workspace messages from being lost during delivery
  (#1892)

### Security

- Restrict executable tRPC mutations and authorize terminal WebSocket replay
  (#1779, #1796)
- Harden issue-start and branch-rename prompt context and worktree cleanup paths
  (#1775, #1777, #1778)
- Apply trusted-local validation and guarded fan-out sends across WebSocket
  channels (#1875, #1876, #1877)

### Documentation

- Update child-workspace, session lifecycle, service ownership, dependency, and
  CI documentation (#1696, #1704, #1705, #1708, #1837, #1838, #1839, #1847)

## [0.3.21] - 2026-06-22

### Added

- Open workspace file links in chat (#1674)

### Changed

- Sync export schema provider enums (#1668)
- Simplify issue intake launch flow (#1670)
- Backfill missing Codex tool calls (#1672)
- Honor default Codex reasoning effort after plan approval (#1675)
- Unify workspace status reason (#1671)
- Make GitHub issue start prompt editable (#1681)
- Clean up CI log warnings (#1703)

### Fixed

- Fix chat test message id lookup (#1667)
- Fix rewind capability checks (#1666)
- Handle wrapped base64 attachments (#1669)
- Fix ratchet handling of review summaries (#1673)
- Fix session history hydration race (#1679, #1685)
- Fix recovered plan approval workflow (#1678, #1684)
- Fix stale ratchet review summaries (#1680, #1683)
- Fix markdown workspace middle-clicks (#1677, #1682)
- Handle file lock restore failures (#1676, #1686)
- Filter stale changes-requested after approve-then-comment (#1688, #1691)
- Skip enqueueing cleared initial prompts (#1689, #1690)
- Fix slash commands not appearing in workspace chat window (#1698)
- Fix multi-instance WebSocket origin propagation from the CLI (#1699)
- Update workspace branch names when PRs are on a different branch (#1700)

### Security

- Fix Dependabot dependency alerts (#1687, #1701)
- Add CodeQL workflow with merge_group trigger (#1694)
- Fix CodeQL advanced workflow triggers (#1702)

## [0.3.20] - 2026-05-29

### Added

- Add default provider effort settings (#1651)

### Changed

- Emit rejected state for validation failures (#1637)
- Track startup script PID during provisioning (#1640)
- Refactor single writer test fixtures (#1649)
- Scope untracked Prisma drift files (#1648)
- Harden rejected chat recovery (#1656)

### Fixed

- Fix ACP permission bridge reuse (#1639)
- Treat blank optional env vars as unset (#1638)
- Respect empty initial session prompts (#1647)
- Fix auto-iteration resume race (#1650)
- Prevent rejected chat recovery session leak (#1641)
- Preserve completed session status on stop (#1645)
- Clean up failed session starts (#1644)
- Reject malformed attachment dispatches (#1643)
- Prevent stale lock cleanup from deleting valid locks (#1642)
- Fix Electron server restart after stop failure (#1653)
- Fix queued dispatch after init retry (#1655)
- Fix signal-killed run script wait (#1654)
- Fix ACP prompt timeout cleanup (#1657)
- Validate websocket origins (#1658)
- Fix duplicate linked issues in Todo (#1659)
- Fix Codex tool call transcript rendering (#1664)

### Security

- Fix Dependabot dependency alerts (#1652)
- Fix CodeQL findings in websocket tests (#1646)

### Documentation

- Update Prisma workflow guidance for generated-output guardrail (#1621)
- Add runScriptPostRunCommand to state-ownership-matrix (#1620)
- Correct stale periodic task recovery notes (#1619)
- Fix stale docs after initScriptPid addition (#1663)
- Correct WebSocket origin validation coverage in CONCERNS.md (#1661)
- Update WebSocket origin check and CLI structure docs (#1662)

## [0.3.19] - 2026-05-20

### Changed

- Add Prisma generated drift guardrail (#1614)
- Require workspace field ownership policies (#1617)
- Extract runtime orchestration collaborators (#1616)

### Fixed

- Hide periodic task workspace controls (#1612)
- Fix monthly periodic task timezone scheduling (#1609)
- Fix PR detection MCP false positives (#1608)
- Fix plan approval prompt autofocus (#1607)
- Fix ratchet active session cleanup (#1606)
- Preserve monthly periodic task day (#1610)
- Recover stuck periodic task executions (#1613)
- Fix periodic task DST scheduling (#1611)

### Documentation

- Add time-of-day scheduling to Periodic Tasks feature note in AGENTS.md (#1615)

## [0.3.18] - 2026-05-20

### Added

- Add time-of-day scheduling for periodic tasks (#1597)

### Changed

- Persist CLI setup banner dismissal (#1590)
- Guard Prisma generated imports (#1589)
- Add missing guardrails to standard checks (#1588)
- Validate auto-iteration JSON at runtime boundaries (#1593)
- Split large orchestration and runtime modules (#1592)

### Fixed

- Fix ACP busy-turn retry loop after sleep (#1587)
- Fix plan approval scrolling (#1591)

### Documentation

- Map existing codebase (#1586)
- Fix stale pnpm check references after guardrail consolidation (#1596)
- Update stale large-module file reference in CONCERNS.md (#1595)
- Document @prisma-gen/* public entrypoint restriction in CONVENTIONS (#1594)

## [0.3.17] - 2026-05-14

### Changed

- Detect PRs created through GitHub MCP (#1583)

### Fixed

- Fix npm publish release version output (#1581)
- Fix session restart after stop (#1582)

### Security

- Add CodeQL scanning and fix findings (#1584)

## [0.3.16] - 2026-05-14

### Added

- Add manual PR association for workspaces (#1561)
- Add periodic tasks feature (#1572)

### Changed

- Persist init warning dismissal (#1562)
- Finalize tool calls on session exit (#1563)
- Clarify workspace runtime activity checks (#1567)

### Fixed

- Fix new project header navigation (#1564)
- Fix stale workspace working state after restart (#1565)
- Fix nested transaction crash on workspace creation (#1574)
- Back off busy ACP chat dispatches (#1575)

### Security

- Fix security dependency alerts (#1568)

### Documentation

- Refresh codebase map (#1556)
- Update ratchet active session semantics references (#1557)
- Correct ACP permission bridge behavior in design doc (#1558)
- Update line number references in auto-iteration resilience docs (#1559)
- Update backend structure in CONTRIBUTING.md (#1560)
- Register periodic-task service capsule in AGENTS.md and planning docs (#1578)
- Remove stale flowState.isWorking references from workspaces.md (#1577)

## [0.3.15] - 2026-04-29

### Added

- Add ACP stale exit regression test (#1548)

### Changed

- Make PR status sync non-blocking on app load (#1496)
- Stop archived workspace sessions (#1498)
- Retry auto-iteration on prompt timeout and allow resume from failed state
  (#1500)
- Resolve Dependabot dependency alerts (#1499, #1505)
- Optimize terminal output buffering (#1509)
- Correct ratchet active session and terminal buffer documentation (#1515,
  #1516)
- Accept draft PR merge state (#1536)
- Allow ratchet when sessions are idle (#1547)

### Fixed

- Fix init failure banner layout (#1497)
- Drop stale WebSocket events (#1501)
- Fix ACP permission question handling (#1502)
- Fix ratchet active session detection (#1503)
- Validate setup terminal WebSocket origins and require Origin headers (#1504,
  #1533)
- Handle terminal CI check outcomes (#1508)
- Guard stopped ACP exits (#1510)
- Fix active session limit checks and UI (#1511, #1537)
- Clean up unregistered init worktrees (#1512)
- Resolve CLI database paths absolutely (#1513)
- Serialize ACP prompts per session (#1507)
- Retry workspace init through the orchestration layer (#1506)
- Handle Codex exit during active prompts (#1552)
- Preserve auto-iteration backup config (#1544)
- Fix ACP single-quote command parsing (#1549)
- Persist ratchet transcript before cleanup (#1550)
- Fix ratchet review comment placeholders (#1546)
- Fix starting run script stop (#1545)
- Preserve rejected chat message recovery (#1543)
- Fix terminal cleanup on session persist failure (#1542)
- Handle startup failure CI and ratchet snapshots (#1534, #1540)
- Fix live kanban column filtering (#1539)
- Clear queued ACP prompts on exit (#1535)
- Fix Electron fatal error shutdown (#1541)
- Recover stale archiving workspaces (#1554)
- Correlate terminal create responses (#1553)
- Fail closed for missing ACP permission bridge (#1551)

### Documentation

- Update PostCSS version in STACK.md (#1514)

## [0.3.14] - 2026-04-09

### Added

- Add ratchet PR comment reply setting (#1493)

### Changed

- Clarify draft and closed PR workspace states (#1492)
- Create GitHub releases for manual npm publishes (#1494)

### Fixed

- Handle rerun-aware CI status classification (#1490)

## [0.3.13] - 2026-04-08

### Changed

- Upgrade vulnerable dependencies (#1487)

### Fixed

- Fix 10-minute tool timeout hard-killing active sessions (#1488)

## [0.3.12] - 2026-04-07

### Added

- Add auto-iteration workspace mode (#1464)
- Create PR automatically when auto-iteration reaches terminal state (#1467)
- Add auto-iteration progress banner to workspace view (#1471)
- Add auto-iteration resilience: timeout, recovery, and death propagation
  (#1473)
- Add strategy file and throughput metric to auto-iteration (#1474)
- Add persistent insights file for auto-iteration mode (#1475)
- Add workspace details button to view initial prompt and description (#1478)
- Allow starting ticket workspaces in planning mode (#1483)

### Changed

- Exclude auto-iteration logbook from commits in user worktrees (#1469)
- Increase auto-iteration default timeout to 10 minutes (#1476)
- Lower auto-iteration default prompt timeout to 10 minutes (#1479)
- Migrate CLAUDE ACP package to agentclientprotocol (#1481)
- Skip tool timeout for interactive user-input waits (#1482)

### Fixed

- Fix PR association missed when gh pr create exits non-zero or session ends
  (#1472)
- Prevent auto-iteration agent from self-iterating during implement step (#1480)

### Documentation

- Add Inngest payload size guidelines to AGENTS.md (#1466)

## [0.3.10] - 2026-03-20

### Added

- Add quick chat side panel to kanban board (#1287)
- Add Python development tools to Docker image (#1322)
- Add closed sessions history viewer (#1334)
- Add support for SSH GitHub URLs in project creation (#1341)
- Add execution_space_folder to Docker image (#1365)
- Add CLI authentication section to settings page (#1375)
- Add tool call execution timeout to stop hung sessions (#1378)
- Add configurable default Claude and Codex models (#1381)
- Add Restart button to session tab bar for agent recovery (#1401)
- Add workspace rename via inline edit and header menu (#1403)
- Add subtle working/waiting counts to workspace switcher (#1405)
- Auto-create default terminal for new workspaces (#1417)
- Add merge conflict detection and resolution to ratchet (#1435)

### Changed

- Validate setup terminal websocket messages with Zod (#1288)
- Move history retry cooldowns into session registry (#1291)
- Wire frontend chat debug flags to DEBUG_CHAT_WS (#1289)
- Allow all hosts in Vite dev server for Cloudflare tunnel access (#1315)
- Persist ACP thought chunks in transcript (#1296) (#1321)
- Revert "Persist ACP thought chunks in transcript (#1296) (#1321)" (#1329)
- Use shared AppContext for WebSocket upgrade handlers (#1328)
- Refactor backend module state into instance lifecycles (#1331)
- Type ACP runtime event boundary (#1333)
- Replace backend unsafe Error casts with toError (#1330)
- Set GitHub URL as default tab for new project creation (#1335)
- Evict output buffers on archive and terminal destroy (#1339)
- Keep ACP permission requests open indefinitely (#1337)
- Improve workspace header project/workspace switching (#1340)
- Preserve ACP creation lock bookkeeping during stopClient (#1338)
- Update dependencies and resolve Dependabot alerts (#1345)
- Inject session service into chat handlers (#1346)
- Enforce Codex schema drift checks in CI (#1348)
- Refactor workspace detail header into modular components (#1350)
- Make appendInitOutput atomic to prevent lost startup logs (#1347)
- Refactor SessionService into focused lifecycle services (#1349)
- Change Docker image to serve on port 7001 (#1352)
- Pass port as CLI argument to serve command in Docker (#1363)
- Use relative base path in Vite config for reverse proxy compatibility (#1366)
- Use HTTP/2 for cloudflared tunnel to fix QUIC timeouts (#1371)
- Log database path on server startup (#1374)
- Update ACP and claude-agent-acp packages (#1377)
- Pass image content through to ACP providers instead of stripping (#1379)
- Refresh Codex fallback models from app-server (#1380)
- Render Changes panel as a tree with folder expand/collapse (#1382)
- Default markdown files to preview mode in file and diff viewers (#1399)
- Migrate backend to service capsule architecture (#1398)
- Show workspace card immediately after Launch (#1406)
- Reset stale merged CI state when workspace switches PRs (#1408)
- Enable horizontal scroll for overflowing file viewer text (#1430)
- Require explicit approval for plan and user input prompts (#1431)

### Fixed

- Fix #1294: guard websocket upgrade URL parsing (#1313)
- Fix execCommand UTF-8 decoding and signal exits (#1299) (#1309)
- Fix rate limiter queue requeue race (#1297) (#1314)
- Prevent hydration race transcript clobber (#1304) (#1316)
- Fix #1301: persist assistant string/image transcript messages (#1307)
- Handle malformed run-script proxy URLs (#1298) (#1317)
- Prevent overlapping scheduler sync batches (#1295) (#1319)
- Fix #1304: prevent hydration transcript clobber (#1308)
- Fix ACP command approval scope key collisions (#1303) (#1320)
- Fix #1305: prevent ACP session cleanup race (#1312)
- Fix run-script stop/start race (#1293) (#1324)
- Fix #1302: guard stale workspace snapshot updates (#1323)
- Fix Docker build: add --break-system-packages for pipx install (#1325)
- Fix #1013: Restore planning mode keyboard shortcuts (#1327)
- Fix #1306: Evict inactive in-memory session stores (#1326)
- Fix #1342: make CLI warning banner mobile responsive (#1343)
- Fix Docker image crash from bare Prisma imports missing .js extension (#1351)
- Fix proxy-safe asset loading for reverse proxy deployments (#1364)
- Fix asset paths for reverse proxy deployments (#1367)
- Avoid loading flash on transient chat reconnect (#1368)
- Fix AI responses visually appending to previous response (#1373)
- Fix permission preset not applied to CLAUDE sessions (#1400)
- Fix clipped text in inline new-workspace prompt (#1404)
- Fix queued message loss when session send fails (#1407)
- Fix FileLockMutex stale lock stealing (#1386) (#1414)
- Fix Electron prod backend import paths (#1383) (#1413)
- Fix CI rollup casing and cancelled handling (#1388) (#1412)
- Fix env var expansion parsing bugs (#1390) (#1409)
- Fix #1389: Prevent transcript loss on persistence failures (#1410)
- Fix #1385: prevent command approval scope key collisions (#1411)
- Fix proxy fallback path sanitization (#1393) (#1420)
- Fix Codex model schema for optional reasoning fields (#1395) (#1424)
- Fix #1396: Block dispatch without workspace worktree (#1423)
- Fix #1394: validate attachments before queueing (#1422)
- Fix #1387: Serialize Electron startup and server lifecycle (#1416)
- Fix #1397: flush websocket replay queue FIFO (#1425)
- Fix issue launch Todo filtering and add regression test (#1426)
- Fix ratchet crash on PRs with large review comment payloads (#1428)
- Fix settings back link project context (#1429)

### Security

- Reject multiline SQL string literals in migrations (#1290)
- Fix GitHub clone path traversal checks (#1292) (#1310)
- Fix Windows toast injection and syntax (#1300) (#1318)
- Centralize backend env access and enforce process.env guard (#1344)
- Fix broken symlink path traversal in isPathSafe (#1384) (#1415)
- Sanitize project update issue config (#1391) (#1419)
- Fix osascript truncation escape injection (#1392) (#1421)
- Harden workspace/ACP path guards (#1396) (#1427)

### Testing

- Add tests for linear domain services (#1336)
- Fix #1353: Increase TRPC router test coverage (#1361)
- Fix #1357: Expand git and run-script backend coverage (#1362)
- Add startup/runtime coverage tests for server (#1356) (#1360)
- Add websocket setup and post-run logs tests (#1354) (#1359)
- Add backend coverage tests for #1355 (#1358)
- Increase backend critical-path coverage tests (#1369)

### Documentation

- Update docs for Linear domain and issue providers (#1332)
- Add prompt doc for configuring factory-factory.json port setup (#1402)

### Removed

- Remove workspace back link from detail header (#1311)
- Remove Docker from production image (#1370)

## [0.3.9] - 2026-02-24

### Added

- Add first-class web search tool display in session tool cards (#1237)
- Add ACP context compaction indicator state wiring (#1246)
- Add app/core enum drift guard to keep shared enum contracts synchronized
  (#1256, #1259)
- Add workspace-detail navigation affordances with Reviews workspace and
  back-link actions (#1262, #1268, #1269)
- Add stop hook to pre-push branch rename interceptor for safer interrupt
  handling (#1273)

### Changed

- Improve terminal/logs hierarchy and setup status UX (#1236)
- Centralize environment variable validation through `ConfigEnvSchema` for
  consistent startup checks (#1247)
- Centralize workspace archiving with persisted `ARCHIVING` state and hide
  archiving rows in snapshot streams (#1250, #1280)
- Unify snapshot projection semantics (`stateComputedAt`) and workspace
  derived-state assembly to reduce backend/UI drift (#1253, #1257, #1260)
- Unify CI status classification and run-script config persistence behavior
  (#1258, #1261)
- Organize settings into tabs and reuse Kanban workspace creation UI in the
  sidebar flow (#1266, #1272)
- Downgrade ratchet workspace check failures to warnings and route
  reconciliation initialization through the ratchet bridge (#1270, #1277)
- Make ACP context compaction translation type-safe and propagate
  `stopAllClients` timeout through runtime manager boundaries (#1276, #1278)
- Expand single-writer checker coverage for workspace mutators (#1267)

### Fixed

- Fix chat auto-scroll behavior during rapid tool-call expansion (#1248)
- Clear pending request state and prompt-turn timers when sessions stop (#1243,
  #1245)
- Fix sidebar/layout regressions across workspace flows: board sidebar reset on
  navigation, side-panel resize handle hit target, draggable app sidebar
  resizing, new-workspace card button wrapping, and sidebar workspace form
  overflow (#1279, #1281, #1282, #1284, #1285)
- Fix inconsistent auto-fix label naming in sidebar workspace form (#1279)

### Refactored

- Extract workspace flow types into shared modules (#1238)
- Refactor interceptor timer lifecycle handling (#1239)
- Refactor `SessionService` ACP event processing into dedicated modules (#1240)
- Refactor Codex app-server ACP adapter into focused parser/retry/negotiation
  modules (#1241, #1283)
- Extract workspace initialization startup script pipeline (#1242)
- Refactor ratchet service into focused helper modules (#1249)
- Rename session history loader service file for clearer ownership (#1274)

### Removed

- Remove dead `FEATURE_*` flags from config and admin diagnostics (#1244)
- Remove `BACKEND_PORT` marker from normal startup logs (#1271)

### Documentation

- Remove stale Linear sync deliverable comment (#1275)

## [0.3.8] - 2026-02-24

### Added

- Add `postRun` script support to `factory-factory.json` for post-session
  automation hooks (#1206)
- Add startup mode selection when creating Kanban workspaces (#1218)
- Add Kanban new-task attachment support in workspace creation flows (#1211)
- Add `@` file mention autocomplete in Kanban workspace creation (#1202)
- Add build tools to Docker runner stage for native module compilation (#1201)
- Add `CLOUD_MODE` flag for Docker tunnel control (#1199)

### Changed

- Unify workspace state projection and remove UI polling for more immediate
  status updates (#1228)
- Improve Kanban navigation and workspace creation flow, including direct
  project-name navigation and sidebar creation entrypoints (#1223, #1208)
- Update workspace and board UX with refined headers, controls, and mobile PR
  context chips (#1196, #1197, #1200, #1219, #1220)
- Group terminal logs under a single Logs tab and streamline sidebar
  tab/grouping behavior (#1230, #1231, #1232)
- Separate settings into General and Project sections for clearer configuration
  boundaries (#1215)
- Increase pasted text attachment threshold for larger input support (#1226)
- Consolidate `src/frontend` into `src/client` to simplify client structure and
  ownership (#1207)
- Revert workspace scripts to `pnpm install/dev` defaults (#1205)
- Switch local Docker development to `docker-compose` with file watching (#1203)
- Skip archive warnings for done or merged workspaces to reduce unnecessary
  prompts (#1214)

### Fixed

- Fix archived workspaces lingering in sidebar and project summary views by
  tightening archive filtering and visibility updates (#1221, #1227)
- Fix Workspaces sidebar navigation button highlighting on detail routes (#1222)
- Fix duplicate workspace entries appearing in the sidebar (#1216)
- Fix Docker-in-Docker daemon crash by adding `containerd` and vfs driver
  configuration (#1204)
- Harden JSON fallback parsing with schema validation and remove unsafe runtime
  coercions in snapshot paths (#1234, #1233)

### Refactored

- Refactor Codex ACP adapter into parser, stream, and protocol modules (#1225)
- Extract session configuration and permission services and split associated
  tests for better module isolation (#1224)
- Route conversation rename behavior through the session domain barrel API
  (#1217)
- Inject session runtime singletons through `AppContext` to centralize runtime
  wiring (#1213)
- Refactor run script service dependency-injection wiring (#1235)
- Remove deprecated or legacy compatibility paths (`KanbanIssue` alias, sidecar
  init fallback, eager CORS app context initialization) (#1209, #1210, #1212)

## [0.3.7] - 2026-02-20

### Added

- Add pre-PR branch rename interceptor (#1097)
- Add archive controls and bulk archive actions in Kanban and workspace views
  (#1101, #1107, #1138, #1159)
- Add New Workspace actions in workspace detail and Kanban Issues column (#1106,
  #1111)
- Add Docker build-and-push workflow for GHCR branch testing (#1108)
- Add PR re-review tagging comment after ratchet fixes (#1116)
- Add inline workspace creation form on Kanban board (#1123)
- Add terminal QR code and proxy script for private tunnel direct links (#1146,
  #1155)
- Add empty-state messaging for no active workspaces in side panel (#1137,
  #1152)
- Add default permission presets for ratchet and workspace sessions (#1160)
- Surface session startup failures across workspace surfaces (#1167)
- Add GitHub URL clone flow for project creation (#1169)
- Add CLI auth readiness checks to onboarding (#1185)
- Install GitHub CLI, Claude CLI, and Codex CLI in Docker image (#1172, #1177)

### Changed

- Refresh app UI/UX and iterate on Kanban and workspace information density
  (#1099, #1110, #1125, #1131, #1133, #1136, #1143, #1144, #1150, #1157, #1165,
  #1173, #1182, #1188)
- Rewrite Dockerfile/docker-compose for cloud deployment and proxy workflows
  (#1098, #1124, #1156)
- Rename auto-generated branches before push and PR (#1176)
- Improve workspace and sidebar navigation patterns across desktop/mobile
  (#1102, #1105, #1113, #1115, #1171, #1174, #1178, #1181, #1192)
- Improve mobile layout behavior and menu/header ergonomics (#1118, #1147,
  #1148, #1149)
- Improve chat follow-mode near-bottom scrolling behavior (#1121, #1122)
- Make Kanban transitions and archive interactions feel immediate (#1154, #1170,
  #1187)
- Improve ratchet reliability by gating dispatch on actionable PR signals and
  persisting toggle state snapshots (#1145, #1184, #1189)
- Move workspace quick actions into the session bar and auto-save IDE settings
  on change (#1183, #1194)
- Enforce provider CLI readiness checks and update ratchet Codex startup
  defaults (#1117, #1162)

### Fixed

- Fix active navigation highlighting and board labeling inconsistencies (#1104,
  #1128)
- Fix mobile chat reconnect getting stuck on "Connecting" (#1112)
- Fix circular JSON crash in NewWorkspaceButton onClick (#1127, #1129)
- Fix Docker runtime crashes from Prisma 7 `.ts` imports in compiled output
  (#1119, #1151)
- Fix Docker publish workflow trigger on pushes to `main` (#1135)
- Fix null `submittedAt` handling in PR review details (#1141)
- Fix Kanban archive cancel navigation and done-column UX (#1142)
- Fix admin refresh button overflow on mobile (#1153)
- Fix Launch button overlap in New Workspace form (#1179, #1180)
- Fix terminal-instance mixed-import chunk warning (#1186)
- Fix CLI health banner layout and light-mode colors (#1175, #1191)

### Security

- Bump dependency security overrides and refresh lockfile (#1193)

### Testing

- Increase backend coverage and tighten critical coverage gates (#1114, #1166)

## [0.3.6] - 2026-02-19

### Added

- Add Linear domain, crypto service, and schema migration (#1067)
- Add Linear admin configuration UI (Deliverable 2) (#1069)
- Add Linear issues to Kanban board (Deliverable 3) (#1072)
- Persist chat input attachments across navigation/refresh (#1073)
- Persist workspace tool-call expansion across navigation (#1074)
- Add Linear issue prompt, state sync, header link, and export schema (D4-D6)
  (#1079)
- Add ff proxy command with private cloudflared auth mode (#1088)

### Changed

- Improve sidebar pending-request UI and stories (#1062)
- Normalize new-session control height in tab bar (#1063)
- Temporarily hide issue tracking UI from admin panel (#1070)
- Render Codex fileChange calls as first-class cards (#1075)
- Upgrade dependencies to latest versions (#1076)
- Improve mobile layout reliability and add Playwright baseline tests (#1077)
- Speed up pending and ratchet UI feedback (#1080)
- Simplify sidebar footer and add workspace branch GitHub link (#1081)
- Simplify mobile workspace header actions (#1085)
- Enable quick actions while agent is running (#1093)

### Fixed

- Skip Codex reasoning blocks in history hydration (#1064)
- Fix interleaved FK PRAGMAs in migration runner (#1071)
- Fix queued messages stuck after stopping and restarting agent (#1083)
- Fix mobile keyboard causing full-page scroll in chat (#1084)
- Fix mobile overflow in prompts and startup forms (#1086)
- Avoid redundant chat auto-scroll writes (#1087)
- Fix knip entrypoints for CLI and backend (#1089)
- Fix stuck pending tool calls after command handoff (#1090)
- Fix mobile chat layout when keyboard opens (#1091)
- Patch Dependabot transitive vulnerabilities (#1092)
- Redirect away from archived workspace detail (#1094)
- Fix false not-pushed indicators in workspace changes (#1095)

### Documentation

- Add Linear Integration Design Doc (#1065)
- Improve Linear integration design doc (#1066)

## [0.3.5] - 2026-02-16

### Added

- Implement Codex ACP semantic follow-ups (#1044)
- Add provider CLI warning for missing installation or authentication (#1049)

### Changed

- Move agent activity into main chat and remove live activity dock (#1046)
- Simplify running status to latest reasoning (#1050)
- Unify side-panel changes and add status dots (#1052)
- Group new-session controls and clarify provider affordance (#1053)
- Render stripped plaintext in live reasoning indicator (#1054)
- Improve Storybook coverage for key app views (#1051)
- Poll for review comments every 2 minutes and include them in fixer prompt
  (#1059)

### Fixed

- Fix ExitPlanMode plan visibility and mode selection (#1041)
- Align Codex ACP tool IDs and approval semantics (#1043)
- Fix quick action prompt not auto-sending after session creation (#1045)
- Fix disappearing chat messages after refresh (#1047)
- Fix Codex PR interception for created pull requests (#1048)
- Retry queued dispatch after session stop (#1055)
- Fix chat auto-scroll when large messages expand (#1057)

### Refactored

- Refactor diff parsing to reduce cognitive complexity (#568, #999)
- Extract file processing logic to reduce cognitive complexity (#998)

## [0.3.4] - 2026-02-16

### Added

- Add Codex app-server ACP adapter (#1030)
- Add pending user-input state visibility across workspace views (#1022)
- Add queued message auto-dispatch after prompt completion (#1029)

### Changed

- Simplify live activity dock and summarize agent progress (#1026)
- Simplify workspace right-panel tabs (#1021)
- Enforce non-interactive mode for ratchet and issue dispatch (#1025)

### Fixed

- Fix Codex execution mode options when requirements are missing (#1039)
- Handle Codex `commandExecution` payloads in PR detector flow (#1038)
- Fix missing transcript entry for dequeued queued messages (#1037)
- Propagate idle transition and queue-clear snapshots on session stop (#1034,
  #1035)
- Avoid chat auto-scroll during hydration (#1036)
- Fix false frontend force-kill log on shutdown (#1033)
- Fix false orphan agent sessions in admin process list (#1031)
- Fix `/logs` hanging on large log files (#1027)
- Hide workspace immediately during archive to avoid stale visibility (#1028)

### Refactored

- Refactor duplicate code paths across UI and session loaders (#1023)
- Remove deprecated auto-fix monitor/fixer stack and unused workspace ratchet
  fields (#1019, #1020)

## [0.3.3] - 2026-02-14

### Fixed

- Fix `npx factory-factory@latest serve` failing during npm package linking
  (`Cannot destructure property 'package' of 'node.target' as it is null`) by
  removing the published `file:packages/core` dependency and in-package core
  import path

### CI

- Align npm publish workflow smoke test to use packed-tarball
  `npm exec --package ...` so npx/npm exec install-link failures are caught
  before release

## [0.3.2] - 2026-02-14

### Fixed

- Fix `npx factory-factory@latest serve` crashing at startup with Prisma runtime
  `Cannot read properties of undefined (reading 'graph')` by pinning
  `@prisma/adapter-better-sqlite3`, `@prisma/client`, and `prisma` to 7.3.0 and
  enforcing supported Node engines in package metadata
- Update installation prerequisites to match Prisma-supported Node versions

## [0.3.1] - 2026-02-14

### Fixed

- Fix npm/npx installation failure by replacing `workspace:*` dependency
  resolution for `@factory-factory/core` with publish-safe packaging

## [0.3.0] - 2026-02-14

### Added

- Add Codex model-list and reasoning schema hardening (#986)
- Add Playwright MCP screenshots with quick action and viewer UI (#981)
- Add provider-aware AgentSession migration support (#964, #975)
- Add Codex app-server adapter and manager (#962, #971)
- Add @ file mention autocomplete in chat input (#955)
- Add integration coverage for websocket and accessor paths (#958)
- Add syntax highlighting to diff viewer (#974)

### Changed

- ACP cutover: migrate runtime/protocol from custom parsers (#1000)
- Support workspace initialization from blank repositories (#988)
- Make chat bar capability-driven by provider (#982, #983)
- Move provider select beside new session button (#995)
- Keep provider preselect enabled while running (#980)
- Provider-neutralize session adapter seam follow-up (#968, #969)
- Refactor Claude sessions behind runtime adapter seam (#963, #967)
- Configure dev server setup flow for clarity (#972)
- Unify ClaudeActiveProcessSummary type source (#970)
- Auto-build @factory-factory/core in all npm scripts (#987)
- Extract shared session hydrate key builder (#993)

### Fixed

- Fix symlink escape in isPathSafe (#917) (#1010)
- Fix duplicate history replay after hydration (#1009)
- Fix non-shell -c command previews (#1008)
- Fix Run tool rendering in activity view (#1007)
- Harden Claude history loader and bound retry cache (#1006)
- Load session history without passive runtime startup (#1004)
- Fix duplicate transcript injection from ACP user_message_chunk (#1003)
- Fix session load/runtime UX and Codex chat-bar hydration (#1002)
- Show concrete workspace default provider labels (#1001)
- Refine provider UX and sync Codex capabilities (#994)
- Hydrate Codex sessions from thread/read (#992)
- Harden Codex session boundaries and clarify unsupported tool calls (#991)
- Replace raw runtime casts with Zod validation (#990)
- Remove duplicated workspace session model defaults (#985)
- Refactor ratchet session stop handling (#978)
- Reset ratchet dispatch tracking when fixer session dies without doing work
  (#976)
- Clear persisted Codex thread mappings on session clear (#973)
- Fix workspace not updating after PR creation detected (#954)
- Add exponential backoff polling for late-arriving PR review comments (#945)

### Refactored

- Remove compatibility barrels and shim aliases (#989)
- Phase 3 contract cutover: provider-neutral API/events (#965, #979)
- Enforce stricter backend dependency boundaries (#959)
- Implement core library extraction scaffolding and enum extraction (#957)
- Archive v1.1 Project Snapshot Service milestone (#961)

### Documentation

- Add Factory Factory Cloud vision and V1 MVP plan (#956)
- Add Factory Factory Cloud vision document (#892)

## [0.2.8] - 2026-02-11

### Added

- Add v1.1 Project Snapshot Service for improved workspace state management
  (#944)
- Add Factory Factory signature to agent-created PRs (#938)
- Always show session tab bar with + button for easier session management (#948)

### Fixed

- Fix snapshot_removed not clearing workspace.get cache (#952)
- Fix #912: Catch unhandled sendRaw rejection in sendInitialize and
  sendRewindFiles (#946)
- Fix CI status computation to handle NEUTRAL conclusion (#947)
- Fix #935: Prevent workspace from tagging old merged PRs (#939)
- Fix #914: LoggerService crash on circular references (#925)
- Fix logger service to expand environment variables in BASE_DIR (#934)
- Fix workspace tab status drift and stuck loading state (#931)

### Changed

- Unify workspace status with snapshot single writer (#949)
- Dedupe workspace, chat, and fixer flows across stack (#941)
- Unify workspace init script messaging (#906)
- Refresh README with npx instructions and comprehensive updates (#933)

### Refactored

- Enforce single-writer ownership and fix test ABI setup (#951)
- Enforce safer promise handling with Biome rules (#950)
- Enforce @ imports and remove compatibility barrels (#942)
- Refactor websocket handlers and queue policies (#940)
- Remove unused REST and MCP routing surfaces (#943)
- Remove redundant init script banner, keep inline chat message (#932)

## [0.2.7] - 2026-02-10

### Added

- Add app running play indicator to sidebar and Kanban cards (#763)
- Add searchable server logs page with filtering and download (#848)
- Add expandable rows with formatted JSON to logs page (#858)
- Add session management UI with increased p-limit concurrency to 20 (#856)
- Add re-review request step to ratchet dispatch prompt (#876)

### Changed

- Change default theme from system to dark (#864)
- Improve workspace init UX with chat-first queueing (#878)
- Start Claude session eagerly during workspace init (#874)
- Show factory config for all projects in admin panel (#882)
- Open Dev Logs panel when starting workspace run script (#884)
- Replace init banner with inline spinner (#886)
- Make kanban board and list view mobile responsive (#901)
- Add mobile-responsive layout with hamburger menu sidebar (#896)

### Fixed

- Fix ratchet to check for any working session, not just non-ratchet ones (#838)
- Fix session process manager race condition (#865)
- Fix sessions stuck in loading state (#867)
- Fix cross-process race condition in resume mode file lock (#866)
- Fix PR comment updatedAt validation error (#871)
- Fix dev server child processes not killed on shutdown (#875)
- Fix session loading stuck on cold start (#872)
- Fix workspace reorder triggering page refresh (#885)
- Fix non-selected session tab status icons (#891)
- Fix intra-domain import: use worktreeLifecycleService.setInitMode directly
  (#889)
- Fix run script STOPPING leak on process exit (#897)
- Fix queued messages disappearing when switching workspaces (#868)
- Fix queued messages disappearing on page refresh (#855)
- Fix GitHub CLI bot comment validation error (#857)
- Fix infinite loading when session loads from history (#861)
- Fix session stuck in loading phase after creation (#863)
- Fix centered terminal text alignment (#859)
- Show actual error message when Mermaid diagram fails to render (#851)
- Fix resume modes file write race condition with atomic rename (#853)

### Refactored

- Enforce architecture boundaries and isolate DB access (#840)
- Enforce layer boundaries: tRPC/routers must use services, not accessors (#839)
- Add session domain single-writer boundary (#842)
- Refactor Claude session runtime lifecycle ownership (#843)
- Centralize backend runtime constants and lock safety warnings (#845)
- Tighten TS typing and ban z.any usage (#847)
- Refactor session store into focused modules (#849)
- Remove inline Biome ignores and enforce zero policy (#850)
- Refactor PR detail panel to reduce cognitive complexity (#571) (#862)
- Extract file lock mutex and atomic write utilities (#873)
- SRP refactor: Phase 1 — Foundation & Domain Scaffolding (#879)
- SRP refactor: Phase 2 — Session Domain Consolidation (#883)
- SRP refactor: Phase 3 — Workspace Domain Consolidation (#887)
- SRP refactor: Phase 4 — GitHub Domain Consolidation (#890)
- SRP refactor: Phase 5 — Ratchet Domain Consolidation (#894)
- SRP refactor: Phase 6 — Terminal Domain Consolidation (#893)
- SRP refactor: Phase 7 — Run Script Domain Consolidation (#895)
- SRP refactor: Phase 8 — Orchestration Layer (#898)
- SRP refactor: Phase 9 — AppContext & Import Rewiring (#899)
- SRP refactor: Phase 10 — Validation & Stabilization (#900)
- Improve test coverage for domain services with edge case tests (#902)

### Documentation

- Write server logs to file instead of terminal (#844)
- Ratchet should @ mention reviewers when responding to comments (#881)
- Clean up ratchet sessions when work is finished (#877)
- Skip merged and disabled workspaces in ratchet poll loop (#852)
- Enable parallel workspace archiving by removing global isPending check (#870)
- Enable parallel workspace archiving and skip confirmation for merged PRs
  (#854)
- Reduce GitHub API polling and add rate limit backoff (#860)
- Archive v1.0 SRP Consolidation milestone (#904)

## [0.2.6] - 2026-02-08

### Fixed

- Fix #824: Skip branch rename for additional Claude sessions (#832)
- Fix tool call message rendering (#834)
- Fix session hydration and live message parity (#818)
- Fix tool preview height clipping in live activity box (#817)
- Fix #810: Adjust tool preview height in resizable live activity box (#813)
- Fix #802: Indicate factory-factory.json detection during project import (#814)

### Changed

- Harden transcript hydration, lineage guards, and streaming consistency (#836)
- Show workspace initialization status immediately after creation (#833)
- Unify chat state with a single SessionStoreService (#827)
- Simplify and clarify ratcheting UI and documentation (#821)
- Disable partial assistant message streaming (#829)

### Refactored

- Remove legacy message state bypass APIs and protocol artifacts (#830)
- Skip pre-commit hooks when archiving workspaces (#828)
- Fix ratchet to only dispatch when CI is in terminal state (#823)
- Treat idle non-ratchet sessions as idle for ratchet (#816)
- Refactor ratchet decision flow and diagnostics (#811)

### Added

- Add visual indicators for pending plan approval and user questions (#771)
  (#815)

## [0.2.5] - 2026-02-07

### Added

- Centralize sidebar status and add CI chip (#799)
- Enable concurrent multi-workspace archiving (#787)
- Enhance GitHub issue prompt with orchestrated workflow (#783)

### Changed

- Unify session runtime status model and transport (#807)
- Unify CI status icons across workspace views (#806)
- Simplify ratchet to a single idle-gated dispatch loop (#798)
- Batch session hydration to eliminate tab-switch replay flicker (#797)
- Move live activity drag handle from bottom to top (#796)
- Improve archiving workspace overlay with multi-ring animation (#791)
- Enable noImplicitOverride TypeScript compiler option (#795)
- Increase Vite chunk size warning limit to 5MB
- Update homepage URL to https://factoryfactory.ai

### Fixed

- Fix sidebar width localStorage persistence (#808)
- Fix #800: Unify the Markdown loading logic (#804)
- Fix #727: Introduce guarded run-script runtime state machine (#792)
- Fix #750: Add lint guardrails for unsafe JSON.parse casts and unknown resolver
  casts (#794)
- Fix #747: Validate persisted JSON stores with Zod schemas (#793)
- Fix #748: Use shared schema for frontend backup import parsing (#789)
- Fix #746: Schema-validate GitHub CLI JSON responses (#788)
- Fix task list clipping and blank state during TodoWrite (#784, #786)
- Fix queued message ordering to use dispatch time instead of queue time (#782)

### Refactored

- Validate Claude stream JSON and session JSONL inputs at parse boundaries
  (#745, #790)
- Refactor chat handler registry to eliminate message payload casts (#785)

## [0.2.4] - 2026-02-06

### Added

- Show GitHub issue details in side panel (#777)

### Changed

- Improve session status indicators during workspace startup (#774)
- Format statuses in status dropdown (#776)
- Lighten secondary text color in dark mode (#769)
- Unify session start semantics across WebSocket and tRPC (#773)

### Fixed

- Fix workspace WAITING flicker during GitHub issue dispatch (#772)
- Clear workspace notification glow on selection (#775)
- Harden Claude protocol control responses with schema validation (#755)

### Refactored

- Refactor attachment validation to reduce complexity (#778)
- Enforce PRSnapshotService as single writer for workspace PR fields (#770)
- Phase 4: Backup/Import v2 and Compatibility Hardening (#722)

### Documentation

- Ratchet reliability: design doc + stale CI guard + agent branch sync (#762)

## [0.2.3] - 2026-02-06

### Added

- Add draggable height resize to live activity feed (#757)
- Show starting state for issue workspace auto-start (#758)

### Changed

- Stabilize live activity dock with internal tool scrolling (#754)
- Clear ratchetActiveSessionId on session exit (#760)

### Fixed

- Fix chat replay flicker by showing loading state during reconnect (#756)
- Fix agent messages lost when Claude process is replaced (#752)
- Fix kanban column scrolling when items overflow (#753)
- Fix crash when argumentHint is non-string in slash command cache (#743)

## [0.2.2] - 2026-02-06

### Added

- Show factory-factory.json preview on new workspace page (#709)
- Add missing workspace attention glow animation (#731)

### Changed

- Enable noUncheckedIndexedAccess for safer array/object indexing (#741)
- Simplify ratchet flow and unify working-state derivation (#711)
- Improve attachments (#701, #714)
- Extract workspace list page subcomponents + shared create hook (#703)
- Stay on kanban view when starting workspace from GitHub issue (#653)
- Consolidate fixer sessions and PR snapshot writes (#691, #697)
- Enable text selection in toast notifications (#718)

### Fixed

- Fix ratchet missing repeated CI failures (#736)
- Fix Claude process timeout during workspace initialization (#729)
- Fix unhandled promise rejection from ClaudeClient error events (#717, #721)
- Fix Claude keepalive activity timeout (#712)
- Fix unhandled promise rejection from stdin stream errors (#702)

### Refactored

- Phase 3: Schema cleanup and legacy surface removal (#693, #719)
- Phase 2: Unify workspace creation orchestration (#692, #706)
- Remove workflow/session selectors and default session startup (#720)
- Remove adaptLegacyCreateInput compatibility path (#713, #715)

## [0.2.1] - 2026-02-05

### Added

- Data import option to initial project setup screen (#665)
- Domain model consolidation design documentation (#695)

### Changed

- Bump process memory limit from 2GB to 10GB to reduce OOM kills (#696)
- Make ratchet review fixer fully autonomous - no longer asks for user input
  (#690)

### Fixed

- Fix sendMessage unhandled promise rejections when protocol stream breaks
  (#696)
- Fix ratchet state update to only occur after confirmed message delivery (#696)
- Fix placeholder PR number in pr-review-fix prompt to dynamically resolve from
  current branch (#690)

### Refactored

- Refactor slash command palette key handling to reduce complexity (#649)
- Refactor GitHub CLI error classification to reduce complexity (#652)

## [0.2.0] - 2026-02-05

### Added

- Unified Ratchet system for PR automation (#565)
- Live agent activity dock (#639)
- Rendered plan view with inline expansion (#597)
- Data export/import for database backup and restore (#617)
- Workspace-level ratcheting toggle (#657)
- Ratchet visual indicators with animated border (#659, #660)
- Pulsing red glow to waiting workspaces in sidebar (#663)
- Temporary ratcheting animation after git push (#661)
- Auto-start agent with GitHub issue prompt when starting from Kanban (#642)
- Auto-start Claude session during workspace init (#621)
- Prisma migration drift check (#630)
- Use icons for session tab status (#640)

### Changed

- Simplify ratchet UX and behavior (#678)
- Simplify kanban board to 4 columns with GitHub issues (#638)
- Make workspace attention glow event-driven (#682)
- Limit waiting workspace pulse animation to 30 seconds (#676)
- Replace marching ants animation with yellow spinner (#662)
- Remove deprecated CI and PR Review settings sections (#658)
- Standardize tab button and prompt card UI (#612, #624)
- Improve question/plan prompts for chat input (#595)
- Place new workspaces at top (#594)
- Add PR reference comment instead of closing issue when PR is merged (#637)
- Close associated GitHub issue when archiving workspace (#632)
- Detect workspace worktree branches as auto-generated (#634)
- Use pnpm exec for lint-staged hook (#650)

### Fixed

- Fix ratchet agent not running after prompt submission (#673)
- Fix ratchet service to detect line-level review comments (#664)
- Detect edited PR comments in ratchet system (#683)
- Fix thinking streaming display (#641)
- Add missing migration (#629)
- Override brace-expansion to 5.0.1 (#622)

### Refactored

- Refactor chat input UI composition complexity (#573, #655)
- Unify diff parsing/rendering utilities (#611, #680)
- Consolidate date formatting utilities (#675)
- Simplify chat hooks by extracting sub-hooks (#614, #667)
- Split workspace detail container + move auto-scroll hook (#600, #671)
- Refactor chat reducer dispatch complexity (#572, #636)
- Refactor PR diff line rendering to remove Biome ignore (#570, #635)
- Refactor chart tooltip rendering complexity (#577, #633)
- Refactor agent activity renderers into modules (#609, #626)
- Refactor claude-types message checks complexity (#578, #627)
- Refactor session file logger summary extraction (#579, #628)
- Unify dev logs WebSocket hook with shared transport (#613, #619)
- Split admin route into sections and shared formatters (#620)
- Extract shared pathExists helper (#656)
- Extract tool truncation constants (#596)

### Documentation

- Update docs for ratchet, GitHub integration, and kanban (#677)

## [0.1.6] - 2026-02-03

### Added

- Resume existing branch flow (#583)
- GitHub Issues integration to workflow selector (#559)
- Drag-and-drop workspace reordering (#540)
- Automatic CI fixing sessions when CI fails (#495)
- Create PR button to workspace detail view (#500)
- Claude process status indicator (#536)
- Auto-detect GitHub owner/repo from git remote when creating projects (#582)
- Default workspace session creation (#584)
- Show startup script logs during workspace setup (#556)

### Changed

- Replace chat status bar with subtle tab status dot (#591)
- Persist tab scroll state across navigation (#585)
- Cache slash commands for offline palette (#535)
- Always play workspace completion sound regardless of focus or active workspace
  (#508)
- Move Create PR button inline with workspace title (#538)
- Always show refresh button in factory config section (#527)
- Use small button size for new workspace button (#507)
- Stop dev process and close terminals when archiving workspace (#537)
- Commit on archive cleanup (#526)
- Update deps and polish reviews UI (#516)

### Fixed

- Fix session resume ordering (#593)
- Fix slash menu keyboard scroll (#592)
- Fix Claude status on reconnect (#588)
- Fix paste attachments without contentType (#587)
- Fix workspace archive failing when worktree is not a valid git repo (#557)
- Fix pasted text attachments not responding to interactive requests (#549)
- Fix migrations (add_auto_fix_ci_issues_setting) (#539)

### Refactored

- Split session service modules (#564)
- Refactor paste handling complexity (#566)
- Introduce AppContext wiring (#554)
- Refactor workspace services (#555)
- Decouple message state transport (#551)
- Decompose Claude client/process concerns (#553)
- Split workspace detail route (#550)
- Consolidate Claude protocol types (#552)
- Refactor chat message handlers into registry (#534)
- Consolidate chat protocol types (#533)
- Extract chat transport handling (#531)
- Split chat reducer slices into files (#530)
- Refactor message state machine (#529)
- Refactor chat reducer into slices (#524)
- Refactor cognitive complexity (#528)
- Remove addressable Biome ignores (#563)
- Remove Next directives and relax chunk warning (#532)

## [0.1.5] - 2026-02-02

### Added

- Undo support via rewind_files control request (#484)
- CI monitoring service with automatic session notifications (#465)
- Model usage and cost tracking to chat UI (#481)
- Large paste and drag-drop attachment support (#480)
- Keyboard shortcuts to chat bar (#497)
- Option to toggle completion sound in admin settings (#483)

### Changed

- Align sidebar workspace rows (#505)
- Align review UI with chat styling (#501)
- Unify New Workspace button behavior across UI (#474)
- Remove icon from Dev Logs tab, keep connection status dot (#482)

### Fixed

- Fix initial slash command loading (#509)
- Fix compaction flow and queue handling (#504)
- Fix assorted code review feedback (#510)
- Fix migration checksum handling (#499)
- Make WS session logging async and dev-only (#496)
- Fix PR merged state not showing in UI (#489)
- Fix workspace header controls layout consistency (#478)
- Fix session tab close requiring double-click (#477)

### Documentation

- Add agents guide and align contributing (#488)

## [0.1.4] - 2026-02-02

### Added

- Slash command discovery and autocomplete (#462)
- Workspace notification system for agent completion (#467)
- Shift+Tab keyboard shortcut to toggle plan mode (#464)
- Smart delta compression for WebSocket message replay (#441)
- Handle SDK events: context compaction, task notifications, and status updates
  (#461)
- Differentiate system message subtypes (#460)

### Changed

- Refactor chat-input.tsx into modular components and hooks (#472)
- Show branch name in sidebar instead of workspace name (#471)
- Align Claude Code message handling with official SDK (#446)
- Replace ultrathink suffix with SDK set_max_thinking_tokens (#458)

### Fixed

- Fix New Workspace button size in Kanban view (#475)
- Fix message ordering when mixing ordered and unordered messages (#473)
- Handle control_cancel_request and dismiss stale permission dialogs (#468)
- Fix diff vs main to prefer origin/main over local main (#469)
- Fix quick action not executing when clicked (#466)
- Fix ExitPlanMode and add comprehensive Zod schemas for tool inputs (#459)
- Fix code review issues: config caching, division by zero, and opacity
  inheritance (#445)
- Fix message ordering by using backend-assigned order instead of timestamps
  (#443)
- Fix node-pty spawn-helper permissions for npx installs (#442)
- Fix "Cannot read properties of undefined (reading 'length')" during tool
  streaming (#440)

## [0.1.3] - 2025-02-01

### Fixed

- User messages appearing at top instead of chronological position (#438)
- Express 5 sendFile requiring root option for SPA fallback (#437)

### Changed

- Grouped copy and cancel buttons for queued messages (#436)

## [0.1.2] - 2025-02-01

### Added

- Message state machine for unified chat message tracking (#426)
- Terminal tabs inline in bottom panel tab bar (#420)
- Quick actions dropdown to chat bar (#414)
- Cancel button for inline queued messages (#433)

### Fixed

- Spinner not showing for subsequent messages in chat session (#434)
- Queued messages losing styling after workspace navigation (#431)
- Fetch latest from origin when creating git worktrees (#428)
- Caching issues requiring hard refresh after deployments (#421)
- Diff viewer line numbers overlapping for large files (#418)
- Message handling during AskUserQuestion and ExitPlanMode prompts (#405)
- Queued messages disappearing on page refresh (#411)
- Memory leaks from uncleared intervals/timeouts in RateLimiterService (#410)
- Spurious warning when archiving workspace (#417)
- Empty catch blocks with proper error handling (#413)
- Unhandled NotFoundError when refreshing during session startup (#408)
- Security vulnerabilities via pnpm overrides (#404)
- Code scanning security alerts (#401)

### Changed

- External link icon added to GitHub link with reduced footer padding (#419)
- Type safety improvements for WebSocket handlers and chat state management
  (#415)
- Consolidated terminal/devlog panel into single row (#409)
- Replaced phase label with GitHub repo link in sidebar footer (#416)
- Skip archive confirmation for workspaces with merged PRs (#406)
- Removed padding from PR link button in sidebar (#432)
- Removed unused Claude message state machine methods (#430)

### Infrastructure

- Automatic tag creation added to npm publish workflow (#422)
- Screenshot added to README (#403)

## [0.1.1] - 2025-01-31

- Initial npm release
- NPX distribution support (#400)

## [0.1.0] - 2025-01-31

### Added

- **Workspace Management**: Create isolated git worktrees for parallel
  development
- **Claude Code Integration**: Real-time streaming chat with Claude Code CLI
- **Terminal Sessions**: Full PTY terminal per workspace
- **Session Persistence**: Resume previous Claude sessions
- **Electron App**: Cross-platform desktop application (macOS, Windows, Linux)
- **Web App**: Browser-based interface with hot reloading
- **CLI Tool**: `ff` command for server management
- **Image Upload**: Attach images to chat messages
- **Markdown Preview**: Live preview with Mermaid diagram support
- **Extended Thinking**: Real-time thinking display for extended thinking mode
- **Task Tracking**: Visual panel for tracking tool calls and tasks
- **Quick Actions**: Fetch & rebase, and other common operations
- **Branch Renaming**: Automatic branch name suggestions based on conversation
- **Project Configuration**: `factory-factory.json` for project-specific
  settings

### Features

- Multiple Claude Code sessions running in parallel
- Each workspace gets its own git branch and worktree
- WebSocket-based real-time communication
- SQLite database for session and workspace persistence
- GitHub CLI integration for PR workflows
- Model selection (Claude Sonnet, Opus, Haiku)
- Dark/light theme support

### Developer Experience

- TypeScript with strict mode
- Biome for linting and formatting
- Vitest for testing
- Storybook for component development
- tRPC for type-safe APIs
- React Router v7 for routing
- Tailwind CSS v4 for styling
