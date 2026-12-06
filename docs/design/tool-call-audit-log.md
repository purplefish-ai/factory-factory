# Design Note: Tool-Call Audit Log Streamed to S3

> **Status:** Implemented through step 3 of the [rollout](#rollout) (capture,
> the `tool-audit` capsule and the admin panel); step 4 (hardening) is open.
> Written 2026-12-04 as the starting point for the implementation, and since
> updated where the implementation differs (see decisions 22 and 28). It lays
> out the problem, what the code does today, a recommended design and the open
> questions; it does not schedule work. The owner has decided that tool output
> is never stored, delivery is fail-open with a visible warning, AWS access uses
> the default credential chain with a stale-login warning, and user-driven
> terminal activity is out of scope (see [Decisions](#decisions)); failed and
> denied attempts are recorded with the reason; file edits record path and hash
> only; identity comes from the AWS credentials; the local spool is encrypted;
> macOS is the supported platform. A further requirement is that the feature
> costs nothing when it is off (see [Zero cost when off](#zero-cost-when-off)).

## Summary

A compliance programme needs a record of every tool call every agent makes, in
every chat, for both Claude and Codex, delivered to an S3 bucket the
organization already operates. A separate system reads the bucket and flags
unsafe behaviour, for example an agent running `aws s3 rm` against a production
account.

Factory Factory (FF) already sees every tool call: the ACP event processor
forwards them to `interceptorRegistry`. The recommendation is to hook that same
point, but through a separate list of audit observers rather than the
interceptors themselves. Three gaps in the existing path would make the log
incomplete (see [Gaps in today's path](#gaps-in-todays-path)).

The design:

1. A new **`tool-audit` service capsule** owns configuration, a bounded
   in-memory queue, a local on-disk spool and an S3 uploader.
2. A **`tool-audit` observer** turns tool events into records and enqueues them
   with one synchronous, allocation-light call. Nothing on the agent's path
   awaits disk or network.
3. A background drain serialises, redacts and truncates records in small slices
   and appends them, encrypted, to spool segments. An **upload job**, registered
   only while the feature is on, sends sealed segments to S3 as gzip objects
   with unique keys through the person's own AWS CLI login. The spool survives
   restarts and S3 outages, and no AWS package is added to the app.
4. An **Audit log** section in Settings holds the on/off switch, bucket
   configuration, a connection test and live status. While the feature is on, an
   app-wide banner appears whenever delivery is failing or the AWS login is
   stale.

Delivery is micro-batched (default every 30 seconds), not per-record: S3 cannot
append to an object. The log is **fail-open and at-least-once**. Losses are
bounded, counted and made visible in the stream as gap records.

## Problem statement

FF launches Claude Code and Codex sessions that run shell commands, edit files,
fetch URLs and call MCP tools on the user's machine, under the user's cloud
credentials. A security team cannot tell afterwards whether a session ran
something unsafe, because the only copies of a session's tool calls are:

- the in-memory transcript, which is lost on restart and is never exported;
- each provider's own local history files, which are provider-specific, on the
  one machine, and editable by the same OS user the agent runs as.

**Goals**

- Record every tool call in every session kind (interactive, child, periodic,
  event, adversarial review), for both providers, including native sub-agents.
  This is a requirement, pinned by a test per session kind.
- Record what the agent **tried** to run, including calls that were denied or
  failed, with the outcome and a structured reason.
- Attribute records to a person without FF-managed accounts, using the AWS
  identity behind the credentials.
- Record enough to judge safety: the command or arguments, working directory,
  provider, model, permission preset, session and workspace identity, and the
  outcome.
- Deliver to a pre-configured S3 bucket in a stable, versioned, self-describing
  format that analysis systems can query without FF-specific code.
- Switch on and off from Settings, with the configuration also set there.
- No perceptible effect on agent turns, UI responsiveness or startup when on.
- **No effect at all when off.** Most users will not enable it, and they must
  not pay for it: no extra work, memory, timers, files, processes or module
  loading.

**Non-goals**

- Blocking or approving tool calls. This is detective, not preventive. Gating
  belongs to the permission presets.
- Recording assistant text, thinking, prompts or user messages. The request is
  for tool calls. Adding them later is a new record type.
- Analysing the logs or deciding what is "prod". The analyzer does that. FF
  supplies the facts.
- Capturing what a command does internally. See
  [Limits](#limits-what-this-log-cannot-prove).
- Capturing commands a person types into FF's own terminal panel, or any other
  user-driven activity. The goal is AI-driven activity only.
- Storing tool output or file contents. Records carry the command, file paths
  and content hashes, and the outcome, never output text or file bodies. The one
  narrow exception is a short failure reason (see
  [Failures and denials](#failures-and-denials)).
- Platforms other than macOS in the first release. Nothing in the design is
  macOS-specific except the sign-in hint, but only macOS is tested and
  supported.

## What the code does today

### The single choke point

All ACP runtime events for every session pass through `AcpEventProcessor`
(`src/backend/services/session/service/events/acp-event-processor.ts`). It
tracks tool calls in `pendingAcpToolCalls` and notifies `interceptorRegistry`
(`src/backend/interceptors/registry.ts`):

- `trackPendingFromToolUseStreamEvent` and `trackPendingFromToolProgress` call
  `notifyInterceptorToolStart` the first time a tool call ID is seen.
- `clearPendingFromToolResultMessage` calls `notifyInterceptorToolComplete` with
  the name, the latest known input and the output text.
- `handleSubagentToolUpdate` forwards a native sub-agent's finished tool calls
  through `SubagentToolEventCollector`, tagged with `subagentId`.

The registry is explicitly fire-and-forget: handlers are not awaited and errors
are only logged. That is the contract the audit needs. Two existing interceptors
(`branch-naming`, `pr-detection`) already register with `tools: '*'`. Replayed
provider history never reaches interceptors, so resuming a session does not
re-emit old tool calls.

### Both providers arrive in one shape

Both providers speak ACP, and the translator
(`src/shared/acp-protocol/session-update-translator.ts`) normalises them. The
recorded fixtures under `src/backend/testing/fixtures/upstream/` show what
differs:

| Field       | Claude (`0.3.321`)                                                          | Codex (`0.172.0`)                                              |
| ----------- | --------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Tool name   | `_meta.claudeCode.toolName`, for example `Bash`                             | none on `tool_call`; `title` is the command label              |
| Command     | **absent** on the first `tool_call`; arrives in a later update's `rawInput` | `rawInput.command` and `rawInput.cwd` on the first `tool_call` |
| `kind`      | `execute`                                                                   | `execute`                                                      |
| Exit status | tool result `is_error`                                                      | `_meta.terminal_exit.exit_code`                                |
| MCP tools   | `mcp__<server>__<tool>`                                                     | `server` and `tool` keys in the input                          |

ACP `kind` (`execute`, `edit`, `read`, `fetch`, `search`, `delete`, `move`,
`think`, `other`) is the provider-neutral category. An analyzer can key on
`kind = execute` and read `input.command` for both providers. The record keeps
the raw tool name, title and input alongside it.

### Settings, admin and secrets

- Settings sections are tabs under `/admin/:section`, routed by
  `src/client/routes/admin-page.tsx` to the section switch in
  `src/client/features/settings/settings-page.tsx`. Toggles save immediately;
  text and secrets use explicit Save (`docs/admin-settings.md`).
- Voice mode is the closest precedent: a router with `trustedLocalProcedure`, an
  enabled toggle and an encrypted secret (`src/backend/trpc/voice.trpc.ts`,
  `src/client/features/settings/voice-mode-section.tsx`).
- `CryptoService` encrypts secrets at rest with a key under the base directory.
- Background work uses `jobRunner`, and each job needs a shutdown plan entry
  (`src/backend/AGENTS.md`).
- Each Prisma model has one writing capsule, declared in
  `src/backend/services/registry.ts`.
- `@aws-sdk/*` is not a dependency today.

### Gaps in today's path

These are why "just add an interceptor" is not enough.

1. **Empty input at start.** For Claude the first tool call carries no command
   (see table). The registry notifies start once, with `input: {}`. The real
   command is merged into `pendingAcpToolCalls` later and surfaces only in the
   completion event. A command that runs for ten minutes, or one that is running
   when FF crashes, is therefore never recorded with its command. For an audit
   that is the worst case: the audit must record **intent**, at the moment the
   command is first known, not only the outcome.
2. **Dropped without context.** `getInterceptorContext` returns `null` when the
   session has no workspace ID or working directory registered, and the
   notification is silently skipped. An audit must never skip silently.
3. **Missing facts.** `ToolEvent` and `InterceptorContext` do not carry the ACP
   `kind`, `title`, provider, model, permission preset, session origin
   (interactive, periodic, event, child, review) or project. Without them the
   record cannot say who or what acted, or how much freedom it had.

Sub-agent tool calls are reported only at completion, so a sub-agent's record
has one phase. That is acceptable. Its limit is noted under
[Limits](#limits-what-this-log-cannot-prove).

## Design

### Where it lives

A new capsule `src/backend/services/tool-audit/`, following
[add-service-capsule](../recipes/add-service-capsule.md):

| Part                               | Owns                                                                                 |
| ---------------------------------- | ------------------------------------------------------------------------------------ |
| `resources/`                       | The `ToolAuditConfig` singleton table (one writer)                                   |
| `service/tool-audit`               | Enable, disable, change, status, shutdown; registers the observer and the upload job |
| `service/recorder`                 | `observe()`: the only function the hot path calls; the bounded queue and its drain   |
| `service/record-builder`, `redact` | Record schema (Zod, in `src/shared/tool-audit.ts`), redaction, truncation            |
| `service/spool`                    | Encrypted segment files under `{baseDir}/tool-audit/spool/`, rotation, recovery      |
| `service/uploader`                 | The upload job: identity check, heartbeat, upload, retry, backoff, status            |
| `service/aws-cli`                  | `aws sts get-caller-identity` and `aws s3api put-object` through `execFile`          |

Orchestration is not needed for the capsule itself. The capsule registers its
observer with `toolAuditObservers`
(`src/backend/interceptors/tool-audit-observers.ts`) when the feature is enabled
and removes it when disabled, as the session capsule already imports from
`src/backend/interceptors/`. The settings router
(`src/backend/trpc/tool-audit.trpc.ts`) wires the capsule to the UI. The
capsule's own configuration table is preferred over new `UserSettings` columns:
it keeps the one-writer rule clean, avoids widening a table with hot-read `omit`
conventions, and keeps bucket configuration out of the settings backup unless
chosen (see [open questions](#open-questions)).

### Capture

The audit does not extend `ToolInterceptor`. Interceptors trigger workspace side
effects, skip sessions with no workspace context, and are notified once, when a
call is first seen, which for Claude is before its command is known. The audit
needs the opposite on all three, and widening the interceptor types would also
touch `branch-naming` and `pr-detection`. Instead,
`src/backend/interceptors/tool-audit-observers.ts` holds a **separate list of
audit observers**, fed by the ACP event processor through `acp-tool-audit.ts`:

- An observer receives a `ToolAuditEvent`: `phase`, `toolUseId`, `toolName`, ACP
  `kind`, `input`, an optional `result` and a context of `sessionId`, timestamp
  and, when known, `workspaceId`, `workingDir`, `provider` and `subagentId`.
  Model, permission preset, session origin and project are not on the event; the
  audit capsule looks them up by `sessionId` in its drain, off the hot path.
- The context exists for every session. A session with no registered workspace
  still produces records.
- `intent` is reported once per call, the first time its input is known: when it
  is non-empty, or when the provider reports an input at all (a `rawInput`, even
  `{}`). The second case is how a call with no arguments, such as an MCP tool
  named `deploy`, is recorded before it runs or is denied. A call whose provider
  never reports an input has no `intent`; its `permission` and `completed`
  records still carry it.
- A result carries `isError`, the last ACP status, and `exitCode` and `signal`
  when the provider reported them. The shared translator drops the exit status,
  so the processor reads `_meta.terminal_exit` from the raw update, and only
  while an observer is registered. `errorText` is set only when the call failed
  and is bounded to 1,000 characters here (the capsule keeps at most 256 as
  `failure.reason`); the output of a successful call never leaves the processor.
- Replayed history is not reported.
- Observers run synchronously and must only enqueue. An error in one is logged
  and does not reach the others or the processor.
- `has()` is false until something registers, and every audit path in the
  processor returns on it, so the off state does no audit work. Removing the
  last observer returns the processor to that state.

This is step 1a of the [rollout](#rollout), implemented. Permission decisions
have their own capture point (see
[Failures and denials](#failures-and-denials)).

The audit capsule registers one observer, and records up to four phases per tool
call:

| Phase        | Emitted when                                | Why                                                          |
| ------------ | ------------------------------------------- | ------------------------------------------------------------ |
| `intent`     | input is first known                        | The command is on record even if the tool never finishes     |
| `completed`  | the result arrives                          | Outcome, exit code, duration                                 |
| `orphaned`   | `finalizeOrphanedToolCalls` ends it locally | A tool that never reported a terminal status                 |
| `permission` | a permission request is resolved            | Whether a call was allowed, denied or cancelled, and by whom |

Sub-agent calls produce one `completed` record with `subagentId` set.

### Record format

One JSON object per line, validated by a Zod schema in `src/shared/` so the same
definition serves the writer, tests and a published schema document for
analysts. Versioned with `schemaVersion`.

```jsonc
{
  "schemaVersion": 1,
  "eventId": "<sha256 of installationId|bootId|seq, hex>",
  "phase": "intent",                 // intent | completed | orphaned | permission | config | heartbeat | gap
  "occurredAt": "2026-12-04T17:03:21.412Z",
  "installationId": "…",             // random UUID persisted once per install
  "bootId": "…", "seq": 1842,        // per-process counter, for gap detection
  "host": { "hostname": "…", "osUser": "…", "ffVersion": "0.5.16" },
  "awsIdentity": {                   // from sts:GetCallerIdentity; null until known
    "account": "123456789012",
    "arn": "arn:aws:sts::123456789012:assumed-role/AWSReservedSSO_…/jane@example.com",
    "userId": "AROA…:jane@example.com"
  },
  "actor": {
    "provider": "CLAUDE",            // CLAUDE | CODEX
    "model": "sonnet",
    "permissionPreset": "RELAXED",   // STRICT | RELAXED | YOLO
    "sessionId": "…", "sessionOrigin": "interactive",
    "subagentId": null
  },
  "scope": {
    "projectId": "…", "workspaceId": "…", "branch": "…", "cwd": "/…/worktree",
    "env": { "AWS_PROFILE": "prod-admin", "AWS_REGION": "us-east-1" }  // allow-listed names only
  },
  "tool": {
    "toolUseId": "…",
    "name": "Bash",                  // raw provider name or title
    "kind": "execute",               // ACP kind: provider-neutral category
    "title": "aws s3 rm s3://…",
    "input": { "command": "aws s3 rm s3://prod-bucket/key" },
    "files": [],                     // edit/delete/move: [{ "path", "op", "sha256", "bytes" }]
    "inputTruncated": false
  },
  "permission": {                    // permission phase, mirrored on completed
    "decision": "allowed",           // allowed | denied | cancelled | none
    "decidedBy": "user"              // user | automatic
  },
  "result": {                        // completed and orphaned only
    "status": "succeeded",           // succeeded | failed | denied | cancelled | orphaned
    "exitCode": 0, "signal": null, "durationMs": 912,
    "failure": null                  // see "Failures and denials"
  },                                 // no output text, size or hash is kept
  "redactions": 0
}
```

Every record gets a `bootId` and `seq` when it is captured, including `config`,
`heartbeat` and `gap` records that belong to no session or tool call, so each
`eventId` is unique to one record. A record keeps its `eventId` when its segment
is uploaded again, so a retried upload is removable downstream with a
`DISTINCT eventId` without collapsing different records. `bootId` plus `seq`
also let an analyzer notice missing records. A drop is never silent: the drain
writes a `gap` record
(`{ "phase": "gap", "dropped": 37, "reason": "queue_full" }`) at the position
where records were lost.

`installationId` and `host` identify the machine. The `osUser` and the FF
`userId` identify the person. The session and its origin identify "my agents" as
opposed to an interactive turn; periodic and event automations are separate
origins.

**Input handling and redaction**

- Command and argument inputs are recorded in full up to 32 KB per record, with
  a `…truncated` flag.
- **File changes record path and hash only.** For edit, delete and move calls
  (ACP `kind` `edit`, `delete`, `move`, and the matching Claude and Codex tools)
  the record keeps each path, the operation, the SHA-256 of the content written
  and its byte count. Content fields (`content`, `new_string`, `old_string`,
  `diff`, patches) are dropped by an allow-list: unknown fields of these tools
  are dropped, not kept. The hash lets a reviewer match a file against a known
  script without the bucket holding source code. An `execute` command is
  different: it is the command, so a `cat > deploy.sh <<EOF …` heredoc stays in
  the command text (subject to the 32 KB cap and redaction).
- **Outputs are never stored**, and there is no setting for them. The processor
  hands the recorder only the success flag and exit code, so output text never
  enters the queue, the spool or the bucket. Outputs are the likeliest place for
  secrets and customer data to reach a bucket, and the command is what a
  reviewer needs.
- Best-effort redaction runs on the input before write: AWS access key IDs and
  secret keys, `Authorization` and bearer tokens, GitHub and Slack tokens, PEM
  private key blocks, and values after `--password`, `--token` and `--secret`
  style flags. Redaction replaces the value with `[REDACTED:kind]` and counts in
  `redactions`. It is a safety net, not a guarantee, and it must never remove
  the command verb or target: `aws s3 rm s3://prod-bucket` has to survive
  intact. Patterns are tested against fixtures of both outcomes.

### Failures and denials

The log must show what the agent **tried**, whether or not it worked. The
`intent` record is written when the command is first known, before approval or
execution, so an attempt is on record even if it is denied, fails to start or
never finishes. The `completed`, `orphaned` and `permission` records then say
what happened, with a structured reason an analyzer can group on:

| `result.status` | `failure.category`   | Source                                                        |
| --------------- | -------------------- | ------------------------------------------------------------- |
| `denied`        | `denied_by_user`     | The person chose a reject option in the permission request    |
| `denied`        | `denied_by_policy`   | An automatic decision rejected it (permission preset)         |
| `cancelled`     | `cancelled`          | The request or turn was cancelled or the session stopped      |
| `failed`        | `nonzero_exit`       | `exitCode` is non-zero (Codex `terminal_exit`, Claude result) |
| `failed`        | `tool_error`         | The tool reported an error (`is_error`, ACP status `failed`)  |
| `failed`        | `timeout`            | FF's tool-call timeout (`onToolCallTimeout`) fired            |
| `orphaned`      | `no_terminal_status` | `finalizeOrphanedToolCalls` ended it                          |
| `failed`        | `provider_error`     | The provider turn failed while the call was in flight         |

`failure.reason` is a short free-text explanation, at most 256 characters,
**only on failure**, redacted like inputs. It is derived from the tool's error
message or the permission outcome, never from successful output. It is the
single deliberate exception to "no output", and it exists because "why did it
fail" is the requirement. Examples: `exit code 255`,
`permission rejected by user`, `AccessDenied` as reported by the tool.

Permission outcomes are captured at one point, the `AcpPermissionBridge`, which
takes an observing callback that `SessionPermissionService` wires to
`auditPermissionDecision`
(`src/backend/services/session/service/events/permission-audit.ts`). The `acp/`
directory stays isolated from app code, so the bridge only reports to a callback
it is given. Every outcome of a tool-call request that reaches the bridge is
reported (questions and elicitations are not, below): a person's choice
(`decidedBy: user`), an automatic decision such as the adversarial-review reject
rule (`automatic`), and a cancellation, whether the session stopped, the request
was aborted or a newer request replaced it (`cancelled`, reported as `automatic`
because nobody chose it). The record is keyed by the tool call ID, and the
`completed` record mirrors the decision once the recorder (step 2) pairs them by
tool call. Recording automatic decisions shows whether a risky command ran
because a person approved it or because the preset allowed it.

Limits: a provider that never asks (a YOLO preset, or a tool its own settings
pre-approve) produces no `permission` record, so the absence of one means "not
asked", not "denied". A request refused because the session has no bridge, or
aborted before it reached one, has no `permission` record; the call's `intent`
and `completed` records still show the attempt and the failure. Questions are
conversation, not tool calls, and are not reported; an `ExitPlanMode` request is
reported with an empty input, because the plan is prose for the person.

### Not slowing the app

The hot path is `recorder.record(event)`:

- Disabled: nothing. The interceptor is not registered, so there is not even a
  flag check ([Zero cost when off](#zero-cost-when-off)). The config is read
  once at boot and refreshed when the settings router writes it, so there is no
  database read per tool call in either state.
- Enabled: push a small plain object onto a bounded array and return. No
  serialisation, redaction, hashing, file or network work happens in the call.

A drain, scheduled with `setImmediate` or a short timer when the queue is
non-empty, does the expensive work in slices of at most a few hundred records so
the event loop is never held for long: serialise, redact, truncate, then append
a batch to the current spool segment with one asynchronous write. Gzip uses the
async `zlib` API, which runs on the thread pool.

Bounds, all configurable constants, with counters surfaced in status:

| Resource        | Default              | On overflow                                        |
| --------------- | -------------------- | -------------------------------------------------- |
| In-memory queue | 5,000 records / 8 MB | Drop oldest, count, emit a `gap` record            |
| Spool on disk   | 256 MB               | Drop newest segments, count, emit a `gap` record   |
| Segment size    | 5 MB or 30 s         | Seal and hand to the uploader                      |
| Upload request  | 10 s timeout         | Retry with exponential backoff and jitter          |
| S3 unreachable  | circuit opens        | Probe at most every 5 minutes; spool keeps growing |

The system is **fail-open**: a stalled bucket, a full disk or a bad credential
never delays a tool call, and agents are never paused. The failure is shown to
the person instead (see [Warnings](#warnings-when-delivery-fails)).

Startup and dependencies: the repository bans `await import()`, so a static
import of the AWS SDK in the backend would load it for every user, enabled or
not, and bundling it would add roughly a hundred packages to every install. The
design avoids both by **delivering through the AWS CLI**. The person already
signs in with the AWS CLI (decision 3), so the uploader runs
`aws sts get-caller-identity` and `aws s3api put-object` with `execFile`. No AWS
package is added, nothing is loaded for a user who never enables the log, and
SSO, profiles and role chains work because the CLI resolves them. Each call is
asynchronous: gzip runs on the thread pool through Node's `zlib`, and the TLS
and credential work happen in the AWS CLI's child process, so none of it blocks
the backend's event loop. The cost is that the AWS CLI v2 must be installed (a
missing CLI is its own status, `cli_missing`, with a setting for its path). The
upload job is a `jobRunner` job registered only when the log is enabled, so
there is no separate worker process and no status file.

### Delivery to S3

- **Micro-batches.** S3 has no append, so "streaming" is sealed segments
  uploaded every 30 seconds, or at 5 MB, whichever is first. The interval is an
  admin setting (10 to 300 s). True record-at-a-time delivery would mean Kinesis
  Data Firehose or similar and is out of scope; Firehose can read the same
  record format later.
- **Object key**, partitioned so Athena, Glue or any analyzer can prune by time
  without FF-specific code:
  `{prefix}/v1/account={accountId}/dt=YYYY-MM-DD/hr=HH/installation={installationId}/{firstSeq}-{bootId}-{segmentId}.ndjson.gz`.
  A segment never spans an hour or an account: the drain seals it when the next
  record's UTC hour, or its `awsIdentity.account`, differs, and the key's `dt`,
  `hr` and `account` come from the records in it, so every row in an object
  matches its partition. A record with no identity yet goes under
  `account=unknown`. A segment's key is derived from its name, which never
  changes, so a retry that was accepted server-side but cancelled or timed out
  client-side writes the same key again, not a second object. There is no
  read-modify-write.
- **Spool first, upload second.** The drain only ever writes the spool; the
  uploader only ever reads sealed segments and deletes a segment after a
  successful `PutObject`. On startup the spool is scanned and leftover segments
  are uploaded, so an S3 outage or a restart loses nothing already spooled.
- **Hard-crash window.** Records still in memory (at most one drain interval,
  under a second) are lost if the process is killed. A normal shutdown flushes
  the queue to the spool. The doc accepts the window; per-batch `fsync` or a
  synchronous journal would close it at the price of hot-path I/O.
- **Encrypted spool.** Spool segments are encrypted at rest. The drain encrypts
  each batch as one AES-256-GCM frame (random 96-bit IV, length-prefixed, so
  appends stay cheap and a torn final frame is detected and skipped). The key is
  a dedicated 32-byte file, `{baseDir}/tool-audit/spool.key`, mode 0600, created
  the first time the feature is enabled, never at boot, so the off state creates
  nothing. It is separate from `encryption.key` so it can be rotated or deleted
  on its own, and a leftover segment is unreadable without it. The uploader
  decrypts frames only while preparing an upload, then gzips to a 0600 temporary
  file, hands that file to the AWS CLI (TLS for the default and any `https://`
  endpoint; an `http://` override for a local S3-compatible store is plaintext)
  with S3 server-side encryption, and deletes it. If the key is lost, the
  spooled records cannot be recovered; the status shows the loss and the
  uploader discards the unreadable segments. This protects against a copied
  disk, backups and other local users. It does not protect against the same OS
  user (see [Limits](#limits-what-this-log-cannot-prove)).
- **Authentication.** The AWS default credential chain: environment variables,
  shared config, SSO and instance or task roles. A person signs in with the AWS
  CLI (`aws sso login`, or `aws configure`) and FF uses that login, with an
  optional named profile in the settings. FF stores no AWS keys. The CLI
  resolves credentials on each call, so a refreshed login is picked up without a
  restart.
- **Identity from the credentials.** The uploader runs
  `aws sts get-caller-identity` (no IAM permission needed) with the same chain
  and keeps the account, ARN and user ID in memory. The backend stamps it on
  every record as `awsIdentity` when the record is **captured**, not when it is
  uploaded, so a record keeps the identity that was signed in when the agent
  acted. With AWS IAM Identity Center the ARN ends in the user's session name,
  usually their email, which attributes the stream to a person with no FF
  accounts. The uploader refreshes the identity at each credential check and
  after a login change, so attribution can lag a re-login by up to one check
  interval; until the first check succeeds the field is null. The object key
  also gets an `account={accountId}` partition, and the Audit log section shows
  the identity ("Signed in as …") so a person can confirm it is the intended
  account. The identity is the _uploader's_: it equals the account an agent's
  `aws` commands hit only if both use the same login, which is common but not
  guaranteed.
- **Options.** Bucket, region, key prefix, optional profile, optional endpoint
  override (for S3-compatible stores and local testing), optional SSE-KMS key
  ID. Server-side encryption is requested on every upload.

### Warnings when delivery fails

Fail-open only works if a person can see the failure. The uploader classifies
each failure into a status code that the UI maps to a message with the fix:

| Status                | Detected from                                                                                     | Message tells the person to                        |
| --------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| `credentials_stale`   | `ExpiredToken`, `ExpiredTokenException`, SSO token expired or missing, `CredentialsProviderError` | Run `aws sso login` (naming the profile) and retry |
| `credentials_missing` | no credentials found by the chain                                                                 | Sign in with the AWS CLI                           |
| `access_denied`       | `AccessDenied` on `PutObject`                                                                     | Check the bucket policy for FF's identity          |
| `bucket_invalid`      | `NoSuchBucket`, region redirect                                                                   | Check the bucket name and region                   |
| `unreachable`         | timeouts, DNS or connection errors                                                                | Check the network; records are being kept          |
| `spool_full`          | spool cap reached, records being dropped                                                          | Restore delivery now; records are being lost       |

A stale login is expected, not exceptional: SSO sessions last hours. So the
uploader does not wait for a failed upload to notice. While the feature is on, a
light credential check (resolving the chain, with no S3 call) runs every few
minutes and again on a failed upload, so the warning appears before records
start to pile up, and clears within one check after the person signs in. The
check runs in the upload job, so it exists only while the feature is on.

The warning is shown in two places:

- A persistent **app-wide banner**, since an audit that silently stops is the
  failure compliance cares about, and a person is unlikely to be looking at
  Settings. It names the problem, the fix (for example the exact
  `aws sso login --profile …` command, with a copy button) and how many records
  are waiting. It appears only while the feature is on and delivery is
  unhealthy, and is not dismissible while records are being dropped.
- The status block of the **Audit log** section, with the last error and last
  successful upload time.

Status reaches the client through one tRPC query, `toolAudit.getStatus`. The
banner reads it once at load and polls it (every five seconds) only while the
response says the log is on; the server answers it from memory, touching
nothing, when the log is off. That one read per page load is the whole client
cost to a user who never enables the log.

- **Bucket policy (recommended in the admin copy).** Grant FF's identity
  `s3:PutObject` on the prefix only: no list, read or delete. Enable versioning
  and Object Lock on the bucket so the writer cannot remove what it wrote.

### Admin panel

A new **Audit log** tab (`/admin/audit`, section id `audit`) in the section
switch in `settings-page.tsx`, built from the existing `SettingsSection`,
`SettingRow` and `SettingField` primitives in
`src/client/components/settings-section.tsx`. It contains:

- **Enable** switch. Saves immediately, like other toggles. Turning it on is
  refused until a bucket and region are saved. Turning it off asks through
  `ConfirmDialog` (no native `confirm`) because it affects compliance.
- **Destination**: bucket, region, prefix, profile, endpoint, KMS key and upload
  interval. Text fields use explicit Save and keep their text on failure.
- **Test connection**: runs the uploader once in test mode, which reads the
  identity and uploads a tiny `_connection-test` object with the saved settings,
  and reports the failure using the status table above, including the
  stale-login message.
- **Status** (polled while the section is open): the signed-in AWS identity, the
  status code and message, queued records, spooled bytes, last successful upload
  time, last error, dropped total and oldest unsent record's age.
- Copy that says what is recorded, that commands and file contents may be
  sensitive, and what the bucket policy should be.

Turning the log on, off or changing the destination is itself written as a
`config` record to the old destination (and to the new one, when it changes) so
the stream shows when logging was paused.

#### Who can change it

The setting must not be changeable by an agent. Two things follow:

- **No agent-facing surface.** The feature adds no MCP tool, no slash command
  and no workspace-MCP capability. Nothing in an agent's tool list reads or
  writes it.
- **The HTTP API is not a boundary on its own.** `trustedLocalProcedure` admits
  any loopback request that sends no `Origin` header, and its comment names
  "agent MCP servers" and CLI tools as unaffected callers. An agent with a shell
  can therefore `curl` the local API. Rather than rely on that check, the design
  adds three layers, none of which a same-user agent can fully defeat but which
  make tampering deliberate and visible:
  1. **Managed lock.** If the server starts with `TOOL_AUDIT_LOCKED=1` or `true`
     (read through `configService`, which treats any other value as unlocked),
     every mutation of the configuration is refused with an explanatory error,
     and the UI shows the settings read-only. A running agent cannot change the
     server's launch environment. Combine this with `TOOL_AUDIT_*` startup
     values to pre-fill the bucket for a managed install.
  2. **Browser-only mutations.** Audit mutations require a present, allowed
     `Origin`, so the plain `curl` that omits it is rejected. A header is
     forgeable, so this only raises the bar.
  3. **Tamper is visible, not impossible.** Every change writes a `config`
     record and attempts to upload it before the change takes effect (see
     [Lifecycle](#lifecycle-and-shutdown)). The attempt is bounded: when it
     fails, for example offline or with a stale AWS login, the change still
     proceeds, so the `config` record is not guaranteed to arrive. The backstop
     is the `heartbeat` record the upload job queues every few minutes while the
     feature is on. An analyzer treats a missing heartbeat, or a
     `config: disabled` record the person did not expect, as a finding. Killing
     FF, deleting its files or disabling it while offline stops the heartbeat,
     which is what the analyzer should notice.

tRPC router `toolAudit` using `trustedLocalProcedure`, as `voice` does:
`getConfig`, `updateConfig`, `testConnection`, `getStatus` (also used by the
banner). Inputs are Zod schemas: bucket names follow S3's naming rules, the
prefix is restricted to safe key characters, and the interval and size values
are bounded.

### Lifecycle and shutdown

The upload loop and the credential check are one `jobRunner` job,
`tool-audit-upload`, registered when the feature is enabled (at boot if it was
already on, or when the admin turns it on) and stopped when it is disabled. It
is not registered for a user who never enables the log.
`application-shutdown.ts` lists the job so its in-flight upload drains with the
others, and gets a `tool-audit` step after the sessions stop that closes the
recorder, flushes the queue to the spool, and makes one bounded final upload
attempt (about 5 seconds). Anything left stays in the spool for the next start.
The step does nothing when the feature is off and runs before the database step.

## Zero cost when off

Disabled must mean the app behaves as if the feature did not exist. The design
enforces that by keeping every part of the feature out of the process until it
is enabled, not by checking a flag inside it.

| Part                         | When the feature is off                                                                                                                                                   |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Observer                     | Not registered. Enabling registers it and disabling removes it, and `toolAuditObservers.has()` is false in between, so the processor's audit paths return at once         |
| Processor changes            | Every audit path in `AcpToolAudit` starts with `has()`; the exit-status read, intent and result events are built only when an observer exists                             |
| Existing interceptors        | Untouched. They keep their own registry, types and context rules; `branch-naming` and `pr-detection` still skip events with no workspace context                          |
| Permission capture points    | Call an observer that is absent while off, so a permission request does the same work as today                                                                            |
| Recorder, queue, drain       | Not constructed. No timers, no allocations                                                                                                                                |
| AWS CLI and uploader         | No dependency is added. The upload job is not registered and the `aws` binary is never run                                                                                |
| Disk                         | The spool, status directory and spool key are created on first enable, never at boot                                                                                      |
| Database                     | One small table from a migration, with its row created lazily. Boot reads the config once; there is no per-event read                                                     |
| Background jobs and shutdown | None registered while the log has never been enabled. The shutdown step returns immediately. After a disable the job is stopped, not removed from the runner              |
| Client                       | The banner reads the status once per page load (answered from memory, touching nothing) and never polls while the log is off. The Audit log section loads only while open |
| Network                      | No calls to AWS                                                                                                                                                           |

The costs that remain for everyone are a few kilobytes of added code in the
bundle, one extra table in the database and one read of its config row at boot.
No package is added to the install.

Switching is live in both directions. Enabling needs no restart: it validates
the configuration, registers the observer and starts the upload job. Disabling
**purges immediately**: it removes the interceptor, writes a single
`config: disabled` record and makes one bounded attempt (about 5 seconds) to
upload only that record, then stops the job and deletes the spool segments and
the spool key. Records still unsent are discarded, not uploaded later, so
nothing sensitive lingers on disk once the feature is off. The process returns
to the off state above. Only the install ID, kept in the configuration row,
survives, so a later enable continues the same installation.

### Limits: what this log cannot prove

State these in the admin copy and in the capsule guide, so nobody treats the log
as stronger than it is.

- **It records calls, not effects or output.** Output is deliberately not kept,
  so the log cannot show what a command returned.
- **A stale login stops delivery, not capture.** Records keep spooling locally
  while the AWS login is stale, up to the spool cap, and upload once the person
  signs in again. A long gap is visible in the banner and in `seq` and gap
  records.
- **It records calls, not effects.** FF sees `aws s3 rm s3://prod-bucket/key`.
  It does not see which account that CLI resolved to. Ambient credentials,
  `AWS_PROFILE` and SSO sessions decide that, and the command text may name none
  of them. The analyzer must reason from the command, the working directory and,
  optionally, the account-selecting environment variable names recorded in
  `scope` (see [open questions](#open-questions)).
- **Indirection hides content.** `bash deploy.sh` is recorded; the AWS calls
  inside `deploy.sh` are not. File changes record path and hash only, so a
  reviewer can see that the agent wrote `deploy.sh` and then ran it, and can
  match the hash against a known-good script, but cannot read what the script
  did from the log alone. A script written inside a command (a heredoc) is
  visible in the command text.
- **A call can outlive the prompt turn that was running it.** The processor
  stops tracking a call that was already running when a turn began once that
  turn ends. The audit retains its name, kind and input, so a result that
  arrives later is still reported as `completed` with them. If no result ever
  arrives, the call has only its `intent`. Analyzers join `intent`, `permission`
  and `completed` records on `toolUseId` and treat an `intent` with no outcome
  as unfinished, not as succeeded.
- **A failed call's error text can hold the command's output.** For a terminal
  command the tool's error message is its captured output. The processor hands
  observers at most 1,000 characters of it; the audit capsule redacts it and
  keeps at most 256 as `failure.reason`, the limit in the decisions. It is never
  present on a successful call.
- **Sub-agent calls carry no exit code**, because exit status is read from the
  parent session's updates.
- **Sub-agents are recorded at completion only**, so a long-running sub-agent
  command is invisible until it finishes. Accepted by the owner. One that is
  still running when its session is cleared (a stop, a runtime exit, a provider
  rollover) or when the bounded tracking memory evicts it is recorded as
  `orphaned`, with its input and no outcome. A sub-agent call that ends after
  that is not recorded again.
- **Questions and plans are conversation, not tool calls.** A question
  (`AskUserQuestion`, an elicitation) is not recorded. A plan (`ExitPlanMode`)
  is recorded with an empty input and no error text, so neither the plan nor the
  feedback on it leaves the computer.
- **Same-user tamper risk.** The agent runs as the same OS user as FF. Spool
  encryption does not change this: the key sits in the same user's home. A
  deliberately hostile agent could delete the spool, kill FF, call the local API
  with a forged `Origin` (unless `TOOL_AUDIT_LOCKED` is set), or read
  credentials. [Who can change it](#who-can-change-it) makes this visible rather
  than impossible. The mitigations are outside the app: write-only credentials
  for the bucket, Object Lock, and treating a long silence from an installation
  (visible from `seq` and gap records) as a signal. A later hardening step is a
  hash chain across segments, so a deleted or edited segment is detectable
  downstream.
- **Hard-crash window** described above.

## Alternatives considered

| Option                                               | Why not                                                                                                                                   |
| ---------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Tail each provider's own history files               | Two formats, written late, not guaranteed to record denied or in-flight calls, no FF identity, and the same files the agent can edit      |
| Persist records through Prisma/SQLite as an outbox   | A write per tool call on the one SQLite writer, contention with transcripts and polling, database growth, and it ends up in backups       |
| Record in each provider with its own hooks           | Claude and Codex hooks differ and need per-provider install and trust. FF's ACP stream is already normalised and in one place             |
| Upload each record as its own S3 object              | One `PutObject` per tool call: cost, request rate and a small-files problem for analyzers                                                 |
| Stream through Kinesis Firehose                      | True streaming, but a second AWS service to provision when the requirement is a pre-configured S3 bucket                                  |
| Fail-closed delivery                                 | Pauses agents whenever S3 is slow or credentials expire. Rejected by the owner; a visible warning replaces it                             |
| Store tool output behind an admin option             | Rejected by the owner: output is the likeliest carrier of secrets and the command is enough to judge a call                               |
| Import the AWS SDK in the backend, or load it lazily | Static import costs every user at startup; `await import()` is banned by the repository guide. Delivering through the AWS CLI avoids both |
| Interceptor `onToolComplete` alone                   | Misses the command of a call that never completes ([gap 1](#gaps-in-todays-path))                                                         |

## Testing

- **Record builder**: feed the Claude and Codex ACP fixtures through the event
  processor and assert both produce `kind: execute` records with the command in
  `input.command`, including Claude's late-arriving command (intent emitted
  once, with the command, not with `{}`).
- **Coverage**: assert every session kind (interactive, child, periodic, event,
  adversarial review) reaches the recorder, that replayed history does not, and
  that a missing workspace context still records.
- **Failures and denials**: for each row of the failure table, a fixture or
  scripted agent produces the right `status`, `category` and bounded redacted
  `reason`; a denied command has an `intent`, a `permission` record with
  `decision: denied` and the right `decidedBy`, and a `denied` completion; an
  automatic approval records `decidedBy: automatic`.
- **File changes**: edit, delete and move calls for both providers produce path,
  operation, hash and byte count and no content, and an unknown content field is
  dropped.
- **Identity**: the stamped identity is the one cached at capture time; a
  re-login updates it within one check; it is null before the first check; the
  object key carries `account=`.
- **Encrypted spool**: no spool file contains a plaintext command; a torn final
  frame is skipped; a missing or wrong key is reported and the segment
  discarded; the key file is mode 0600 and absent while the feature has never
  been enabled.
- **All session kinds**: a test per kind (interactive, child, periodic, event,
  adversarial review) proves its tool calls reach the recorder.
- **No output**: assert that no record, spool file or uploaded body contains
  tool output text, for both providers.
- **Warnings**: table tests that map AWS CLI errors (`ExpiredToken`, expired SSO
  token, missing credentials, `AccessDenied`, `NoSuchBucket`, timeouts) to
  status codes; the banner appears when the feature is on and delivery is
  unhealthy, is absent when it is off, and clears after a successful check.
- **Redaction**: table tests where secrets are removed and `aws s3 rm s3://…`
  survives; truncation at the byte limit on a multi-byte boundary.
- **Queue and spool**: overflow produces a `gap` record with the right count;
  crash recovery uploads leftover segments; spool cap behaves as specified.
- **Uploader**: against a fake `aws` executable (an injected `exec`), cover
  success, timeout, access denied, circuit open and recovery, a retry that never
  uploads one segment twice at once, and the body that reaches the CLI.
- **Zero cost when off**: with the feature off, assert that no audit observer is
  registered, no timer, job or child process exists, no spool directory is
  created, and the processor emits no audit event. `pnpm deps:check` and
  `package.json` show no AWS package. A benchmark runs the tool event path with
  the feature never enabled and compares it to `main` within noise.
- **Switching**: enable then disable returns the process to the off state (no
  registered observer, upload job stopped, no timers, spool and key deleted);
  enabling twice or disabling twice is harmless; disabling attempts to upload
  the `config: disabled` record and then purges even if that upload fails.
- **Who can change it**: no MCP tool or agent-facing procedure exposes the
  setting; with `TOOL_AUDIT_LOCKED=1` every mutation is refused and the UI is
  read-only; a mutation without an allowed `Origin` is rejected; a change writes
  its `config` record before taking effect; the upload job queues heartbeats
  while on.
- **Existing interceptors**: `branch-naming` and `pr-detection` receive exactly
  the events and contexts they do today.
- **Non-blocking**: with an S3 stub that never responds, a burst of 10,000 tool
  events completes `record()` calls within a fixed budget and the event loop's
  maximum delay stays under a threshold; a disabled feature costs nothing, as
  the zero-cost test above asserts.
- **Router and UI**: validation errors, `trustedLocalProcedure` gating, the
  enable guard, the confirm dialog, status polling only while mounted, and a
  story for the section.
- **In-app check**: run the app against a local S3-compatible endpoint (MinIO or
  LocalStack through the endpoint override) with scripted agents, following
  [verify-in-app](../recipes/README.md); run one Claude and one Codex session
  and read the objects back.
- Add the capsule to `registry.ts` and `pnpm check:service-registry`, and run
  `pnpm deps:check`.

## Rollout

Each step is independently shippable and leaves the app unchanged while the
setting is off.

1. **Capture plumbing.**
   - 1a, implemented: the audit observer list and `AcpToolAudit` in the event
     processor (intent, completed, orphaned, sub-agent, exit status, no output).
     No behaviour change for existing interceptors, and no work until an
     observer registers.
   - 1b, implemented: one permission capture point in the permission bridge,
     opt-in in the same way.
2. **`tool-audit` capsule, implemented.** Record schema, recorder, encrypted
   spool, AWS CLI adapter, upload job and shutdown step, tested against an
   injected `aws` executable. Config defaults to disabled, and the zero-cost
   tests land with this step. Not in this step: the session lookup that fills
   model, preset and origin on a record (the fields are null until orchestration
   supplies it), the `scope.env` hints of decision 22, and the
   `TOOL_AUDIT_LOCKED` lock, which arrive with the router in step 3.
3. **Admin panel, banner and router, implemented**: the `toolAudit` router, the
   Audit log tab, the app-wide banner, `TOOL_AUDIT_LOCKED` with environment-set
   destinations, the session lookup (model and workflow only), and
   `docs/admin-settings.md`. Not implemented: the permission preset, project and
   branch on a record, and the `scope.env` hints of decision 22 (see decisions).
4. **Hardening**: hash chain across segments, alerting beyond the in-app banner.

No dependency is added: delivery uses the AWS CLI the person already signs in
with ([npm package security](../npm-package-security.md)).

## Decisions

Made by the owner after the first draft:

1. **No output storage.** Records never contain tool output.
2. **Fail-open with a visible warning.** Agents are never paused for delivery
   problems; the UI says so.
3. **Default credential chain.** Login through the AWS CLI. The UI warns when
   the token is stale or missing.
4. **AI-driven activity only.** FF's terminal panel and other user-driven
   activity are not recorded.
5. **No cost when off.** Users who do not enable the feature must see no change
   in operation or performance.
6. **File changes record path and hash only**, never content.
7. **Failed and denied attempts are recorded**, with the outcome and why.
   Permission decisions move into the first release.
8. **Identity comes from the AWS credentials** (`sts:GetCallerIdentity`).
9. **All session kinds are covered**, with a test per kind.
10. **Sub-agents are recorded at completion only.** Accepted.
11. **Spool defaults are fine:** 256 MB cap, 30-second interval.
12. **The spool is encrypted at rest.**
13. **macOS is the supported platform** for the first release.
14. **No agent-facing control.** No MCP tool or other agent surface exposes the
    setting; the design also locks it against the local HTTP API (see
    [Who can change it](#who-can-change-it)).
15. **Disabling purges immediately**, without uploading the backlog.
16. **The schema is ours to design.** The security program does not exist yet,
    so the record format in this note is the contract; it is versioned and
    published for analysts.
17. **When the spool is full, drop the newest** segments.
18. **Record timestamps use the local clock.** Accepted.
19. **The disable record is the one exception to the purge:** one bounded
    attempt to upload `config: disabled`, then purge regardless.
20. **Failure reasons stay**: at most 256 characters, redacted, failures only.
21. **Command text is recorded as is**, including heredocs and inline data, with
    best-effort redaction of known secret shapes.
22. **Environment hints: not implemented.** The intent was to record
    `AWS_PROFILE`, `AWS_REGION` and `AWS_DEFAULT_PROFILE` from the agent's
    environment. The audit sees a tool call, not the environment its shell runs
    in, so the hint would be Factory Factory's own, which the agent need not
    share. The command text still shows an inline `AWS_PROFILE=prod`. Revisit if
    the provider runtime exposes the agent's environment.
23. **Backups:** bucket configuration is not restored from a backup; each
    machine is configured again. The spool key is never backed up.
24. **Retention** belongs to the bucket owner. FF writes records and never
    deletes them.
25. **Stale-login warning is the in-app banner only**, with no desktop
    notification.
26. **The spool key is a file with mode 0600.** No Keychain.
27. **Heartbeat every five minutes** while the feature is on.
28. **Delivery goes through the AWS CLI, not the AWS SDK.** Chosen during
    implementation. It adds no package for users who never enable the log, needs
    no worker process, and uses the login the owner already relies on (decision
    3). The cost is that AWS CLI v2 must be installed. If that proves too
    strict, an SDK worker remains possible behind the same uploader interface.

## Open questions

None at the time of writing. Implementation may surface questions, such as the
exact AWS CLI error messages behind each status or the Codex and Claude tool
names that map to file edits; resolve those from the fixtures and record them
here.
