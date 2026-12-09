import type { ApplicationUpdateAdmission } from '@/backend/services/application-update-admission.service';
import type { AcpRuntimeManager } from '@/backend/services/session/service/acp';
import { withTimeout } from '@/backend/services/session/service/acp/acp-runtime-spawn';
import {
  setAcpSessionTitle,
  setInactiveAcpSessionTitle,
  supportsAcpSessionTitle,
} from '@/backend/services/session/service/acp/acp-session-title';
import { resolveSessionProviderAccount } from '@/backend/services/session/service/providers/session-provider-account';
import type { AgentSessionRecord } from '@/backend/services/session/types';
import type { SessionContextService } from './session-context.service';
import type { SessionLifecycleGate } from './session-lifecycle-gate';

type TitleSyncResult = 'synced' | 'unsupported' | 'skipped' | 'failed';

type Dependencies = {
  admission: Pick<ApplicationUpdateAdmission, 'run'>;
  context: Pick<SessionContextService, 'load'>;
  gate: Pick<SessionLifecycleGate, 'runStartup' | 'assertStartupAllowed'>;
  runtime: Pick<AcpRuntimeManager, 'getBrowseClient' | 'hasClientCreationOperation'>;
  resolveAccount?: typeof resolveSessionProviderAccount;
  setInactiveTitle?: typeof setInactiveAcpSessionTitle;
};

const TITLE_SYNC_TIMEOUT_MS = 15_000;

class TitleSyncSuperseded extends Error {}

/** Mirror already-saved names to the same provider conversation in write order. */
export class SessionTitleSynchronizer {
  private readonly pending = new Map<string, Promise<void>>();

  constructor(private readonly dependencies: Dependencies) {}

  synchronize(session: AgentSessionRecord): Promise<TitleSyncResult> {
    const { id, name, providerSessionId } = session;
    if (!name?.trim() || !providerSessionId) {
      return Promise.resolve('skipped');
    }

    const { admission, context, gate, runtime } = this.dependencies;
    const resolveAccount = this.dependencies.resolveAccount ?? resolveSessionProviderAccount;
    const setInactiveTitle = this.dependencies.setInactiveTitle ?? setInactiveAcpSessionTitle;
    const previous = this.pending.get(id);
    let expired = false;
    const attempt = gate.runStartup(id, async (lease): Promise<TitleSyncResult> => {
      await previous;
      if (expired) {
        return 'skipped';
      }
      return admission.run(async () => {
        const readCurrent = async () => {
          const current = await context.load(id);
          gate.assertStartupAllowed(lease);
          if (
            expired ||
            !current ||
            current.workspaceId !== session.workspaceId ||
            current.session.name !== name ||
            current.session.provider !== session.provider ||
            current.session.providerSessionId !== providerSessionId ||
            current.session.providerProjectPath !== session.providerProjectPath ||
            current.session.codexAccountId !== session.codexAccountId ||
            current.session.claudeAccountId !== session.claudeAccountId
          ) {
            throw new TitleSyncSuperseded();
          }
          return current;
        };

        const current = await readCurrent();
        const handle = runtime.getBrowseClient(id);
        const assertOwnership = () => {
          gate.assertStartupAllowed(lease);
          if (
            expired ||
            runtime.getBrowseClient(id) !== handle ||
            (!handle && runtime.hasClientCreationOperation(id))
          ) {
            throw new TitleSyncSuperseded();
          }
        };
        const assertCurrent = async () => {
          const latest = await readCurrent();
          if (latest.workingDir !== current.workingDir) {
            throw new TitleSyncSuperseded();
          }
          assertOwnership();
        };

        if (handle && !supportsAcpSessionTitle(handle.agentCapabilities)) {
          return 'unsupported';
        }
        const accounts = await resolveAccount(current.session, current.workingDir);
        await assertCurrent();
        assertOwnership();
        if (!handle) {
          return setInactiveTitle({
            ...accounts,
            provider: session.provider,
            providerSessionId,
            title: name,
            cwd: current.workingDir,
            assertCurrent,
            assertOwnership,
          });
        }

        const accountId =
          accounts.codexAccountContext?.accountId ??
          accounts.claudeAccountContext?.accountId ??
          null;
        if (
          handle.provider !== session.provider ||
          handle.providerSessionId !== providerSessionId ||
          handle.providerBinding?.accountId !== accountId ||
          handle.providerBinding.workingDir !== current.workingDir
        ) {
          return 'failed';
        }

        await setAcpSessionTitle(handle.connection, session.provider, providerSessionId, name);
        await assertCurrent();
        return 'synced';
      });
    });

    // A UI timeout does not end a sent write. Keep its place in the queue
    // until the adapter responds or disconnects so a late write cannot win.
    const drain = attempt.then(
      () => undefined,
      () => undefined
    );
    this.pending.set(id, drain);
    void drain.then(() => {
      if (this.pending.get(id) === drain) {
        this.pending.delete(id);
      }
    });

    return withTimeout({
      promise: attempt,
      timeoutMs: TITLE_SYNC_TIMEOUT_MS,
      description: 'session title sync',
    })
      .catch((error: unknown) =>
        error instanceof TitleSyncSuperseded ? ('skipped' as const) : ('failed' as const)
      )
      .finally(() => {
        expired = true;
      });
  }
}
