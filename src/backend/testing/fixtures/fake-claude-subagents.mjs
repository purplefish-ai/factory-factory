// The fake Claude CLI's subagent scenarios (see "Subagents" at the top of fake-claude-cli.mjs),
// which the CLI imports from beside it. `cli` lends them the CLI's own helpers: `emit` (a message
// with the session id and a uuid), `session`, `streamMessage` (a streamed top-level assistant
// message) and `usage` (token counts).
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

const gateDir = process.env.FF_SANDBOX_GATE_DIR?.trim() || null;
// The pause between a subagent's steps; tests shorten it (see the top of fake-claude-cli.mjs). An
// invalid value fails the turn that would use it, as the process also serves discovery.
const delaySetting = process.env.FF_SANDBOX_CHUNK_DELAY_MS;
const stepDelayMs =
  delaySetting === undefined ? 1500 : /^[1-9]\d{0,8}$/.test(delaySetting) ? +delaySetting : null;

export function subagentScenarios(cli) {
  const { emit, session, streamMessage, usage } = cli;

  /**
   * A subagent's messages, as the CLI writes them under the Agent call `parentToolUseId`: whole
   * `assistant` messages (no stream events) and `user` tool results. Each returns true, so that a
   * scenario can chain its steps.
   */
  function createChild(parentToolUseId) {
    const child = {
      tokens: 0,
      toolUses: 0,
      user(content, toolUseResult) {
        emit({
          type: 'user',
          message: { role: 'user', content },
          parent_tool_use_id: parentToolUseId,
          timestamp: new Date().toISOString(),
          ...(toolUseResult ? { tool_use_result: toolUseResult } : {}),
        });
        return true;
      },
      assistant(content, stopReason) {
        child.tokens += 8 * content.length;
        emit({
          type: 'assistant',
          message: {
            model: session.model,
            id: `msg_fake_${randomUUID().replaceAll('-', '')}`,
            type: 'message',
            role: 'assistant',
            content,
            stop_reason: stopReason,
            stop_sequence: null,
            usage: usage(12, 8 * content.length),
          },
          parent_tool_use_id: parentToolUseId,
          timestamp: new Date().toISOString(),
        });
        return true;
      },
      say(text) {
        return child.assistant([{ type: 'text', text }], 'end_turn');
      },
      /** A Read call and its result: no permission request, as Read needs none. */
      read(path, output) {
        const id = `toolu_fake_${randomUUID().replaceAll('-', '')}`;
        const filePath = join(session.cwd, path);
        child.toolUses += 1;
        child.assistant(
          [{ type: 'tool_use', id, name: 'Read', input: { file_path: filePath } }],
          'tool_use'
        );
        const lines = output.split('\n').filter(Boolean);
        const numbered = lines.map((line, index) => `${index + 1}\t${line}`).join('\n');
        return child.user([{ tool_use_id: id, type: 'tool_result', content: numbered }], {
          type: 'text',
          file: {
            filePath,
            content: output,
            numLines: lines.length,
            startLine: 1,
            totalLines: lines.length,
          },
        });
      },
    };
    return child;
  }

  return {
    'subagent-pr-handoff': async (turn) => {
      const number = turn.argument;
      if (!number || !/^[1-9]\d*$/.test(number)) {
        return turn.fail('subagent-pr-handoff needs a positive pull request number.');
      }
      turn.numTurns += 1;
      turn.requesting();
      const toolUseId = `toolu_fake_${randomUUID().replaceAll('-', '')}`;
      const taskId = `agent_fake_${randomUUID().replaceAll('-', '')}`;
      const input = {
        description: 'Open a PR from the worker branch',
        prompt: 'Report the exact PR URL if the workspace tools are unavailable.',
        subagent_type: 'general-purpose',
      };
      await streamMessage(
        turn,
        [{ type: 'tool_use', id: toolUseId, name: 'Agent', input }],
        'tool_use'
      );
      const task = { task_id: taskId, run_id: `run_${taskId}`, tool_use_id: toolUseId };
      emit({
        type: 'system',
        subtype: 'task_started',
        ...task,
        description: input.description,
        subagent_type: input.subagent_type,
        is_backgrounded: false,
        spawn_depth: 1,
        task_type: 'local_agent',
        prompt: input.prompt,
      });
      const child = createChild(toolUseId);
      const url = `https://github.com/sandbox-fixture/another-repository/pull/${number}`;
      const report = `Workspace PR tools are unavailable in this subagent. Exact PR URL: ${url}`;
      child.user([{ type: 'text', text: input.prompt }]);
      child.say(report);
      emit({
        type: 'system',
        subtype: 'task_notification',
        ...task,
        status: 'completed',
        output_file: '',
        summary: input.description,
      });
      emit({
        type: 'user',
        message: {
          role: 'user',
          content: [{ tool_use_id: toolUseId, type: 'tool_result', content: report }],
        },
        parent_tool_use_id: null,
        timestamp: new Date().toISOString(),
      });
      await turn.reply(`The subagent reported this exact URL: ${url}`);
    },

    // A foreground Agent call whose subagent runs until the turn is interrupted, so a client can
    // look at the running child. The task_* fields are the SDK's SDKTaskStartedMessage and
    // SDKTaskNotificationMessage; no recording has a subagent yet.
    'native-subagent': async (turn) => {
      turn.numTurns += 1;
      turn.requesting();
      const toolUseId = `toolu_fake_${randomUUID().replaceAll('-', '')}`;
      const taskId = `agent_fake_${randomUUID().replaceAll('-', '')}`;
      const input = {
        description: 'Contract child',
        prompt: 'Read the README and say what it is for.',
        subagent_type: 'general-purpose',
      };
      await streamMessage(
        turn,
        [{ type: 'tool_use', id: toolUseId, name: 'Agent', input }],
        'tool_use'
      );
      const task = { task_id: taskId, run_id: `run_${taskId}`, tool_use_id: toolUseId };
      emit({
        type: 'system',
        subtype: 'task_started',
        ...task,
        description: input.description,
        subagent_type: input.subagent_type,
        is_backgrounded: false,
        spawn_depth: 1,
        task_type: 'local_agent',
        prompt: input.prompt,
        session_id: session.id,
        uuid: randomUUID(),
      });
      if (!turn.interrupted) {
        await new Promise((resolve) => {
          turn.cancel = resolve;
        });
        turn.cancel = () => undefined;
      }
      emit({
        type: 'system',
        subtype: 'task_notification',
        ...task,
        status: 'stopped',
        output_file: '',
        summary: input.description,
        session_id: session.id,
        uuid: randomUUID(),
      });
      emit({
        type: 'user',
        message: {
          role: 'user',
          content: [
            { tool_use_id: toolUseId, type: 'tool_result', content: 'Interrupted', is_error: true },
          ],
        },
        parent_tool_use_id: null,
        timestamp: new Date().toISOString(),
      });
    },
    // A foreground Agent call whose subagent reads a file, reports progress and finishes (see
    // "Subagents" in fake-claude-cli.mjs). An interrupt stops the subagent as in native-subagent.
    'subagent-run': async (turn) => {
      const gate = turn.argument;
      if (gate && !gateDir) {
        return turn.fail(
          'subagent-run:<gate> needs FF_SANDBOX_GATE_DIR, the directory of gate files.'
        );
      }
      if (stepDelayMs === null) {
        return turn.fail(
          `Invalid FF_SANDBOX_CHUNK_DELAY_MS "${delaySetting}": expected a positive whole number of milliseconds.`
        );
      }
      turn.numTurns += 1;
      turn.requesting();
      const toolUseId = `toolu_fake_${randomUUID().replaceAll('-', '')}`;
      const taskId = `agent_fake_${randomUUID().replaceAll('-', '')}`;
      const input = {
        description: 'Summarise the README',
        prompt: 'Read README.md and say in one sentence what this repository is for.',
        subagent_type: 'general-purpose',
      };
      await streamMessage(
        turn,
        [{ type: 'tool_use', id: toolUseId, name: 'Agent', input }],
        'tool_use'
      );
      const task = { task_id: taskId, run_id: `run_${taskId}`, tool_use_id: toolUseId };
      const startedAt = Date.now();
      emit({
        type: 'system',
        subtype: 'task_started',
        ...task,
        description: input.description,
        subagent_type: input.subagent_type,
        is_backgrounded: false,
        spawn_depth: 1,
        task_type: 'local_agent',
        prompt: input.prompt,
      });
      const child = createChild(toolUseId);
      child.user([{ type: 'text', text: input.prompt }]);
      const progress = (lastToolName) => {
        emit({
          type: 'system',
          subtype: 'task_progress',
          ...task,
          description: input.description,
          last_tool_name: lastToolName,
          usage: { total_tokens: child.tokens, tool_uses: child.toolUses, duration_ms: 1 },
        });
        return true;
      };
      const report = 'README.md says this repository is the sandbox’s seeded project.';
      const ran =
        (await turn.pause(stepDelayMs)) &&
        child.say('I will read README.md to see what this repository is for.') &&
        (await turn.pause(stepDelayMs)) &&
        child.read('README.md', 'Scripted README.md contents from the fake provider.\n') &&
        progress('Read') &&
        (await turn.pause(stepDelayMs)) &&
        child.say('README.md has one line of scripted text; it describes the seeded project.') &&
        progress('Read') &&
        (!gate || (await turn.gate(join(gateDir, gate)))) &&
        (await turn.pause(stepDelayMs)) &&
        child.say(report);
      emit({
        type: 'system',
        subtype: 'task_notification',
        ...task,
        status: ran ? 'completed' : 'stopped',
        output_file: '',
        summary: input.description,
        usage: { total_tokens: child.tokens, tool_uses: child.toolUses, duration_ms: 1 },
      });
      if (!ran) {
        emit({
          type: 'user',
          message: {
            role: 'user',
            content: [
              {
                tool_use_id: toolUseId,
                type: 'tool_result',
                content: 'Interrupted',
                is_error: true,
              },
            ],
          },
          parent_tool_use_id: null,
          timestamp: new Date().toISOString(),
        });
        return;
      }
      const content = [{ type: 'text', text: report }];
      emit({
        type: 'user',
        message: {
          role: 'user',
          content: [{ tool_use_id: toolUseId, type: 'tool_result', content }],
        },
        parent_tool_use_id: null,
        timestamp: new Date().toISOString(),
        tool_use_result: {
          status: 'completed',
          prompt: input.prompt,
          agentId: taskId,
          content,
          totalDurationMs: Date.now() - startedAt,
          totalTokens: child.tokens,
          totalToolUseCount: child.toolUses,
          usage: usage(12, child.tokens),
        },
      });
      await turn.reply(`The subagent finished: ${report}`);
    },
  };
}
