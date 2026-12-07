# Verify a change in the running application

## Use when

Your change is visible to a user (a page, a component, a flow) and tests alone
do not show it does what was asked. If no user-visible behaviour changed, skip
this and begin the "Driven in the sandbox" section with `Does not apply:`.

## Steps

1. Start the sandbox in the background, from the repository root. It runs the
   real application with its own data, ports and scripted stand-ins for the
   agent; it contacts no real provider, GitHub or Slack.

   ```sh
   mkdir -p .context/verify && pnpm dev:sandbox --ttl-minutes 60 > .context/verify/sandbox.log 2>&1 &
   ```

2. Wait up to five minutes for the line `SANDBOX_READY <path>`, then copy that
   `sandbox.json` and read `frontendUrl`, `backendUrl`, `repoPath`, `pid` (the
   launcher) and `pgid`. It chose free ports; never assume one. If the copy
   fails, the launcher did not start: `.context/verify/sandbox.log` says why.

   ```sh
   for i in $(seq 300); do grep -q SANDBOX_READY .context/verify/sandbox.log && break; sleep 1; done; cp "$(sed -n 's/^SANDBOX_READY //p' .context/verify/sandbox.log)" .context/verify/sandbox.json && cat .context/verify/sandbox.json
   ```

3. Drive the change with a browser tool, starting at `frontendUrl`: the seeded
   project's board. The first load compiles the client and can take two minutes;
   a banner saying the GitHub CLI is missing is expected. To create a workspace:
   "New workspace", type a prompt, keep Codex or pick Claude (both scripted),
   "Launch". The card is named from the prompt's first six non-filler words,
   hyphenated (`src/shared/workspace-words.ts`); a Claude workspace is renamed
   `<first word> title` about 10 s after its first reply. Find the card by its
   `/workspaces/<id>` link, not by your prompt's text. The scripted agent
   (scenario `echo`) repeats every message back, and `ff-scenario:subagent-run`
   in a Claude prompt runs a provider subagent. While the fake Claude CLI is
   installed, an event run's stop is reported unconfirmed. More selectors: the
   specs in `e2e/sandbox/` (ones that kill the backend need `--restartable`, as
   in `pnpm test:e2e:sandbox`). With no browser tool, use a Playwright script.

4. Screenshot the page that shows your change (the board, a workspace, a
   dialog), and save it and notes on what you did and saw in `.context/verify/`
   (ignored by Git). A browser tool may write the file under its own root, which
   can be a different checkout, without saying so: run `ls` for it, move it into
   `.context/verify/` and delete the stray copy. `ls -l .context/verify` must
   then list it with a time from this run.

5. Stop only your sandbox: signal the launcher recorded in your copy of
   `sandbox.json`, if that pid is still a launcher, and wait for it to exit. Do
   not match processes by name; other agents' sandboxes run the same command.
   The log ends with `dev-sandbox: stopping (SIGTERM)` and `pnpm` reports exit
   code 143; if nothing is signalled, the launcher had already stopped.

   ```sh
   pid=$(node -p 'require("./.context/verify/sandbox.json").pid'); ps -p "$pid" -o command= | grep -q dev-sandbox.mjs && kill "$pid" && while kill -0 "$pid" 2>/dev/null; do sleep 1; done
   ```

6. Confirm nothing the sandbox started is left: `baseDir` is gone (expect the
   `ls` error) and its server's process group is empty (`pgrep` prints nothing).

   ```sh
   ls "$(node -p 'require("./.context/verify/sandbox.json").baseDir')"
   pgrep -lf -g "$(node -p 'require("./.context/verify/sandbox.json").pgid')"
   ```

7. Put what you drove and saw under "Driven in the sandbox" in the pull request
   body, beginning `Driven:` (or `Does not apply:` and the reason), and describe
   the screenshot: `.context/` is not part of the pull request.
   `gh pr view --json body --jq .body` shows the section.

## Mistakes this prevents

- Running `pnpm dev` to check a change: it uses your real database and
  credentials.
- Running the launcher in the foreground of your tool, which then blocks.
- Assuming the ports or the URL instead of reading `sandbox.json`.
- Stopping a sandbox by process name (`pkill`, `pgrep -f`), which also matches
  another agent's.
- Leaving the sandbox running, or reporting "verified" from tests alone.
