import { lstat, realpath } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { execCommand } from '@/backend/lib/shell';
import { configService } from '@/backend/services/config.service';
import type { ShellRepositoryContext } from '@/shared/acp-protocol/runtime-observation';
import { type GithubRepo, parseGithubUrl } from '@/shared/github-url';
import type { ShellPRCreateIntent } from './shell-pr-result';

async function isRegularBodyFile(checkout: string, bodyFile: string): Promise<boolean> {
  const directory = await lstat(join(checkout, '.tmp'));
  const file = await lstat(join(checkout, bodyFile));
  return directory.isDirectory() && file.isFile();
}

async function inspectGit(
  cwd: string,
  args: string[],
  options: { env: NodeJS.ProcessEnv; signal: AbortSignal },
  allowMissing = false
): Promise<string> {
  const { signal, env } = options;
  signal.throwIfAborted();
  const result = await execCommand('git', args, {
    cwd,
    env,
    signal,
    timeout: 3000,
    maxBuffer: 65_536,
  });
  if (result.aborted || result.timedOut || result.maxBufferExceeded) {
    throw new Error('Git checkout inspection interrupted');
  }
  if (allowMissing && result.code === 1 && !result.stdout && !result.stderr) {
    return '';
  }
  if (result.code !== 0) {
    throw new Error('Git checkout inspection failed');
  }
  return result.stdout.trim();
}

export async function resolvePRCreateRepository(
  intent: ShellPRCreateIntent,
  workingDir: string,
  launch: ShellRepositoryContext,
  signal: AbortSignal
): Promise<GithubRepo | null> {
  if (launch.hasRepositoryContextOverride || signal.aborted) {
    return null;
  }
  const checkout = intent.directory?.startsWith('~/')
    ? launch.homeDirectory && join(launch.homeDirectory, intent.directory.slice(2))
    : intent.directory;
  if (!(checkout && isAbsolute(checkout))) {
    return intent.directory === null ? intent.repo : null;
  }

  const env = configService.getChildProcessEnv();
  if (launch.homeDirectory) {
    env.HOME = launch.homeDirectory;
  }
  const git = (cwd: string, args: string[], allowMissing = false) =>
    inspectGit(cwd, args, { env, signal }, allowMissing);

  try {
    if (intent.editedBodyFile && !(await isRegularBodyFile(checkout, intent.editedBodyFile))) {
      return null;
    }
    if (intent.repo) {
      return intent.repo;
    }
    return await readCheckoutRepository(workingDir, checkout, git);
  } catch {
    return null;
  }
}

async function readCheckoutRepository(
  workingDir: string,
  checkout: string,
  git: (cwd: string, args: string[], allowMissing?: boolean) => Promise<string>
): Promise<GithubRepo | null> {
  const commonDir = ['rev-parse', '--path-format=absolute', '--git-common-dir'];
  const [workspaceGit, checkoutGit] = await Promise.all([
    git(workingDir, commonDir).then((dir) => realpath(dir)),
    git(checkout, commonDir).then((dir) => realpath(dir)),
  ]);
  if (workspaceGit !== checkoutGit || (await git(checkout, ['remote'])) !== 'origin') {
    return null;
  }
  const [origin, resolved] = await Promise.all([
    git(checkout, ['remote', 'get-url', '--all', 'origin']),
    git(checkout, ['config', '--get-all', 'remote.origin.gh-resolved'], true),
  ]);
  return !resolved || resolved === 'base' ? parseGithubUrl(origin) : null;
}
