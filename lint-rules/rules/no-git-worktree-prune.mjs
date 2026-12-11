// `git worktree prune` drops every registration whose directory is missing,
// including worktrees Factory Factory has detached into its trash but not yet
// reclaimed, and worktrees other tools (Claude Code, Codex, temporary
// checkouts) registered in the same repository. Remove one registration with a
// targeted `git worktree remove`, or delete its admin directory as
// `worktree-registration-admin.ts` does.
// docs/decisions/2026-11-25-worktree-removal-detaches-then-reclaims.md
import { createStringConstants, isProcessCall } from '../lib/process-call.mjs';

const MESSAGE =
  "Never run `git worktree prune`: it drops registrations of detached-but-reclaimable worktrees and other tools' worktrees. Remove one registration with `git worktree remove` or its admin directory (`worktree-registration-admin.ts`).";

const SHELL_PRUNE = /\bgit\b[^;&|]*\bworktree\s+prune\b/;

export default {
  meta: {
    docs: {
      description:
        'Reject `git worktree prune`: an argument array holding `worktree` then `prune`, or a shell command running it.',
    },
  },
  create(context) {
    const constants = createStringConstants();
    return {
      VariableDeclarator: constants.VariableDeclarator,
      ArrayExpression(node) {
        const words = node.elements.map((element) =>
          element && element.type !== 'SpreadElement' ? constants.strings(element)[0] : undefined
        );
        const worktree = words.indexOf('worktree');
        if (worktree !== -1 && words.indexOf('prune', worktree + 1) !== -1) {
          context.report({ node, message: MESSAGE });
        }
      },
      CallExpression(node) {
        if (!isProcessCall(node)) {
          return;
        }
        const command = node.arguments.find((argument) =>
          constants.strings(argument).some((text) => SHELL_PRUNE.test(text))
        );
        if (command) {
          context.report({ node: command, message: MESSAGE });
        }
      },
    };
  },
};
