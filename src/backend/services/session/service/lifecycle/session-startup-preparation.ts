import type { AgentSessionRecord } from '@/backend/services/session/resources/agent-session.accessor';
import type { AcpProcessHandle, PermissionPreset } from '@/backend/services/session/service/acp';
import { SessionStartupTargetError } from '@/backend/services/session/service/config/session-permission-policy';
import { restorePRResumeConfig } from '@/backend/services/session/service/config/session-pr-resume-config';
import type { SessionConfigService } from '@/backend/services/session/service/config/session.config.service';
import { captureSessionStartupIntent } from '@/backend/services/session/service/data/session-startup-intent';
import type { SessionRepository } from '@/backend/services/session/service/data/session.repository';
import { createResumeFailedError } from '@/backend/services/session/service/delivery/pr-delivery-failure';
import { pinEventExecution } from '@/backend/services/session/service/event-agent/event-session-startup';
import { ADVERSARIAL_REVIEW_WORKFLOW } from '@/shared/adversarial-review';
import type { EventAgentExecution } from '@/shared/event-agent-launch';
import type { GetOrCreateSessionClientOptions } from './session-startup-options';

export type SessionStartupPreparationOptions = {
  eventExecution?: EventAgentExecution;
  resumePolicy?: 'allow_fallback' | 'require_existing';
  attachProviderHistory?: GetOrCreateSessionClientOptions['attachProviderHistory'];
  model?: string;
  reasoningEffort?: string | null;
  planModeEnabled?: boolean;
  startupModePreset?: 'non_interactive' | 'plan';
  permissionPreset?: PermissionPreset;
};

type StartupConfig = Pick<
  SessionConfigService,
  | 'requireSavedStartupAccess'
  | 'applyStartupModel'
  | 'applyConfiguredReasoningEffort'
  | 'applyConfiguredPermissionPreset'
  | 'applyStartupModePreset'
  | 'applyStartupLaunchPlan'
  | 'persistAcpConfigSnapshot'
>;

/** Reconcile durable desired state after runtime handoff; consume none of it here. */
export async function prepareSessionStartup(
  sessionId: string,
  handle: AcpProcessHandle,
  options: SessionStartupPreparationOptions,
  deps: {
    repository: Pick<SessionRepository, 'getSessionById'>;
    config: StartupConfig;
    assertCurrent: () => void;
    checkCurrent(): Promise<void>;
    isRequestFailure(error: unknown): boolean;
  }
) {
  try {
    const record = await deps.repository.getSessionById(sessionId);
    deps.assertCurrent();
    const current = requireCurrentStartupRecord(record, handle);
    const session = pinEventExecution(current, options.eventExecution);
    const desired = captureSessionStartupIntent(session);
    if (!options.attachProviderHistory) {
      await deps.config.applyStartupModel(sessionId, handle, options.model ?? session.model);
      await deps.checkCurrent();
    }
    if (options.resumePolicy === 'require_existing') {
      deps.config.requireSavedStartupAccess(handle, session.providerMetadata);
      await restorePRResumeConfig(session, handle, deps.assertCurrent);
    } else if (!options.attachProviderHistory) {
      await deps.config.applyConfiguredReasoningEffort(sessionId, handle, {
        persistSnapshot: false,
        emitUpdates: false,
        session,
        reasoningEffort: options.reasoningEffort,
      });
    }
    await deps.checkCurrent();
    const reviewer = session.workflow === ADVERSARIAL_REVIEW_WORKFLOW;
    if (options.resumePolicy !== 'require_existing' || reviewer) {
      await deps.config.applyConfiguredPermissionPreset(
        sessionId,
        session,
        handle,
        options.permissionPreset
      );
    }
    if (!(handle.provider === 'CLAUDE' && options.startupModePreset === 'non_interactive')) {
      await deps.config.applyStartupModePreset(
        sessionId,
        handle,
        options.startupModePreset,
        session.workflow,
        { persistSnapshot: deps.config.persistAcpConfigSnapshot.bind(deps.config) }
      );
    }
    await deps.config.applyStartupLaunchPlan(
      sessionId,
      session,
      handle,
      options.permissionPreset,
      options.planModeEnabled
    );
    if (reviewer) {
      await deps.config.applyConfiguredPermissionPreset(
        sessionId,
        session,
        handle,
        options.permissionPreset
      );
    }
    await deps.checkCurrent();
    const confirmedModel = handle.configOptions.find(
      (option) => option.category === 'model'
    )?.currentValue;
    return {
      ...desired,
      overrides: {
        reasoningEffort: options.reasoningEffort,
        planModeEnabled: options.planModeEnabled,
      },
      ...(typeof confirmedModel === 'string' ? { confirmedModel } : {}),
    };
  } catch (error) {
    try {
      deps.assertCurrent();
    } catch {
      throw error;
    }
    if (deps.isRequestFailure(error)) {
      throw error;
    }
    throw new SessionStartupTargetError(error);
  }
}

function requireCurrentStartupRecord(
  session: AgentSessionRecord | null,
  handle: AcpProcessHandle
): AgentSessionRecord {
  if (
    !session ||
    session.provider !== handle.provider ||
    (session.providerSessionId && session.providerSessionId !== handle.providerSessionId)
  ) {
    throw new Error('Session runtime changed during startup intent preparation');
  }
  return session;
}

export function assertExistingConversation(
  session: AgentSessionRecord,
  handle: AcpProcessHandle,
  cold: boolean
): void {
  if (
    !session.providerSessionId ||
    handle.provider !== session.provider ||
    handle.providerSessionId !== session.providerSessionId ||
    handle.sessionCreationOutcome.kind === 'resume_fallback' ||
    (cold && handle.sessionCreationOutcome.kind !== 'resumed')
  ) {
    throw createResumeFailedError();
  }
}
