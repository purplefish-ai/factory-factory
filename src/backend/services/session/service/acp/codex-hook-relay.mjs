// The pinned Codex ACP adapter drops hook notifications. Preload a relay in
// its own Node process so source checkouts and published installs both see them.
import { realpathSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { pathToFileURL } from 'node:url';

const entrypoint = pathToFileURL(realpathSync(process.argv[1])).href;
const relayAnchor = [
  '    const threadId = notification.params.threadId;',
  '    if (this.subagents instanceof StandardSubagentEventRouter && this.subagents.isRetired()',
].join('\n');

const hookRelay = `    if (notification.method === "hook/started" || notification.method === "hook/completed") {
      if (threadId === this.sessionState.sessionId) {
        const { id, eventName, status, statusMessage, startedAt, durationMs } = notification.params.run;
        await this.session.connection.notify("_factoryfactory.ai/hook/run", {
          id,
          turnId: notification.params.turnId,
          eventName: eventName.charAt(0).toUpperCase() + eventName.slice(1),
          status,
          ...(typeof statusMessage === "string" ? { statusMessage: statusMessage.slice(0, 240) } : {}),
          startedAtMs: startedAt * 1000,
          durationMs
        });
      }
      return;
    }
`;

registerHooks({
  load(url, context, nextLoad) {
    const loaded = nextLoad(url, context);
    if (url !== entrypoint) {
      return loaded;
    }
    const source =
      loaded.format !== 'module' || !loaded.source
        ? ''
        : typeof loaded.source === 'string'
          ? loaded.source
          : new TextDecoder().decode(loaded.source);
    if (
      !source.includes(relayAnchor) ||
      source.indexOf(relayAnchor) !== source.lastIndexOf(relayAnchor)
    ) {
      process.stderr.write('Hook activity is unavailable for this Codex ACP adapter build.\n');
      return loaded;
    }
    const withRelay = relayAnchor.replace(
      '    if (this.subagents',
      `${hookRelay}    if (this.subagents`
    );
    return { ...loaded, source: source.replace(relayAnchor, withRelay) };
  },
});
