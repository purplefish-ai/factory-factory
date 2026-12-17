import type { AcpProcessHandle, AcpRuntimeManager } from '@/backend/services/session/service/acp';
import { isReasoningConfigOption } from '@/backend/services/session/service/acp/acp-config-option-identification';
import { getConfigOptionValues } from '@/backend/services/session/service/config/session-config-option-helpers';
import type { QueuedMessage } from '@/shared/acp-protocol';

type Settings = QueuedMessage['settings'];
export type PersistSettings = (
  id: string,
  at: number,
  settings: Partial<Settings>
) => Promise<void>;
export type AcceptedQueuedConfig = Pick<AcpProcessHandle, 'provider' | 'configOptions'>;
type ConfigOperation = () => Promise<AcceptedQueuedConfig | undefined> | Promise<void>;

/** Explicit edits supersede older queued intent, independently for each setting. */
export class SessionQueuedSettings {
  private readonly edits = new Map<
    string,
    {
      pendingCaptures: number;
      values: Map<keyof Settings, { requestedAt: number; settings: Partial<Settings> }>;
    }
  >();

  constructor(
    private readonly runtime: Pick<AcpRuntimeManager, 'getClient'>,
    private readonly enqueue: (
      sessionId: string,
      operation: () => Promise<void>
    ) => Promise<void> = (_sessionId, operation) => operation(),
    private readonly persist?: PersistSettings
  ) {}

  capture(
    sessionId: string,
    configId: string | undefined,
    operation: ConfigOperation
  ): () => Promise<void> {
    if (!configId) {
      return () =>
        this.enqueue(sessionId, async () => {
          await operation();
        });
    }
    return this.captureEdit(sessionId, operation, (handle) =>
      settingsForNativeOption(handle, configId)
    );
  }

  captureThinking(
    sessionId: string,
    maxTokens: number | null,
    operation: () => Promise<void>
  ): () => Promise<void> {
    return this.captureEdit(sessionId, operation, (handle) => {
      if (maxTokens === null) {
        return { thinkingEnabled: false };
      }
      const option = handle.configOptions.find(isReasoningConfigOption);
      if (!option || String(option.currentValue) !== String(maxTokens)) {
        return {};
      }
      const values = getConfigOptionValues(option);
      return values.length === 0 || values.includes(String(maxTokens))
        ? { thinkingEnabled: true }
        : {};
    });
  }

  private captureEdit(
    sessionId: string,
    operation: ConfigOperation,
    readSettings: (handle: AcceptedQueuedConfig) => Partial<Settings>
  ): () => Promise<void> {
    const requestedAt = Date.now();
    const handle = this.runtime.getClient(sessionId);
    const edits = this.edits.get(sessionId) ?? { pendingCaptures: 0, values: new Map() };
    edits.pendingCaptures += 1;
    this.edits.set(sessionId, edits);
    return async () => {
      try {
        await this.enqueue(sessionId, async () => {
          const accepted = await operation();
          if (
            this.edits.get(sessionId) !== edits ||
            (handle && this.runtime.getClient(sessionId) !== handle)
          ) {
            return;
          }
          const config = accepted ?? handle;
          if (!config) {
            return;
          }
          const settings = readSettings(config);
          if (!Object.keys(settings).length) {
            return;
          }
          // The provider already accepted the edit, even if saving it fails.
          for (const key of Object.keys(settings) as Array<keyof Settings>) {
            edits.values.set(key, { requestedAt, settings: { [key]: settings[key] } });
          }
          await this.persist?.(sessionId, requestedAt, settings);
        });
      } finally {
        edits.pendingCaptures -= 1;
        if (
          edits.pendingCaptures === 0 &&
          edits.values.size === 0 &&
          this.edits.get(sessionId) === edits
        ) {
          this.edits.delete(sessionId);
        }
      }
    };
  }

  release(sessionId: string): void {
    this.edits.delete(sessionId);
  }

  async configure(
    sessionId: string,
    message: Pick<QueuedMessage, 'timestamp' | 'settings'>,
    apply: {
      plan(): Promise<void>;
      model(model: string | undefined): Promise<unknown>;
      reasoning(effort: string): Promise<void>;
    }
  ): Promise<Settings> {
    const settings = this.resolve(sessionId, message);
    if (settings.planModeEnabled) {
      await apply.plan();
    }
    await apply.model(settings.selectedModel ?? undefined);
    if (typeof settings.reasoningEffort === 'string') {
      await apply.reasoning(settings.reasoningEffort);
    }
    return settings;
  }

  resolve(sessionId: string, message: Pick<QueuedMessage, 'timestamp' | 'settings'>): Settings {
    const requestedAfter = Date.parse(message.timestamp);
    const later = [...(this.edits.get(sessionId)?.values.values() ?? [])]
      .filter((edit) => edit.requestedAt >= requestedAfter)
      .map((edit) => edit.settings);
    return later.length === 0 ? message.settings : Object.assign({}, message.settings, ...later);
  }
}

function settingsForNativeOption(
  handle: AcceptedQueuedConfig,
  configId: string
): Partial<Settings> {
  const option = handle.configOptions.find(
    (entry) =>
      entry.id === configId ||
      entry.category === configId ||
      (configId === 'thought_level' && isReasoningConfigOption(entry))
  );
  if (!option) {
    return {};
  }
  const settings: Partial<Settings> = {};
  if (option.id === 'model' || option.category === 'model') {
    settings.selectedModel = String(option.currentValue);
    const reasoning = handle.configOptions.find(isReasoningConfigOption);
    if (reasoning) {
      settings.reasoningEffort = String(reasoning.currentValue);
    }
  } else if (isReasoningConfigOption(option)) {
    settings.reasoningEffort = String(option.currentValue);
  } else if (
    (handle.provider === 'CLAUDE' && (option.id === 'mode' || option.category === 'mode')) ||
    option.id === 'collaboration_mode' ||
    option.category === 'collaboration_mode'
  ) {
    settings.planModeEnabled = option.currentValue === 'plan';
  }
  return settings;
}
