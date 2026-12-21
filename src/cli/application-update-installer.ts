import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import {
  access,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { z } from 'zod';
import { releaseVersionSchema } from '@/shared/application-updates';

const exec = promisify(execFile);
type Run = (command: string, args: string[], signal?: AbortSignal) => Promise<string>;
interface Options {
  packageRoot: string;
  env: NodeJS.ProcessEnv;
  run?: Run;
  move?: typeof rename;
  platform?: NodeJS.Platform;
  onStage?: (recoveryPath: string) => Promise<void>;
  ownedProcessIds?: () => number[];
}
const packageSchema = z.object({
  name: z.literal('factory-factory'),
  version: releaseVersionSchema,
});
const dependencyMapSchema = z.record(z.string(), z.string());
const dependenciesSchema = z.union([dependencyMapSchema, z.tuple([dependencyMapSchema])]);
const registry = '--registry=https://registry.npmjs.org';
const exactVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(-[0-9A-Za-z.-]+)?$/;

/**
 * npm 12 runs no dependency install script unless it is approved, and node-pty
 * has no Linux prebuild: its `install` script compiles the module. Approve that
 * script alone, pinned to the exact version the release depends on. npm matches
 * the entry against the registry tarball the dependency resolved to, and drops
 * ranges, so a range falls back to the bare name. npm 11 still runs every
 * dependency script; before 11.16 it also warns that the flag is unknown.
 */
export function nodePtyScriptApproval(dependencies: Record<string, string>): string[] {
  const spec = dependencies['node-pty'];
  if (spec === undefined) {
    return [];
  }
  return [`--allow-scripts=node-pty${exactVersion.test(spec) ? `@${spec}` : ''}`];
}

export async function hasOtherApplicationServers(
  packageRoot: string,
  ownedProcessIds: number[] = []
): Promise<boolean> {
  const entries = await readdir(dirname(packageRoot));
  return entries.some((entry) => {
    const match = /^\.factory-factory-running-(\d+)$/.exec(entry);
    if (!match || Number(match[1]) === process.pid || ownedProcessIds.includes(Number(match[1]))) {
      return false;
    }
    try {
      process.kill(Number(match[1]), 0);
      return true;
    } catch (error) {
      return !(error instanceof Error && 'code' in error && error.code === 'ESRCH');
    }
  });
}

/** Activation failed after moving the live package, and compensation also failed. */
export class ApplicationUpdateActivationRecoveryError extends Error {}

/** Owns a replacement on the installation's volume; never mutates the live app during preparation. */
export class ApplicationUpdateInstaller {
  private readonly run: Run;
  constructor(private readonly options: Options) {
    this.run =
      options.run ??
      (async (command, args, signal) => {
        const { stdout } = await exec(command, args, {
          env: options.env,
          signal,
          timeout: 600_000,
          maxBuffer: 4 * 1024 * 1024,
        });
        return stdout.trim();
      });
  }

  private get platform(): NodeJS.Platform {
    return this.options.platform ?? process.platform;
  }

  async isSupported(): Promise<boolean> {
    const platform = this.platform;
    if (platform !== 'darwin' && platform !== 'linux') {
      return false;
    }
    try {
      const root = this.options.packageRoot;
      const globalRoot = await this.run('npm', ['root', '--global']);
      if ((await lstat(root)).isSymbolicLink()) {
        return false;
      }
      if ((await realpath(join(globalRoot, 'factory-factory'))) !== (await realpath(root))) {
        return false;
      }
      await access(dirname(root), constants.W_OK);
      packageSchema.parse(JSON.parse(await readFile(join(root, 'package.json'), 'utf8')));
      return true;
    } catch {
      return false;
    }
  }

  /** The registry's `dependencies` for a release, read before installing it. */
  private async releaseDependencies(version: string, signal: AbortSignal) {
    const output = await this.run(
      'npm',
      ['view', `factory-factory@${version}`, 'dependencies', '--json', registry],
      signal
    );
    // npm 12 wraps `view --json` output in an array; npm 11 prints the object.
    const parsed = dependenciesSchema.parse(output === '' ? {} : JSON.parse(output));
    return Array.isArray(parsed) ? parsed[0] : parsed;
  }

  async prepare(version: string, signal: AbortSignal) {
    releaseVersionSchema.parse(version);
    if (!(await this.isSupported())) {
      throw new Error('This installation requires a manual update.');
    }
    signal.throwIfAborted();
    const root = this.options.packageRoot;
    const lock = join(dirname(root), '.factory-factory-update-lock');
    try {
      await mkdir(lock);
    } catch {
      throw new Error('Another update owns the installation lock.');
    }
    let stage: string;
    try {
      stage = await mkdtemp(join(dirname(root), '.factory-factory-update-'));
    } catch (error) {
      await rm(lock, { recursive: true, force: true });
      throw error;
    }
    const candidate = join(stage, 'lib/node_modules/factory-factory');
    const backup = join(stage, 'previous');
    const move = this.options.move ?? rename;
    let activated = false;
    try {
      await this.options.onStage?.(backup);
      if (await hasOtherApplicationServers(root, this.options.ownedProcessIds?.())) {
        throw new Error('Close other Factory Factory servers before updating this installation.');
      }
      const installed = packageSchema.parse(
        JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
      );
      const current = installed.version.split('.').map(Number);
      const available = version.split('.').map(Number);
      const difference =
        available.map((part, index) => part - (current[index] ?? 0)).find((part) => part !== 0) ??
        0;
      if (difference <= 0) {
        throw new Error('The requested release is no newer than the installed version.');
      }
      // macOS uses node-pty's prebuilds; terminals repair their helper's mode at runtime.
      const allowScripts =
        this.platform === 'linux'
          ? nodePtyScriptApproval(await this.releaseDependencies(version, signal))
          : [];
      await this.run(
        'npm',
        [
          'install',
          '--global',
          '--prefix',
          stage,
          `factory-factory@${version}`,
          registry,
          '--no-audit',
          '--no-fund',
          ...allowScripts,
        ],
        signal
      );
      signal.throwIfAborted();
      const pkg = packageSchema.parse(
        JSON.parse(await readFile(join(candidate, 'package.json'), 'utf8'))
      );
      if (pkg.version !== version) {
        throw new Error('Downloaded release version does not match the requested version.');
      }
      await Promise.all(
        ['dist/src/backend/index.js', 'dist/src/cli/index.js', 'dist/client/index.html'].map(
          (file) => access(join(candidate, file))
        )
      );
      // Exercise the packaged entrypoint and its native dependency before stopping the old backend.
      await this.run(
        process.execPath,
        [join(candidate, 'dist/src/cli/index.js'), '--version'],
        signal
      );
      await this.run(
        process.execPath,
        [fileURLToPath(new URL('../backend/lib/sqlite-runtime.mjs', import.meta.url)), candidate],
        signal
      );
      return {
        packageRoot: root,
        async activate() {
          signal.throwIfAborted();
          await move(root, backup);
          try {
            await move(candidate, root);
            activated = true;
          } catch (error) {
            try {
              await move(backup, root);
            } catch (recoveryError) {
              throw new ApplicationUpdateActivationRecoveryError(
                'Activation recovery failed; the previous installation must be restored from the retained backup.',
                { cause: recoveryError }
              );
            }
            throw error;
          }
        },
        async rollback() {
          if (!activated) {
            return;
          }
          await move(root, candidate);
          try {
            await move(backup, root);
            activated = false;
          } catch (error) {
            await move(candidate, root);
            throw error;
          }
        },
        /** Remove the stage and release the lock; `keep` names one file in the stage to leave. */
        async dispose(options: { keep?: string } = {}) {
          const { keep } = options;
          if (keep && dirname(keep) === stage) {
            await Promise.all(
              (await readdir(stage))
                .filter((name) => join(stage, name) !== keep)
                .map((name) => rm(join(stage, name), { recursive: true, force: true }))
            );
          } else {
            await rm(stage, { recursive: true, force: true });
          }
          await rm(lock, { recursive: true, force: true });
        },
        recoveryPath: backup,
      };
    } catch (error) {
      await rm(stage, { recursive: true, force: true });
      await rm(lock, { recursive: true, force: true });
      throw error;
    }
  }
}
export type PreparedApplicationUpdate = Awaited<ReturnType<ApplicationUpdateInstaller['prepare']>>;
