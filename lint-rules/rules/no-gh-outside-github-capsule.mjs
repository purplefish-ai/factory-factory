// The GitHub capsule owns the `gh` process budget: one limit of five
// processes, read singleflight and rate-limit and connectivity fast-fail. A
// `gh` process started anywhere else bypasses all three, so other code calls
// the capsule's barrel (`@/backend/services/github`).
// src/backend/services/github/AGENTS.md
import { createStringConstants, isProcessCall } from '../lib/process-call.mjs';

const CAPSULE = 'src/backend/services/github/';

const MESSAGE =
  'Start `gh` only inside src/backend/services/github/, which owns its process budget: call `githubCLIService` or another export of `@/backend/services/github` instead.';

/** `gh`, a path ending in `/gh`, or a shell command starting with either. */
function runsGh(text) {
  return /^(?:\S*\/)?gh(?:\s|$)/.test(text.trimStart());
}

export default {
  meta: {
    docs: {
      description:
        'Reject starting `gh` (spawn, exec, execFile and their sync and async forms, execCommand, execShell) outside the GitHub capsule.',
    },
  },
  create(context) {
    if (context.filename.replaceAll('\\', '/').includes(`/${CAPSULE}`)) {
      return {};
    }
    const constants = createStringConstants();
    return {
      VariableDeclarator: constants.VariableDeclarator,
      CallExpression(node) {
        const [command] = node.arguments;
        if (isProcessCall(node) && command && constants.strings(command).some(runsGh)) {
          context.report({ node: command, message: MESSAGE });
        }
      },
    };
  },
};
