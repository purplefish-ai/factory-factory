# Verify event automations

## Use when

You changed the event automation runtime, its jobs or its GitHub or Slack
sources, and need the checks that cover them.

## Steps

1. Run the end-to-end suites. They drive a saved GitHub automation through
   Enable, the runtime's registered jobs and the history reads, with fake
   GitHub, Git, classifier and provider transport; the runtime is composed by
   `src/backend/orchestration/testing/agent-runtime-flow.test-support.ts` as
   `src/backend/app-context.ts` composes it. Both test files must report passed.

   ```sh
   pnpm vitest run src/backend/testing/agent-runtime-flow.integration.test.ts src/backend/testing/agent-runtime-flow-launch.integration.test.ts
   ```

2. Optionally, check the issue-event parser against a real repository's feed. It
   reads up to three pages with your local `gh` login and writes nothing to
   GitHub. Use a throwaway repository with some labeled and reopened issues;
   never run it in CI. The test file must report passed, not skipped.

   ```sh
   AGENT_LIVE_GITHUB_REPO=owner/name pnpm test:integration src/backend/services/github/service/github-cli-agent-issue-events.manual.integration.test.ts
   ```

3. Check Slack reactions in a dedicated test Slack app and channel with
   permission to post test messages. Use the scopes in
   [Slack automations](../admin-settings.md#slack-automations). Run a separate
   FF instance for the live pilot. The scripted sandbox blocks live network
   calls.

   ```sh
   ff_slack_pilot_dir=$(mktemp -d)
   BASE_DIR="$ff_slack_pilot_dir" DATABASE_PATH="$ff_slack_pilot_dir/data.db" AGENT_SLACK_INTAKE_ENABLED=true pnpm dev
   ```

   In the pilot's test channel, verify that the bot resolves a reaction to a
   reply and fetches its root thread. Check posting only for a pilot rule with
   reply access, using its test thread. In FF, enable the rule with its test
   reaction. React to separate roots and replies and confirm the target, thread
   context, and per-rule deduplication. During a run, add a Slack reply and
   verify the thread tool reads it. Enable thread posting for the pilot rule,
   check the agent's reply receipt and the reactor DM, then pause the rule and
   verify no further sends. Repeat session startup and resume with each
   supported provider. Verify an existing Slack message rule in the same app.
   Record verified channel types and providers separately from the mocked
   integration tests.

   In the same isolated app, opt in to **Continue in Factory Factory from
   Slack**, start a workspace, and wait for the forwarding notice. Add a human
   reply to the Slack thread and confirm it reaches the original session once.
   Repeat while the session is busy. Send a reply while it is stopped, then
   resume that session in FF within 24 hours and confirm delivery. Pause the
   automation and confirm a late reply reaches neither the original session nor
   a new workspace. In **Admin → Integrations → Slack**, check that the held
   reply moves from **Queued** to **Sent to session** and the late reply shows
   **Skipped**.

## Mistakes this prevents

- Running the live GitHub check in CI, or against a repository you care about.
- Inferring real Slack permissions or provider tool availability from the fake
  socket and web client integration tests.
