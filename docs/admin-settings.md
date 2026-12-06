# Settings

Open Settings from the app navigation. Each section has its own URL, so you can
bookmark it and use the browser's Back button:

- **General** (`/admin`): notifications, preferred IDE, and chat defaults.
- **Workspace** (`/admin/workspace`): child workspaces, ticket dispatch prompts,
  and PR review defaults.
- **Integrations** (`/admin/integrations`): Codex accounts, CLI authentication,
  and Slack. Each connected Slack workspace shows whether an app-level token
  (`xapp-`) is saved for Socket Mode event intake; add, replace or remove it
  from the workspace row. It must come from the same Slack app as the bot token,
  and the bot needs the `users:read` scope so the app can be confirmed. Saved
  tokens are never shown or prefilled. Open **Slack setup guide** in the Slack
  card for setup steps and links to Slack. Slack automations also need the
  server started with `AGENT_SLACK_INTAKE_ENABLED=true`; it is off by default.
  See [Slack automations](#slack-automations).
- **Appearance** (`/admin/appearance`): color scheme, text size, and fonts.
- **Voice** (`/admin/voice`): voice mode and Deepgram credentials.
- **Audit log** (`/admin/audit`): records every tool call of every agent session
  and streams the records to an S3 bucket for a security review. Off by default.
  See [Audit log](#audit-log).
- **System** (`/admin/system`): API usage, processes, app information, backups,
  and worktree, branch and snapshot cleanup. Diagnostics poll only while this
  section is open; loading or failed diagnostics never block other settings.
- **Server logs** (`/admin/logs`): searchable logs; `/logs` remains available.
- **Project settings** (`/admin/project`): expand a project row to edit its
  factory configuration and issue tracking inline. One project is expanded at a
  time; opening another collapses the previous one. Unsaved edits survive
  collapsing or switching rows while you stay in Project settings. Expanding
  rows does not add browser history entries. This does not change the selected
  project elsewhere. Links to `/admin/project?project=:slug` expand that project
  directly; old `/projects/:slug/settings` bookmarks redirect here. Project
  settings use the same section navigation without an in-page breadcrumb.

Settings keeps the project picker in the top navigation, followed by
**Settings**. Use it to return to a project board, switch projects, or create a
project. Settings still apply globally.

Toggles and preset selects save immediately. Text and secrets use explicit Save
or Connect actions; custom IDE commands and custom font families also submit
with Enter. Failed saves preserve text for retry. Sliders save when you finish
the interaction. Color pickers save when focus leaves the picker, so click or
tab to another control after choosing a color. Linear credentials and their
validated team are submitted together with Save.

Scheduled automations are managed from **Automations** in the sidebar. The
management page replaces the former Periodic Tasks settings editor. See the
[periodic-task capsule guide](../src/backend/services/periodic-task/AGENTS.md)
for schedule and run behavior. Event automations created from chat are listed on
the Automations page too, start paused, and run only after you select Enable;
see [current limits](#current-event-automation-limits).

## Audit log

The audit log records each tool call an agent makes (commands, file edits and
the rest), in every session of both Claude and Codex, with its working
directory, session, and outcome (including calls that failed or were denied, and
why). Records are sent to your S3 bucket every 30 seconds by default. Nothing is
recorded, written to disk or sent until you turn it on, and turning it off again
deletes anything not yet delivered.

- **Needs** the AWS CLI v2 signed in on this computer (`aws sso login` or
  `aws configure`); Factory Factory uses that login and stores no AWS keys.
  Choose a bucket, region and optionally a key prefix, AWS profile, endpoint
  (for an S3-compatible store), KMS key, AWS CLI path and upload interval.
  **Test connection** checks the AWS CLI's existing credentials and writes one
  small object; it does not sign you in. With an S3-compatible endpoint (which
  has no AWS identity service) it skips the identity check and says only that it
  connected.
- **Never stored:** tool output. File edits keep a path and a content hash, not
  the content. Commands and paths can still be sensitive; known secret shapes
  are redacted, best effort. Use a private bucket.
- **Delivery never pauses an agent.** If the AWS login expires or the bucket is
  unreachable, a banner appears on every page with the fix (for a stale login,
  the `aws sso login` command to copy), and records queue on disk, up to 256 MB,
  until delivery resumes. The Audit log section shows who is signed in and what
  is waiting.
- **Recommended bucket policy:** allow this login `s3:PutObject` on the prefix
  only, with versioning and Object Lock on the bucket, so the writer cannot
  remove what it wrote.
- **What it cannot show:** the effect of a command (which AWS account it ran
  against), or what a script an agent runs does inside. An analyzer should treat
  a missing heartbeat, or a `config` record saying the log was disabled, as a
  finding.
- **Managed installs:** start the server with `TOOL_AUDIT_LOCKED=1` (or `true`)
  to make the settings read-only in the app, and set `TOOL_AUDIT_BUCKET` and
  `TOOL_AUDIT_REGION` (and optionally `TOOL_AUDIT_PREFIX`, `TOOL_AUDIT_PROFILE`,
  `TOOL_AUDIT_ENDPOINT_URL`, `TOOL_AUDIT_KMS_KEY_ID`) to turn the log on from
  the environment. Agents cannot change the server's launch environment.

The record format and design are in the
[design note](design/tool-call-audit-log.md); the capsule guide is
[tool-audit](../src/backend/services/tool-audit/AGENTS.md).

## Slack automations

A Slack automation needs a Slack app of its own, connected under
**Integrations**:

- Socket Mode on, and an app-level token with `connections:write` saved for the
  workspace.
- Event Subscriptions on, with the bot events `message.channels` (public
  channels, bot scope `channels:history`) and `message.groups` (private
  channels, bot scope `groups:history`). Request URLs are not used.
- Bot scopes `users:read` and `channels:read`/`groups:read`, and the bot invited
  to every channel the automation selects.
- No other listener on the same app: Slack spreads an app's events across all
  its open connections, so another listener would receive some of them. Two
  workspaces connected here with the same app are both refused.

Rotating `xoxe.` bot and app-level tokens are accepted but are not refreshed
automatically; save a new one when it expires.

To turn a Slack automation on, select **Enable** while intake is switched on.
Its Slack trigger reads Starting, first "Connecting…", then "Connected; waiting
for test message" once the listener is connected, usually within 15 seconds.
Copy the message the trigger shows, for example
`Factory Factory check 7kq2-m9xh-c4tr`, and post it as an ordinary message (not
a thread reply, not with a file) in each listed channel within ten minutes. Each
channel shows Received at the next refresh, and the trigger reads Listening once
every channel has it. If the ten minutes pass first, the trigger returns to
Paused; select **Enable** again for a new message.

### Start a workspace with an emoji

Subscribe the bot to `reaction_added` and add the `reactions:read` bot scope.
Keep the message subscriptions above for verification. Add `chat:write` if the
automation can reply in a thread, DM the reactor, or post a forwarding notice.
Reinstall the app after changing bot scopes.

In the project where the work should run, choose **Automations → Create
automation → Slack reaction**. Pick a Slack workspace and channel, enter an
emoji name and a prompt, then select **Create paused automation**. Use **Edit
automation** to set shared instructions, restrict reactors by comma-separated
Slack user IDs, or add another emoji for the same channel.

You can also ask an agent to propose it from a workspace in the project. For
example, “Create a Slack reaction automation for #bugs. Use :mag: to investigate
and :test_tube: to reproduce.” Review the proposed channel, emoji rules, and
prompts before selecting **Create automation**. Provider, model, reasoning, and
shared instructions apply to all rules in an automation.

Create the automation, then select **Enable**. For each rule, post the displayed
test message as a new channel message and add the rule's emoji to it within ten
minutes. If the rule restricts reactors, have an allowed reactor add the emoji.
The test reaction proves delivery and creates no workspace. Once the rule is
listening, reacting to a report or to a reply starts the session. Further
reactions to that thread reuse the run for that rule.

Each session starts with the marked message and, by default, nearby context from
its thread through the reaction. It can call **Read Slack thread** to catch up.
The automation starts with read-only access. Select **Reply in thread** in the
channel settings or rule to let the session send a reply there. Pausing the rule
or moving it to another channel revokes that session's Slack access. Previously
read-only sessions retain that limit.

By default FF DMs the reactor when the run finishes or fails. You can also
enable a DM when the agent posts a question. Cancellation suppresses outcome
DMs. The DM has a workspace link when FF runs with a configured `ff tailscale`
origin, or the run ID otherwise. The **Runs** tab shows delivery receipts. When
a reply is marked uncertain, check the Slack thread and use **Mark reviewed** to
let the agent send another reply.

Turn on **Continue in Factory Factory from Slack** in the reaction automation to
let people continue an existing workspace from the linked Slack thread. Factory
Factory posts a notice in that thread first. This needs `chat:write` even if the
agent is read-only. After the notice, an ordinary human reply goes to the
original session when exactly one linked workspace is eligible. The rule's
allowed-reactor list also applies to replies. Busy sessions receive the reply on
their next turn. If the session was stopped, resume it in Factory Factory within
24 hours to receive pending replies. If the thread has no eligible workspace or
has more than one, Factory Factory skips the reply. Replies never start a
workspace. Check **Runs** for the notice receipt and **Admin → Integrations →
Slack** for recent reply status. If FF cannot confirm the notice was posted,
check the Slack thread before selecting **Post a new notice** on the receipt.

## Current event automation limits

- GitHub triggers run on `labeled` and `reopened` issue events, read by polling
  about once a minute. `opened` and `edited` can be saved but not enabled; pull
  request, comment, review and CI events are not triggers. See the
  [webhook intake proposal](design/github-webhook-intake.md).
- Creator and sender filters cannot be enabled.
- A schedule trigger cannot be enabled in an event automation; schedules belong
  to scheduled automations.
- A natural-language filter judges only the triggering event's own text (issue
  title and body, or the Slack message), not thread or channel context.
- Logical export and import restore automation bodies paused and Slack
  connections without tokens, but omit GitHub connections, event configuration,
  activation, Slack reaction settings and delivery receipts, and run and event
  history. The complete backup is the database file together with the server's
  `encryption.key`, which saved tokens need.
- Slack intake is off unless the server starts with
  `AGENT_SLACK_INTAKE_ENABLED=true`, and stays off by default until a live check
  against a dedicated Slack app passes.
- Slack reaction rules can allow replies in their linked thread. GitHub runs and
  Slack message rules do not post back to the source.

## Appearance

Color scheme, color overrides, font size, and fonts are saved with the other
user settings and apply on every device that opens this server. Mode is saved in
the browser and does not sync across devices. Presets save immediately; custom
font-family text requires **Save** or Enter. Color pickers save when focus
leaves the picker; sliders save when you finish the interaction.

- **Color scheme** picks a palette. Factory is the default; GitHub, One,
  Solarized, and High contrast are inspired by the corresponding editor themes.
  Every scheme has a light and a dark variant, chosen by **Mode** (or the
  sun/moon toggle in the sidebar). High contrast uses pure black and white with
  solid borders.
- **Background color** and **Text color** override the scheme's page background
  and primary text in both light and dark mode. Cards and secondary text are
  blended from the overrides, but contrast is not checked. Use **Reset** next to
  a color to return to the scheme's own value.
- **Font size** scales the root font size from 75% to 175%. All text and spacing
  defined in `rem` follows it, including the terminal, independently of browser
  zoom.
- **Interface font** and **Monospace font** offer a few preset stacks plus
  **Custom** for any font installed on the device. Geist, Inter, IBM Plex Mono,
  and the Atkinson Hyperlegible faces ship with the app (`public/fonts/`, each
  with its SIL Open Font License), so they work offline and never delay first
  paint; the browser downloads a face only once text uses it. Monaco and the
  system stacks use fonts already on the device. A custom value is a CSS
  `font-family` list and may contain only letters, numbers, spaces, quotes,
  commas, periods, underscores, and hyphens.

**Reset appearance** returns every saved appearance preference to its default;
it does not change Mode. The last applied appearance is cached in the browser so
a reload does not flash the defaults before the saved settings load.

The title bar, sidebar, and pane/tab headers share a theme-relative surface,
while content keeps its own background. Dark mode raises the navigation surface
and strengthens pane boundaries. High Contrast retains its black/white surfaces.
The installed-app title bar keeps a visible separator when navigation is
collapsed. Its separator sits below the native window-control area so the line
stays visible across the full window width.

In the installed desktop PWA, the browser-owned corner backgrounds follow the
page color and dim with search and other dialog backdrops. Closing a dialog
restores the current page color; the browser still draws the window buttons. The
saved Mode is also applied before React starts, so a refresh initializes the
corner backgrounds with the selected light or dark mode.

Tooltips, menus, popovers, dialogs, and sheets treat the bottom of the native
title bar as the top edge of their usable area. Tooltips for title-bar controls
open into the page below it, including the side-panel toggles.

## Notifications

**Desktop notifications** start off on each browser or desktop-app profile.
Turning it on requests browser permission directly from the switch. Completion
events never request permission in the background. Permission and the opt-in are
local to this browser; they do not change another device's notifications.
Blocked browsers show instructions to allow notifications in browser settings.
Unsupported browsers keep the switch disabled. Turning it off stops desktop
alerts without changing completion sounds.

Selecting a completion notification closes it, focuses the app, and opens the
workspace using its current project. Deleted workspaces show an error instead of
navigating to a stale link. Notification tags use workspace IDs, so workspaces
sharing a name remain separate. With Web Locks and browser storage available,
one tab claims each completion before playing its sound or showing its alert.
The browser remembers the latest 1,000 completion identities; an older
completion can alert again after it is evicted. Each tab still receives its
attention indicator. If Web Locks or storage is unavailable, alerts fall back to
per-tab delivery and recent in-memory deduplication, so separate tabs may each
alert.

**Play completion sound** saves to the server and applies across devices. Voice
mode suppresses the completion chime while microphone capture is active,
including listening and thinking phases. Desktop alerts and sounds can be
enabled independently. App badges are deferred because completion attention
currently has no reliable unread/acknowledgement lifecycle; a badge count could
stay stale after a workspace is viewed.

## Backup imports

New exports use schema version 8 with the `base-json-question-responses-1`
partial coverage manifest. This cumulative profile includes base logical
metadata, periodic configuration and workspace links, retained periodic
execution history, automation definition bodies, Slack connection metadata and
local question response summaries. The `questionResponses` capability is version
1 and restores summaries for sessions created by the import. Summaries include
the questions, selected answers, custom answers, and notes. Provider-marked
private responses carry a redaction marker in place of answer and note text.
Repository/worktree files, provider history bytes, raw tool content, archives,
mail, secrets, native account homes and live runtime authority are excluded.
Paths and provider-session IDs may remain metadata. Workspace.creationMetadata,
WorkspacePR.observation on actual included PR rows,
AgentSession.providerMetadata and PeriodicTaskExecution.launchSnapshot preserve
SQL NULL versus top-level JSON null. All six version-1 recovery sections are
required, including when empty. The current profile requires all 42 canonical
model classifications and its exact global exclusions. Frozen older profiles
retain their historical capabilities, null semantics and warnings. Imports with
unknown capabilities or sections fail before opening the writer. Versions 4–7
retain their legacy behavior and report no versioned coverage declaration.

Archived workspaces no longer keep their original attachments or a successful
setup log, so their exports normally omit them. Rows not yet cleaned up still
export both, and archived rows imported from an older backup lose them on a
later cleanup run (see
[data backup guide](../src/backend/orchestration/data-backup/AGENTS.md)).

The current-session result and its exact JSON download include partial-coverage
warnings and, for v8, the file's manifest. Four numeric primary counters and the
user-settings booleans remain measured import outcomes. Embedded row totals and
account remapping totals are explicitly unreported, not zero; inert changes may
overlap those primary counts.

Slack connection metadata restores disconnected, without bot or app-level tokens
or app IDs; reconnect manually in Slack settings and add the app-level token
again. The report counts source enabled rows across the entire source section,
imports restored disabled and skips for any existing connection ID or Slack
workspace identity. Existing local connections stay unchanged. GitHub
connections, connection bindings and event configuration are excluded.
Definition bodies and execution preferences still restore disabled; inspect
bodies and author complete event configuration where editing is available.
Archived projects and definitions at their revision limit retain ordinary
editing restrictions.

Blank Slack connection IDs and workspace identifiers reject on import. A stored
blank connection ID or workspace identifier also makes the current export fail
visibly, leaving that row untouched. Meaningful opaque identity text, including
padding, is preserved without trimming. This metadata recovery and manual Slack
settings management do not restore event bindings or bypass separate agent
authoring limits.

Before opening the restore transaction, versions 4–8 validate the complete
source graph after legacy normalization. Duplicate project identities or slugs,
workspace/session/terminal/PR/event IDs, event deduplication keys, contradictory
declared ownership and invalid parent links reject the whole file. A declared
parent must be a different root in the same file and project; children may
appear before their parents. Missing projects remain scoped skips.

Receipt members must belong to one workspace. Contradictory frozen metadata
within that workspace remains quarantined historical evidence: every raw member
survives export, inert import and re-export, with no implied delivery success.
These formats cannot prove membership omitted from the original file.

Imports of backup versions 4–8 restore runtime metadata with processes stopped.
Run-script commands, cleanup commands, terminal labels and provider history
identities remain available, but process IDs, run-script ports and start times
are cleared. Previously completed or failed process statuses remain historical;
running and transitional process statuses become idle.

Workspaces restored from NEW, PROVISIONING or ARCHIVING become FAILED and show
their original status with manual recovery guidance. Import and startup do not
resume initialization or archive cleanup. Review the workspace before retrying.

PR monitoring restores disabled for MAIN and DEDICATED delivery modes.
Unfinished imported receipt groups remain blocked even after monitoring is
enabled again, its recipient changes or the server restarts. Their raw frozen
text, identities, states and timestamps remain historical evidence; unclaimed
pending facts are cancelled without claiming delivery. Settled receipt evidence
is retained. Versions 4–7 flatten receipt members and do not encode their
original frozen ordering; import retains the existing creation-time/ID
membership interpretation and never uses unfinished imported receipts to
authorize another send.

Successful import results stay available in the current app session until you
select **Dismiss**, including after navigation or a data refresh. Each completed
import keeps its own result; dismissing one reveals the next. **Download JSON**
saves the exact returned result without dismissing it. Results are held in
memory and do not survive reloading or closing the app.

The result lists actual imported and skipped counts for projects, workspaces,
agent sessions and terminal sessions, plus runtime changes for newly created
rows. User settings are reported as imported, skipped or none. Already inert
values and skipped existing runtime rows do not count as changes. Runtime
changes may overlap those record counts. Embedded row totals and account
remapping totals are not reported; this does not mean zero.

Destination collisions skip the affected workspace and its child workspaces as a
group, including their sessions, PR configuration, events and metadata. Existing
workspace history and runtime owners stay unchanged. A project already present
admits new workspaces only when its ID, slug, repository/worktree paths and
GitHub owner/repository match exactly. Existing PR IDs, imported or historical
session references, event IDs and receipt identities cannot lend ownership to an
imported group. Even an inert historical session reference skips its group when
that ID exists locally; an absent historical reference remains evidence.
Unrelated eligible groups still restore, and receipts retain all their members.

## CLI notices

Claude and Codex runtimes are bundled with Factory Factory and updated with app
releases. No separate global installation or provider update action is needed.
Use `ff claude auth login` and `ff codex login` to authenticate the same
runtimes used by sessions. The setup terminal also offers **Sign in to Claude**
and **Sign in to Codex** buttons that launch the app's managed runtimes
directly, including in desktop installs without a global `ff` or Node
installation. Missing bundled runtimes require updating or reinstalling Factory
Factory.

Global update, CLI health, and model-catalog notices appear below the app
header, keeping the installed desktop PWA's native window controls clear. The
Claude sign-in notice offers **Sign in to Claude**: it opens the setup terminal
and starts the bundled login command once connected. Closing the terminal
refreshes authentication status.

Missing tools and GitHub sign-in problems appear as amber notices with setup
instructions. **Recheck** refreshes their status. Dismissing the strip keeps it
hidden across reloads until the issue details change; resolved notices
disappear.

## Custom IDE commands

Select **Custom** under **Preferred IDE** to reveal the command field. For a new
custom IDE, the saved preference remains unchanged until a nonempty command is
saved successfully. Enter a command such as `code-insiders {workspace}`, then
choose **Save** or press Enter to save it. The command must include
`{workspace}` and pass the server's command validation. A rejected save leaves
the field available to edit.

**Test** runs the command currently in the field. Choosing Cursor or VS Code
preserves the saved custom command for later use.

## Chat defaults

**Turn limit** sets the maximum duration of each Claude or Codex turn. It starts
at **Unlimited**, including after upgrading from the old fixed Claude four-hour
limit. Choose 30 minutes, 1, 2, 4, 8 or 24 hours to stop long turns. Changes
apply when the next turn starts; event automations retain the limit selected
when their run launches. Historical events without a saved limit are unlimited.
A timeout message names the selected duration. The settings menu offers common
presets; the settings API and backup format also accept custom limits from 1 to
10,080 whole minutes (one week), or `null` for Unlimited. Saved custom limits
remain visible in the menu.

An app-wide warning appears when a saved default Claude or Codex model is
missing from its live catalog. **Review chat defaults** opens Settings so you
can choose a current model. The warning clears after the default changes or the
model returns to the catalog. While a warning is visible, the catalog is checked
once a minute. Returning to the app also refreshes a stale catalog. Discovery
failures and fallback lists do not trigger a warning for that provider;
supported Claude aliases and Codex's native `default` remain valid. The warning
does not change your saved selection.

Model selections save immediately. If a save fails, the affected model selector
returns to the saved value and an error toast appears. A late failure from an
older selection does not replace a newer selection, even when the same model is
selected again. Selectors stay disabled until the save and its settings refresh
finish. Delayed refreshes cannot replace a pending choice; later server changes
synchronize normally after saves settle.

## Worktree cleanup

Archiving or deleting a workspace stops its sessions, run script and terminals,
then removes its worktree. On macOS and Linux it first makes a best-effort
attempt to stop leftover processes running inside the worktree, such as a dev
server an agent started in the background. Processes attached to a terminal are
left alone, and a failed attempt does not block the archive
([details][leftover-process-sweep-record]). Worktrees can still be left behind
by a failed cleanup or an older version. **Worktree Cleanup** in **System**
lists `workspace-*` folders under each project's worktree directory that no
non-archived workspace owns. Cleanup also protects configured project
repositories, including paths reached through symlinks or inside a candidate
folder. Standalone repositories, folders containing nested repositories
(including bare repositories), and linked worktrees whose owning repository
cannot be identified are never listed. An unreadable directory or unverifiable
Git registration is skipped and logged.

**Remove Orphaned Worktrees** asks for confirmation. Folders Git still tracks as
worktrees are removed through their owning repository with
`git worktree remove`; shared worktree directories are deduplicated and Git
locks remain effective. Other listed folders are deleted directly. Uncommitted
files are lost either way. Commits made in a linked worktree live in the project
repository and stay on their branch. The server re-checks which folders are
orphaned before removing anything and reports any folder it could not remove.
Removal is only available from a trusted local client.

## Branch cleanup

Archiving a workspace removes its worktree but keeps its local branch. The
**Branches** list in **Branch and snapshot cleanup** (**System**) shows, per
repository, local branches that are safe to delete, and **Delete N branches**
deletes them after confirmation. Nothing is deleted automatically. A branch is
listed only when all of these hold:

- An archived workspace of a project using that repository created a worktree on
  it, and no workspace that is not archived, in any project using that
  repository, records it. A workspace still setting up or archiving counts as
  not archived. An archived workspace that never got a worktree is ignored,
  since its branch can still be the base branch it started from.
- It is not the default branch of any project using the repository.
- It is not checked out in any worktree Git knows about, including the main
  checkout, worktrees other tools created and worktrees whose folder is gone,
  and no rebase or bisect in any worktree will return to it.
- Its commits are safe elsewhere: its tip is reachable from a remote-tracking
  branch, or the workspace has an attached pull request GitHub reported merged,
  opened from a branch of the same name, whose last reported head commit is the
  tip or contains it (as after a squash merge). A commit added locally after the
  merge keeps the branch.

Repositories used only by archived projects are skipped, as is a repository the
app cannot read; a non-archived workspace in a project whose repository cannot
be read protects its branch name in every repository.

Deletion re-checks these rules on the server and deletes only branches that were
listed at the commit shown. Immediately before each deletion it checks
workspaces (including those of projects added since the list loaded) and
worktrees again. It then pins the tip under
`refs/factory-factory/deleted-branches/<encoded name>/<commit>`, so the commits
are never garbage-collected, and deletes the branch only if it still points at
that commit. A branch that moved, disappeared or is in use again is skipped. If
it comes into use while it is being deleted, or that check fails, it is put back
at the same commit. Remote branches and remote-tracking refs are never changed.
To recreate a branch, run `git branch <name> <pin ref>`. Deletion is only
available from a trusted local client, and one branch or snapshot cleanup runs
at a time.

## Archive snapshot cleanup

Archiving a workspace whose worktree has a commit points
`refs/factory-factory/archive/<workspace id>` at a snapshot of the worktree, and
every branch deleted by branch cleanup leaves a pin under
`refs/factory-factory/deleted-branches/`. Both keep commits from being
garbage-collected, and nothing removes them on its own. The **Archive
snapshots** list in **Branch and snapshot cleanup** (**System**) shows, per
repository, the ones that can be deleted, and **Delete N snapshots** deletes the
selected ones after confirmation. Only these two ref families, with exactly the
names the app writes and pointing at a commit, are considered; every other ref,
including the app's other refs under `refs/factory-factory/`, is left alone.
Repositories are chosen as for branch cleanup.

An archive ref is considered only while its workspace is archived or no longer
exists, and Git has no worktree registered under the workspace's folder name. A
workspace still archiving, or one whose archive stopped part way (FAILED with
`Archive incomplete:`), keeps its ref. A pin belongs to no workspace. The list
has two tiers:

- **Commits on a branch or remote** (selected by default): the ref's commit is
  reachable from a local branch or a remote-tracking ref, so deleting the ref
  loses nothing.
- **Holding work found nowhere else** (selected one by one): no local branch or
  remote-tracking ref reaches the commit, and the ref is at least 30 days old.
  Its age is measured from the latest of the commit's date, the archived
  workspace's last update and the loose ref file's last write, so a recent
  archive or ref write keeps it out of the list (a packed ref has no file date,
  so a deleted workspace's packed ref is dated by its commit). Each entry shows
  how many of its commits no branch or remote reaches. Once deleted, Git can
  garbage-collect that work and it cannot be recovered; the confirmation says
  how many such snapshots are selected. Younger refs holding unique work are
  never listed.

Deletion re-detects the candidates on the server and deletes only refs that were
listed at the commit shown. Just before each batch, it checks again which
commits a branch or remote reaches; a ref listed as redundant that now holds
unique work is skipped, and the registered worktrees are read again. Just before
each archive ref, it checks the workspace again. Each ref is deleted with
`git update-ref -d <ref> <commit>`, so one that moved is skipped. Deletion is
only available from a trusted local client, and runs exclusively with branch
cleanup.

A workspace that no longer exists in this app's database is treated as gone. If
another Factory Factory installation with its own database uses the same
repository, its workspaces' archive refs look the same; the worktree check keeps
the ones whose worktree is still registered.

## Factory configuration

The editor waits for the selected project's `factory-factory.json` query to
succeed. Loading and failed queries do not count as an absent configuration. A
failed query disables editing and offers **Retry**; a successful query that
finds no file allows creating one.

Use **Edit factory configuration** to edit the loaded scripts. If loading fails
while the editor is open, the editor closes to prevent saving stale scripts.
Save failures appear both in the editor and in an error toast; the editor stays
open so you can correct the configuration or retry.

## Server logs

Open **Server logs** at `/admin/logs`; the legacy `/logs` URL still works. The
page shares the settings breadcrumb and section navigation. Use the section
links to switch settings without returning to the general page.

Search messages or components, filter by log level or time range, and expand a
row to inspect its raw JSON. **Download log file** saves up to the most recent
10 MB of the server log. Navigation and filters remain available while entries
load; if loading fails, use **Retry** to request the logs again.

The page and download read only the current `logs/server.log` under `BASE_DIR`
(default `~/factory-factory`). The backend rotates that file when it reaches 10
MB, keeping the three previous files as `server.log.1` (newest) to
`server.log.3`; open those directly for older history. A file already over 10 MB
when the backend starts, such as one written before rotation existed, is moved
to `server.log.1` unchanged before the first write. Backend startup deletes
rotated files last modified more than seven days ago, alongside the session and
ACP trace log cleanup.

Relative log time ranges use minute boundaries and advance automatically while
the page polls every ten seconds. Rendering or expanding a log row does not
trigger another request. Custom date ranges keep their selected day boundaries.

## Voice mode

Voice, speed, sensitivity, and API-key changes save independently. Only the
**Enable voice mode** switch changes whether voice mode is enabled, so another
open tab can tune settings without overwriting that switch.

[leftover-process-sweep-record]:
  decisions/2026-11-13-leftover-process-sweep-matches-location-only.md
