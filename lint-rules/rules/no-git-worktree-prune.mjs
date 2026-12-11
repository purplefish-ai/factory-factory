// `git worktree prune` drops every registration whose directory is missing,
// including worktrees Factory Factory has detached into its trash but not yet
// reclaimed, and worktrees other tools (Claude Code, Codex, temporary
// checkouts) registered in the same repository. Remove one registration with a
// targeted `git worktree remove`, or delete its admin directory as
// `worktree-registration-admin.ts` does.
// docs/decisions/2026-11-25-worktree-removal-detaches-then-reclaims.md
import { isProgram, shellCommands, visitProcessCalls } from '../lib/process-call.mjs';

const MESSAGE =
  "Never run `git worktree prune`: it drops registrations of detached-but-reclaimable worktrees and other tools' worktrees. Remove one registration with `git worktree remove` or its admin directory (`worktree-registration-admin.ts`).";

/** Whether some word set holds `worktree` and a later one `prune`. */
function prunesWorktrees(wordSets) {
  const worktree = wordSets.findIndex((words) => words.includes('worktree'));
  return worktree !== -1 && wordSets.slice(worktree + 1).some((words) => words.includes('prune'));
}

export default {
  meta: {
    docs: {
      description:
        'Reject `git worktree prune` run by a process call: an argument array holding `worktree` then `prune`, or a shell command line running it.',
    },
  },
  create(context) {
    return visitProcessCalls((call, resolver) => {
      const arrays = call.arguments.flatMap((argument) => resolver.arrays(argument));
      const inArray = arrays.some((array) =>
        prunesWorktrees(
          array.elements.map((element) =>
            element && element.type !== 'SpreadElement' ? resolver.strings(element) : []
          )
        )
      );
      const inShell = resolver
        .commandLines(call)
        .flatMap(shellCommands)
        .some(
          (words) => isProgram(words[0], 'git') && prunesWorktrees(words.map((word) => [word]))
        );
      if (inArray || inShell) {
        context.report({ node: call, message: MESSAGE });
      }
    });
  },
};
