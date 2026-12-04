import { Disclosure } from '@/client/components/disclosure';

export function SlackSetupGuide() {
  return (
    <Disclosure
      summary="Slack setup guide"
      className="rounded-lg border p-3 text-sm"
      triggerClassName="font-medium text-foreground"
      contentClassName="mt-3"
    >
      <ol className="list-decimal space-y-3 ps-5 text-muted-foreground [&_code]:font-mono [&_strong]:font-medium [&_strong]:text-foreground">
        <li>
          <strong>Create a dedicated Slack app.</strong> Open{' '}
          <a
            className="text-primary underline underline-offset-4"
            href="https://api.slack.com/apps"
            target="_blank"
            rel="noopener noreferrer"
          >
            Your Apps in Slack
          </a>
          , choose <strong>Create New App</strong>, and select the Slack workspace where the
          automation will run. Reserve the app for this Factory Factory connection so Slack delivers
          every event to the same listener.
        </li>
        <li>
          <strong>Turn on Socket Mode.</strong> Under <strong>Basic Information</strong>, generate
          an app-level token with <code>connections:write</code>. Save the <code>xapp-</code> token
          for step 5.{' '}
          <a
            className="text-primary underline underline-offset-4"
            href="https://docs.slack.dev/apis/events-api/using-socket-mode/"
            target="_blank"
            rel="noopener noreferrer"
          >
            Slack’s Socket Mode instructions
          </a>
        </li>
        <li>
          <strong>Set bot scopes and events.</strong> In <strong>OAuth &amp; Permissions</strong>,
          add <code>channels:read</code>, <code>channels:history</code>, <code>users:read</code>,
          and <code>reactions:read</code> to Bot Token Scopes. For private channels, also add{' '}
          <code>groups:read</code> and <code>groups:history</code>. Add <code>chat:write</code> for
          thread replies, DMs, or forwarding notices. In <strong>Event Subscriptions</strong>,
          enable events and subscribe to the bot events <code>reaction_added</code> and{' '}
          <code>message.channels</code>. Add <code>message.groups</code> for private channels.
          Socket Mode delivers these events without a request URL.{' '}
          <a
            className="text-primary underline underline-offset-4"
            href="https://docs.slack.dev/apis/events-api/"
            target="_blank"
            rel="noopener noreferrer"
          >
            Slack Events API documentation
          </a>
        </li>
        <li>
          <strong>Install the app and invite the bot.</strong> Install it to the Slack workspace
          from <strong>OAuth &amp; Permissions</strong>. Reinstall it after changing scopes. In
          Slack, invite the bot to each channel you want to automate.
        </li>
        <li>
          <strong>Connect both tokens here.</strong> Copy the Bot User OAuth Token (
          <code>xoxb-</code>) from <strong>OAuth &amp; Permissions</strong> and select{' '}
          <strong>Connect Slack</strong>. On the saved Slack workspace, select{' '}
          <strong>Add app token</strong> and save the <code>xapp-</code> token from the same app.
          Select <strong>Test connection</strong> to check the credentials.
        </li>
        <li>
          <strong>Enable Slack event intake.</strong> Have your Factory Factory server administrator
          set <code className="wrap-anywhere">AGENT_SLACK_INTAKE_ENABLED=true</code> and restart the
          server.
        </li>
        <li>
          <strong>Create and test the automation.</strong> In <strong>Automations</strong>, choose{' '}
          <strong>Create automation → Slack reaction</strong> and choose a channel, emoji, and
          prompt. You can also ask an agent to propose the automation from a workspace in the
          project where it should run. Once saved, select <strong>Enable</strong>. Post the
          displayed test message as a new channel message and add the configured emoji within ten
          minutes. The trigger shows <strong>Listening</strong> after the test succeeds.
        </li>
      </ol>
    </Disclosure>
  );
}
