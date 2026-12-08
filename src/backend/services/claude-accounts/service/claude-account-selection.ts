import { resolveClaudeModelAlias } from '@/shared/acp-protocol/model-selection';
import type { ProviderPlanUsage } from '@/shared/provider-usage';

export interface ClaudeAccountModel {
  id: string;
  model?: string;
  reasoningEfforts?: readonly string[];
  isDefault?: boolean;
}

export interface ClaudeAccountSelection {
  accountId?: string;
  model?: string;
  reasoningEffort?: string | null;
}

export function getAccountModel(models: readonly ClaudeAccountModel[], model?: string) {
  if (!model || model === 'default') {
    return models.find((option) => option.isDefault) ?? models[0];
  }
  const exact = models.find((option) => option.id === model || option.model === model);
  if (exact) {
    return exact;
  }
  const alias = resolveClaudeModelAlias(
    model,
    models.map(({ id, model: label }) => ({ value: id, label: label ?? id }))
  );
  return models.find(({ id }) => id === alias?.value);
}

export function claudeUsagePressure(
  usage: ProviderPlanUsage,
  model: string | undefined,
  now = Date.now()
): number {
  const modelParts = new Set(model?.toLowerCase().match(/[a-z0-9]+/g) ?? []);
  const liveWindows = usage.windows.filter((window) => {
    if (window.resetsAt !== null && window.resetsAt * 1000 <= now) {
      return false;
    }
    switch (window.id) {
      case 'five_hour':
      case 'seven_day':
        return true;
      case 'seven_day_opus':
        return modelParts.has('opus');
      case 'seven_day_sonnet':
        return modelParts.has('sonnet');
      default: {
        if (!window.id.startsWith('model_')) {
          return false;
        }
        const scope = window.label
          .replace(/^Weekly · /, '')
          .toLowerCase()
          .match(/[a-z0-9]+/g);
        return scope?.every((part) => modelParts.has(part)) ?? false;
      }
    }
  });
  return liveWindows.length ? Math.max(...liveWindows.map((window) => window.usedPercent)) : 101;
}
