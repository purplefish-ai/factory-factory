import { agentSessionAccessor } from '@/backend/services/session/resources/agent-session.accessor';
import { promptTransaction } from '@/backend/services/session/resources/human-prompt.accessor';
import { acpRuntimeManager } from '@/backend/services/session/service/acp';
import {
  SessionLoadService,
  type SessionLoadDependencies,
} from '@/backend/services/session/service/chat/session-load.service';
import type { ProviderHistoryHydrationDomain } from '@/backend/services/session/service/data/session-provider-history-hydrator';
import { createSessionTranscriptHydrator } from '@/backend/services/session/service/data/session-question-response-history';
import { sessionBackgroundDeliveryService } from '@/backend/services/session/service/delivery/session-background-delivery.service';
import { hasHumanHold } from '@/backend/services/session/service/dispatch/human-attempt';
import { SessionDispatchService } from '@/backend/services/session/service/dispatch/session-dispatch.service';
import type { SessionDispatchStartOptions } from '@/backend/services/session/service/dispatch/session-dispatch.types';
import { projectSessionStartupOptions } from '@/backend/services/session/service/dispatch/session-startup-options';
import { eventSessionAuthority } from '@/backend/services/session/service/event-agent/event-session-authority';
import { slashCommandCacheService } from '@/backend/services/session/service/store/slash-command-cache.service';
import {
  acpEventProcessor,
  claudeModelCatalogService,
  codexModelCatalogService,
  providerUsageService,
  sessionConfigService,
  sessionLifecycleEventService,
  sessionLifecycleGate,
  sessionLifecycleService,
  sessionNotificationDeliveryService,
  sessionIdleActivity,
  sessionPermissionService,
  sessionPromptTurnCompletionService,
  sessionRetryService,
  sessionScope,
  sessionService,
} from './session-core-services';

export type { SessionPromptService } from './session-core-services';
export {
  acpEventProcessor,
  claudeModelCatalogService,
  codexModelCatalogService,
  providerUsageService,
  sessionConfigService,
  sessionIdleActivity,
  sessionLifecycleEventService,
  sessionLifecycleService,
  sessionNotificationDeliveryService,
  sessionPermissionService,
  sessionPromptTurnCompletionService,
  sessionRetryService,
  sessionService,
};

export const sessionDispatchService = new SessionDispatchService({
  hasHumanHold: (sessionId) => promptTransaction((tx) => hasHumanHold(tx, sessionId)),
  eventAuthority: eventSessionAuthority,
  runtimeManager: acpRuntimeManager,
  configService: sessionConfigService.mutations,
  promptService: sessionService,
  backgroundDelivery: sessionBackgroundDeliveryService,
});
sessionIdleActivity.configureDispatch((id) => sessionDispatchService.hasPendingWork(id));
const dispatchLifecycle = {
  gate: sessionLifecycleGate,
  notificationDelivery: sessionNotificationDeliveryService,
  startup: {
    getSessionClient: (sessionId: string) => sessionLifecycleService.getSessionClient(sessionId),
    getOrCreateSessionClient: (sessionId: string, options: SessionDispatchStartOptions) =>
      sessionLifecycleService.getOrCreateSessionClient(
        sessionId,
        projectSessionStartupOptions(options)
      ),
  },
};

sessionDispatchService.configureLifecycle(dispatchLifecycle);
sessionScope.register('dispatch', {
  completeStop: (id) => sessionDispatchService.resetDispatchState(id),
  forget: (id) => sessionDispatchService.forgetSession(id),
});
/** Resource adapters stay in the capsule; application composition supplies runtime capabilities. */
export function createSessionLoadService(
  ports: Omit<
    SessionLoadDependencies,
    'findSession' | 'hydrateProviderHistory' | 'getCachedCommands' | 'domain'
  > & { domain: SessionLoadDependencies['domain'] & ProviderHistoryHydrationDomain }
): SessionLoadService {
  return new SessionLoadService({
    ...ports,
    findSession: (sessionId) => agentSessionAccessor.findById(sessionId),
    hydrateProviderHistory: createSessionTranscriptHydrator(ports.domain),
    getCachedCommands: (provider) => slashCommandCacheService.getCachedCommands(provider),
  });
}
