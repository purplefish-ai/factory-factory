import { type AccountCandidate, preferredAccountId } from '@/backend/lib/account-ranking';
import { ApplicationError } from '@/backend/lib/application-error';
import { createConcurrencyLimit } from '@/backend/lib/concurrency-limit';
import {
  type ClaudeAccountSummary,
  NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID,
} from '@/shared/claude-accounts';
import type { ProviderPlanUsage } from '@/shared/provider-usage';
import {
  type ClaudeAuthStatus,
  type ClaudeRuntimeContext,
  matchesClaudeProfileDirectories,
  scopedClaudeEnvironment,
  subscriptionIdentity,
} from './claude-account-profile';
import {
  getAccountModel,
  type ClaudeAccountModel,
  type ClaudeAccountSelection,
  claudeUsagePressure,
} from './claude-account-selection';
import { ClaudeProbeCache } from './claude-probe-cache';

const CACHE_TTL_MS = 30_000;

export interface ClaudeAccountRow {
  id: string;
  label: string;
  enabled: boolean;
  configDir: string | null;
  identityKey: string;
}

type ClaudePlanUsageReading = Pick<ProviderPlanUsage, 'status' | 'windows'>;
type ClaudeProbePorts = {
  readUsage(context: ClaudeRuntimeContext): Promise<ClaudePlanUsageReading>;
  readModels(context: ClaudeRuntimeContext): Promise<readonly ClaudeAccountModel[]>;
  supportsEffort?: (
    context: ClaudeRuntimeContext,
    model: string,
    effort: string
  ) => Promise<boolean>;
};

type ClaudeAccountDependencies = {
  list(): Promise<ClaudeAccountRow[]>;
  get(id: string): Promise<ClaudeAccountRow | null>;
  register(input: {
    label: string;
    configDir: string;
    identityKey: string;
  }): Promise<ClaudeAccountRow>;
  update(id: string, input: { label?: string; enabled?: boolean }): Promise<ClaudeAccountRow>;
  getNativeConfigDir(): string;
  getChildProcessEnv(): NodeJS.ProcessEnv;
  canonicalize(path: string): Promise<string>;
  readIdentity(context: ClaudeRuntimeContext, workingDir?: string): Promise<ClaudeAuthStatus>;
};

type AutoObservation =
  | {
      state: 'usable';
      candidate: AccountCandidate;
      context: ClaudeRuntimeContext;
    }
  | { state: 'signed-out' | 'unsupported' | 'exhausted' | 'error' | 'unlinked' };

function usageReading(
  status: ProviderPlanUsage['status'],
  windows: ProviderPlanUsage['windows'] = []
): ProviderPlanUsage {
  return {
    provider: 'CLAUDE',
    status,
    windows,
    updatedAt: new Date().toISOString(),
    ...(status === 'error' ? { message: 'Could not refresh plan limits.' } : {}),
  };
}

function accountError(message: string): ApplicationError {
  return new ApplicationError('PRECONDITION_FAILED', message);
}

function autoError(observations: AutoObservation[]): ApplicationError {
  const states = observations.map((observation) => observation.state);
  if (states.includes('error')) {
    return accountError(
      'Could not verify available Claude accounts. Refresh their status and retry.'
    );
  }
  if (states.includes('exhausted')) {
    return accountError('All eligible Claude accounts have reached a plan limit.');
  }
  if (states.includes('unlinked')) {
    return accountError(
      'Link an enabled Claude account to its local Claude Code profile to continue.'
    );
  }
  if (states.includes('unsupported')) {
    return accountError('No enabled Claude account supports the requested model or effort.');
  }
  return accountError('No enabled Claude account is signed in to a verified subscription.');
}

export class ClaudeAccountService {
  private readonly usage = new ClaudeProbeCache<ProviderPlanUsage>(CACHE_TTL_MS);
  private readonly catalogs = new ClaudeProbeCache<readonly ClaudeAccountModel[]>(CACHE_TTL_MS);
  private readonly identity = new ClaudeProbeCache<ClaudeAuthStatus>(0);
  private readonly effort = new Map<string, ClaudeProbeCache<boolean>>();
  private readonly limitProbe = createConcurrencyLimit(4);
  private readonly reservations = new Map<string, number>();
  private readonly recency = new Map<string, number>();
  private lastAssignment = 0;
  private nativeIdentityKey: string | null = null;
  private probes?: ClaudeProbePorts;

  constructor(private readonly dependencies: ClaudeAccountDependencies) {}

  configureProbes(probes: ClaudeProbePorts): void {
    this.probes = probes;
  }

  private nativeContext(): ClaudeRuntimeContext {
    return {
      accountId: null,
      configDir: this.dependencies.getNativeConfigDir(),
      env: this.dependencies.getChildProcessEnv(),
    };
  }

  private managedContext(accountId: string, configDir: string): ClaudeRuntimeContext {
    return {
      accountId,
      configDir,
      env: scopedClaudeEnvironment(this.dependencies.getChildProcessEnv(), configDir),
    };
  }

  private profileKey(context: ClaudeRuntimeContext): string {
    return context.accountId ?? NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID;
  }

  private async readIdentity(
    context: ClaudeRuntimeContext,
    workingDir?: string
  ): Promise<ClaudeAuthStatus> {
    const key = JSON.stringify([this.profileKey(context), context.configDir, workingDir]);
    const status = await this.identity.read(key, () =>
      this.limitProbe(() => this.dependencies.readIdentity(context, workingDir))
    );
    if (context.accountId === null) {
      const identityKey = subscriptionIdentity(status);
      if (identityKey !== this.nativeIdentityKey) {
        this.nativeIdentityKey = identityKey;
        this.invalidateProbes(NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID);
      }
    }
    return status;
  }

  private readUsage(context: ClaudeRuntimeContext): Promise<ProviderPlanUsage> {
    return this.usage.read(
      this.profileKey(context),
      async () => {
        try {
          const reading = await this.limitProbe(() => this.probes?.readUsage(context));
          return reading
            ? usageReading(reading.status, reading.windows)
            : usageReading('unavailable');
        } catch {
          return usageReading('error');
        }
      },
      (reading) =>
        reading.windows.every(
          (window) => window.resetsAt === null || window.resetsAt * 1000 > Date.now()
        )
    );
  }

  private readModels(context: ClaudeRuntimeContext): Promise<readonly ClaudeAccountModel[]> {
    return this.catalogs.read(this.profileKey(context), () =>
      this.limitProbe(async () => {
        if (!this.probes) {
          throw accountError('Claude account model discovery is unavailable.');
        }
        return this.probes.readModels(context);
      })
    );
  }

  private supportsEffort(
    context: ClaudeRuntimeContext,
    model: ClaudeAccountModel,
    effort: string | null | undefined
  ): boolean | Promise<boolean> {
    if (!effort || effort === 'default') {
      return true;
    }
    const probe = this.probes?.supportsEffort;
    if (!probe) {
      return model.reasoningEfforts?.includes(effort) ?? false;
    }
    const profile = this.profileKey(context);
    let efforts = this.effort.get(profile);
    if (!efforts) {
      efforts = new ClaudeProbeCache<boolean>(CACHE_TTL_MS);
      this.effort.set(profile, efforts);
    }
    return efforts.read(JSON.stringify([model.id, effort]), () =>
      this.limitProbe(() => probe(context, model.id, effort))
    );
  }

  private async resolveLaunchModel(
    context: ClaudeRuntimeContext,
    selection: ClaudeAccountSelection
  ) {
    const model = getAccountModel(await this.readModels(context), selection.model);
    return model && (await this.supportsEffort(context, model, selection.reasoningEffort))
      ? model
      : undefined;
  }

  private invalidateProbes(id: string) {
    this.usage.invalidate(id);
    this.catalogs.invalidate(id);
    this.effort.delete(id);
  }

  private async getRow(id: string): Promise<ClaudeAccountRow> {
    const row = await this.dependencies.get(id);
    if (!row) {
      throw new ApplicationError('NOT_FOUND', 'Claude account not found.');
    }
    return row;
  }

  private async configuredProfile(row: ClaudeAccountRow): Promise<ClaudeRuntimeContext> {
    if (!row.configDir) {
      throw accountError('Link this Claude account to a local Claude Code profile to continue.');
    }
    const configDir = await this.dependencies.canonicalize(row.configDir);
    if (configDir !== row.configDir) {
      throw accountError('The Claude profile directory changed. Restore the registered directory.');
    }
    return this.managedContext(row.id, configDir);
  }

  private async verifiedProfile(row: ClaudeAccountRow, workingDir?: string) {
    const context = await this.configuredProfile(row);
    const status = await this.readIdentity(context, workingDir);
    if (!matchesClaudeProfileDirectories(status, context.configDir) || !status.loggedIn) {
      this.invalidateProbes(row.id);
      throw accountError('Sign in to the registered Claude Code profile to continue.');
    }
    if (subscriptionIdentity(status) !== row.identityKey) {
      this.invalidateProbes(row.id);
      throw accountError(
        'The Claude profile identity changed. Sign in with the registered account.'
      );
    }
    return { context: { ...context, email: status.email ?? null }, status };
  }

  async getRuntimeContext(
    accountId?: string | null,
    workingDir?: string
  ): Promise<ClaudeRuntimeContext> {
    if (!accountId || accountId === NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID) {
      return this.nativeContext();
    }
    return (await this.verifiedProfile(await this.getRow(accountId), workingDir)).context;
  }

  async getHistoryContext(accountId?: string | null): Promise<ClaudeRuntimeContext> {
    if (!accountId || accountId === NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID) {
      return this.nativeContext();
    }
    return this.configuredProfile(await this.getRow(accountId));
  }

  private async summary(row: ClaudeAccountRow | null): Promise<ClaudeAccountSummary> {
    const observed = await (
      row
        ? this.verifiedProfile(row)
        : (async () => {
            const context = this.nativeContext();
            return { context, status: await this.readIdentity(context) };
          })()
    ).catch(() => null);
    const authenticated = observed?.status.loggedIn ?? false;
    return {
      id: row?.id ?? NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID,
      label: row?.label ?? 'Native default',
      kind: row ? 'MANAGED' : 'NATIVE_DEFAULT',
      enabled: row?.enabled ?? false,
      authenticated,
      email: observed?.status.email ?? null,
      usage:
        authenticated && observed
          ? await this.readUsage(observed.context)
          : usageReading('unavailable'),
    };
  }

  async getEnabledProfileIds(): Promise<string[]> {
    const rows = await this.dependencies.list();
    return rows.filter((row) => row.enabled && row.configDir !== null).map((row) => row.id);
  }

  async getAccounts(): Promise<ClaudeAccountSummary[]> {
    const rows = await this.dependencies.list();
    return Promise.all([null, ...rows].map((row) => this.summary(row)));
  }

  async registerAccount(input: {
    label: string;
    configDir: string;
  }): Promise<ClaudeAccountSummary> {
    const configDir = await this.dependencies.canonicalize(input.configDir);
    const native = this.nativeContext();
    const nativeDir = await this.dependencies.canonicalize(native.configDir).catch(() => null);
    if (configDir === nativeDir) {
      throw new ApplicationError(
        'CONFLICT',
        'The Claude Code default directory is already available.'
      );
    }
    const [status, nativeStatus] = await Promise.all([
      this.readIdentity(this.managedContext('registration', configDir)),
      this.readIdentity(native),
    ]);
    const identityKey = subscriptionIdentity(status);
    if (!identityKey || !matchesClaudeProfileDirectories(status, configDir)) {
      throw accountError('Sign in to this directory with a Claude subscription using Claude Code.');
    }
    if (subscriptionIdentity(nativeStatus) === identityKey) {
      throw new ApplicationError('CONFLICT', 'This Claude account is already the Native default.');
    }
    const row = await this.dependencies.register({ label: input.label, configDir, identityKey });
    this.invalidateProbes(row.id);
    return this.summary(row);
  }

  async updateAccount(id: string, input: { label?: string; enabled?: boolean }) {
    if (id === NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID) {
      throw new ApplicationError('INVALID_INPUT', 'Edit Native default directly in Claude Code.');
    }
    await this.getRow(id);
    return this.summary(await this.dependencies.update(id, input));
  }

  async refreshAccount(id: string): Promise<ClaudeAccountSummary> {
    this.invalidateProbes(id);
    return this.summary(id === NATIVE_DEFAULT_CLAUDE_ACCOUNT_ID ? null : await this.getRow(id));
  }

  async getUsage(accountId?: string): Promise<ProviderPlanUsage> {
    return structuredClone(await this.readUsage(await this.getRuntimeContext(accountId)));
  }

  private async candidate(
    row: ClaudeAccountRow,
    selection: ClaudeAccountSelection,
    includeExhausted: boolean
  ): Promise<AutoObservation> {
    try {
      if (!row.configDir) {
        return { state: 'unlinked' };
      }
      const context = await this.configuredProfile(row);
      const status = await this.readIdentity(context);
      if (!status.loggedIn) {
        this.invalidateProbes(this.profileKey(context));
        return { state: 'signed-out' };
      }
      const identityKey = subscriptionIdentity(status);
      if (
        identityKey !== row.identityKey ||
        !matchesClaudeProfileDirectories(status, context.configDir)
      ) {
        this.invalidateProbes(this.profileKey(context));
        return { state: 'error' };
      }
      const model = await this.resolveLaunchModel(context, selection);
      if (!model) {
        return { state: 'unsupported' };
      }
      const pressure = claudeUsagePressure(await this.readUsage(context), model.model ?? model.id);
      if (!includeExhausted && pressure === 100) {
        return { state: 'exhausted' };
      }
      return {
        state: 'usable',
        context,
        candidate: { id: this.profileKey(context), pressure },
      };
    } catch {
      return { state: 'error' };
    }
  }

  private async choose<T>(
    selection: ClaudeAccountSelection,
    includeExhausted: boolean,
    handleContext: (context: ClaudeRuntimeContext) => T | Promise<T>
  ): Promise<T> {
    if (selection.accountId) {
      const context = await this.getRuntimeContext(selection.accountId);
      if (context.accountId && (selection.model || selection.reasoningEffort)) {
        const supported = await this.resolveLaunchModel(context, selection).catch(() => {
          throw accountError(
            'Could not verify model availability for the selected Claude account.'
          );
        });
        if (!supported) {
          throw accountError(
            'The selected Claude account does not support the requested model or effort.'
          );
        }
      }
      return handleContext(context);
    }
    const rows = (await this.dependencies.list()).filter((row) => row.enabled);
    if (!rows.length) {
      return handleContext(this.nativeContext());
    }
    const observations = await Promise.all(
      rows.map((row) => this.candidate(row, selection, includeExhausted))
    );
    const currentRows = await this.dependencies.list();
    const currentlyEnabled = new Set(currentRows.filter((row) => row.enabled).map((row) => row.id));
    if (!currentlyEnabled.size) {
      return handleContext(this.nativeContext());
    }
    const usable = observations
      .filter((observation) => observation.state === 'usable')
      .filter(({ candidate }) => currentlyEnabled.has(candidate.id));
    const preferred = preferredAccountId(
      usable.map((observation) => observation.candidate),
      (id) => this.reservations.get(id) ?? 0,
      (id) => this.recency.get(id) ?? 0
    );
    const chosen = usable.find(({ candidate }) => candidate.id === preferred);
    if (!chosen) {
      throw autoError(observations);
    }
    return handleContext(chosen.context);
  }

  getPreviewRuntimeContext(selection: ClaudeAccountSelection = {}): Promise<ClaudeRuntimeContext> {
    return this.choose(selection, true, (context) => context);
  }

  validateLaunch(selection: ClaudeAccountSelection): Promise<void> {
    return this.choose(selection, false, () => undefined);
  }

  withAccountReservation<T>(
    selection: ClaudeAccountSelection,
    run: (id: string | null) => Promise<T>
  ): Promise<T> {
    return this.choose(selection, false, (context) => this.reserve(context, run));
  }

  private async reserve<T>(
    context: ClaudeRuntimeContext,
    run: (id: string | null) => Promise<T>
  ): Promise<T> {
    const key = this.profileKey(context);
    this.reservations.set(key, (this.reservations.get(key) ?? 0) + 1);
    this.recency.set(key, ++this.lastAssignment);
    try {
      return await run(context.accountId);
    } finally {
      const remaining = (this.reservations.get(key) ?? 1) - 1;
      if (remaining) {
        this.reservations.set(key, remaining);
      } else {
        this.reservations.delete(key);
      }
    }
  }
}
