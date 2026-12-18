import { execFileSync } from 'node:child_process';

// Only explicit prose paths and backend TypeScript may omit browser work.
// Unknown paths (including dependencies, shared code, styles and config) run all.
// The sandbox smoke test drives the whole application, its launcher and the
// scripted provider, so it runs whenever application work does, except in the
// merge queue: it cannot block a merge, so the queue runs only blocking work.
// Nightly and manual runs run everything.
export function selectJobs(event, files) {
  if (event === 'merge_group') {
    return { app: true, storybook: true, sandbox: false };
  }
  if (event !== 'pull_request' || files.length === 0) {
    return { app: true, storybook: true, sandbox: true };
  }
  const isDocumentation = (file) =>
    /^(?:README|CHANGELOG|CONTRIBUTING|CODE_OF_CONDUCT|SECURITY)\.md$/.test(file) ||
    (/^docs\/.+\.md$/.test(file) && !/(?:^|\/)(?:AGENTS|CLAUDE)\.md$/.test(file));
  const isBackend = (file) => /^src\/backend\/.+\.(?:ts|tsx)$/.test(file);
  const app = !files.every(isDocumentation);
  return {
    app,
    storybook: !files.every((file) => isDocumentation(file) || isBackend(file)),
    sandbox: app,
  };
}

// Every browser suite renders client code through Vite, so the toolchain, the
// shared client layers and the job definition itself select all of them.
const browserSuiteBase = [
  /^pnpm-lock\.yaml$/,
  /^package\.json$/,
  /^\.github\/(?:workflows\/ci\.yml|scripts\/select-ci\.mjs)$/,
  /^vite\.config\.ts$/,
  /^index\.html$/,
  // Fonts, icons and other assets that Vite and Storybook both serve.
  /^public\//,
  /^scripts\/(?:client-module-manifest|phosphor-icon-weights|precompress-assets|vite-worker-aliases)\.ts$/,
  /^e2e\/support\//,
  /^src\/(?:components|hooks|lib|shared)\//,
  /^src\/client\/(?:components|data|hooks|lib)\//,
];
const clientFeatures = (...names) => new RegExp(`^src/client/features/(?:${names.join('|')})/`);

// The Playwright suites besides the sandbox, keyed by their
// playwright.<suite>.config.ts. Each runs when a file it loads changes: its
// config, its specs and the client code they render. The scroll fixture mounts
// inside the app shell, whose static imports reach most of src/client, so it
// takes all of it. scripts/ci-workflow.test.ts names the suites not yet here.
export const browserSuites = {
  scroll: [
    /^playwright\.scroll\.config\.ts$/,
    /^e2e\/transcript-scroll\.spec\.ts$/,
    /^src\/client\//,
  ],
  chat: [
    /^playwright\.chat\.config\.ts$/,
    /^e2e\/(?:scroll-button-occlusion|queued-message-actions|composer-scroll)\.spec\.ts$/,
    /^\.storybook\//,
    // Top-level client files: global styles and the error boundary.
    /^src\/client\/[^/]+$/,
    /^src\/client\/testing\//,
    clientFeatures(
      'agent-authoring',
      'archive-proposal',
      'agents',
      'chat',
      'claude-accounts',
      'codex-accounts',
      'composer',
      'inbox',
      'kanban',
      'markdown',
      'session-controls',
      'session-selection',
      'shortcuts',
      'subagents',
      'voice',
      'workspace'
    ),
    /^src\/client\/routes\/projects\/workspaces\//,
  ],
  drafts: [
    /^playwright\.drafts\.config\.ts$/,
    /^e2e\/(?:workspace-creation-draft|pending-submission)-storage\.spec\.ts$/,
    /^src\/client\/features\/chat\/pending-submission-storage\.ts$/,
    clientFeatures('claude-accounts', 'codex-accounts', 'kanban', 'session-selection'),
  ],
};

/**
 * The browser suites to run: none in the merge queue, since they cannot block a merge; every one
 * on nightly and manual runs; on a pull request, those whose files changed.
 */
export function selectBrowserSuites(event, files) {
  if (event === 'merge_group') {
    return [];
  }
  return Object.entries(browserSuites)
    .filter(
      ([, patterns]) =>
        event !== 'pull_request' ||
        files.length === 0 ||
        files.some((file) => [...browserSuiteBase, ...patterns].some((p) => p.test(file)))
    )
    .map(([suite]) => suite);
}

if (import.meta.main) {
  const [event] = process.argv.slice(2);
  let files = [];
  if (event === 'pull_request') {
    // GitHub may regenerate the merge against newer main than the event base SHA.
    // Verify a merge checkout before diffing its actual first parent; a PR head
    // checkout must never be mistaken for the integrated PR change set.
    execFileSync('git', ['rev-parse', '--verify', 'HEAD^2'], { stdio: 'pipe' });
    // --no-renames includes both sides of moves; NUL delimiters handle any name.
    files = execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', 'HEAD^1', 'HEAD'], {
      encoding: 'utf8',
    })
      .split('\0')
      .filter(Boolean);
  }
  const selected = selectJobs(event, files);
  for (const [job, enabled] of Object.entries(selected)) {
    process.stdout.write(`${job}=${enabled}\n`);
  }
  process.stdout.write(`browser-suites=${JSON.stringify(selectBrowserSuites(event, files))}\n`);
}
