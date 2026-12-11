// The GitHub capsule owns the `gh` process budget: one limit of five
// processes, read singleflight and rate-limit and connectivity fast-fail. A
// `gh` process started anywhere else bypasses all three, so other code calls
// the capsule's barrel (`@/backend/services/github`).
// src/backend/services/github/AGENTS.md
import { relative } from 'node:path';
import { isProgram, shellCommands, visitProcessCalls } from '../lib/process-call.mjs';

const CAPSULE = 'src/backend/services/github/';

const MESSAGE =
  'Start `gh` only inside src/backend/services/github/, which owns its process budget: call `githubCLIService` or another export of `@/backend/services/github` instead.';

export default {
  meta: {
    docs: {
      description:
        'Reject starting `gh` (child_process calls, their promisified forms, execCommand, execShell, or a shell command line running it) outside the GitHub capsule.',
    },
  },
  create(context) {
    const path = relative(context.cwd, context.filename).split('\\').join('/');
    if (path.startsWith(CAPSULE)) {
      return {};
    }
    return visitProcessCalls((call, resolver) => {
      const runsGh = resolver
        .commandLines(call)
        .flatMap(shellCommands)
        .some((words) => isProgram(words[0], 'gh'));
      if (runsGh) {
        context.report({ node: call, message: MESSAGE });
      }
    });
  },
};
