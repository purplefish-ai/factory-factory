# Tool audit capsule

Records every agent tool call of every session and streams it to an S3 bucket
for a separate security program. The design and its decisions are in
[the design note](../../../../docs/design/tool-call-audit-log.md). Paths that
start with `src/` are from the repository root.

## Owns, and does not own

It owns the `ToolAuditConfig` row (`resources/`), the recorder, the encrypted
spool, the AWS CLI adapter and the upload job. It does not own the capture
points: `src/backend/interceptors/tool-audit-observers.ts` is the observer list,
fed by `src/backend/services/session/service/events/acp-tool-audit.ts` and
`src/backend/services/session/service/events/permission-audit.ts`. The admin
panel is `src/client/features/settings/audit-log-section.tsx` and the router
`src/backend/trpc/tool-audit.trpc.ts`.

## Invariants

- Off is absence. The service object and its AWS CLI adapter are built with the
  app but hold no timer, handle or file. Nothing is registered, scheduled or
  written until the log is enabled: no observer, recorder, job, directory or
  key, and the one cost is one config read at boot. Only an explicit connection
  test runs `aws` while the log is off. `tool-audit.service.test.ts` "when off".
- The hot path is `Recorder.observe`: a bounded queue push, no I/O. Everything
  else happens in `drain`, in slices. On overflow the oldest are dropped and a
  `gap` record says how many. `recorder.test.ts`.
- Delivery is fail-open. A bad credential, full disk or unreachable bucket never
  delays a tool call; the status says why. `uploader.test.ts`.
- No tool output is stored. A failed call keeps at most 256 redacted characters
  of its error text. `redact.test.ts`, `recorder.test.ts`.
- File changes keep path, operation and content hash, never content.
  `redact.test.ts`.
- The spool is AES-256-GCM, with a 0600 key created on first write and deleted
  on purge. A torn final frame is skipped; a wrong or missing key discards the
  segment. `spool.test.ts`.
- Disabling purges. Once the disabled setting is saved, unsent records are
  discarded, one `config: disabled` record gets a bounded attempt, then the
  spool, its key and the staging directory are deleted.
  `tool-audit.service.test.ts`.
- A change of destination while the log stays on applies in place: the observer
  stays registered, so no call goes unrecorded while it happens, and both the
  old and the new destination get a `config: changed` record. Disabling always
  ends off once the setting is saved, even if a cleanup step fails; the next
  start removes what it left when the saved setting is off. A log that is
  enabled but could not start reports an unhealthy status, never "off".
  `tool-audit.service.test.ts`.
- With `TOOL_AUDIT_LOCKED` every change is refused and the destination comes
  from the environment; the router also refuses a change from a local client
  that sends no `Origin`, which stops a plain `curl` in an agent shell but not
  one that sets the header; only `TOOL_AUDIT_LOCKED` is a hard lock. Nothing in
  an agent's tool list reaches the setting. `tool-audit.service.test.ts`,
  `src/backend/trpc/tool-audit.router.test.ts`.
- Delivery goes through the person's own AWS CLI login (`aws sts` and
  `aws s3api put-object`), so no SDK is bundled and no keys are stored.
  `aws-cli.test.ts`.
- A record is stamped with the AWS identity known when it was captured, not when
  it is uploaded. `recorder.test.ts`.

## Changing it

- A new record field changes `src/shared/tool-audit.ts`, which is also the
  schema analysts read. Bump `TOOL_AUDIT_SCHEMA_VERSION` for an incompatible
  change.
- Keep the object key layout in `uploader.ts`:
  `{prefix}/v1/account={id}/dt={date}/hr={hour}/installation={id}/{seq}-{boot}-{segment id}.ndjson.gz`.
  `account` is the AWS account captured with the records, or `unknown`; the
  segment id is derived from the segment, so a retry writes the same key.
  Analyzers partition on it.
- Redaction must never remove a command verb or target: add a fixture to
  `redact.test.ts` for both outcomes with each new pattern.
- Add a new delivery failure to `aws-cli.ts` (`CHECKS`), `delivery-message.ts`
  and the code list in `src/shared/tool-audit.ts` together.
- Limits of what the log can prove are in the design note; read them before
  claiming the log shows more than calls.

## Map

- `service/tool-audit.service.ts`: enable, disable, change, status, shutdown.
- `service/recorder.ts`, `service/record-builder.ts`: queue and record shape.
- `service/spool.ts`, `service/uploader.ts`, `service/aws-cli.ts`: delivery.
- `service/redact.ts`, `service/delivery-message.ts`: redaction, status text.
