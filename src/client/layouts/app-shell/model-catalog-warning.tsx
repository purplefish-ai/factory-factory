import { Link } from 'react-router';
import { StatusCallout } from '@/client/components/status-callout';
import { POLL_INTERVAL_MS } from '@/client/data/query-options';
import { useProviderOptions, useUserSettings } from '@/client/data/user-settings-queries';
import { resolveClaudeModelAlias } from '@/shared/acp-protocol/model-selection';
import type { ChatModelOption, ChatProvider } from '@/shared/chat-capabilities';

interface MissingModel {
  provider: ChatProvider;
  model: string;
}

interface ModelDefaults {
  defaultClaudeModel: string;
  defaultCodexModel: string;
}

type ModelCatalog = Record<ChatProvider, { source: 'cli' | 'fallback'; models: ChatModelOption[] }>;

function isMissingModel(
  provider: ChatProvider,
  model: string,
  catalog: ModelCatalog[ChatProvider]
) {
  if (catalog.source !== 'cli' || !model) {
    return false;
  }
  if (provider === 'CODEX' && model === 'default') {
    return false;
  }
  if (provider === 'CLAUDE' && resolveClaudeModelAlias(model, catalog.models)) {
    return false;
  }
  return !catalog.models.some((option) => option.value === model);
}

function getMissingModels(settings: ModelDefaults | undefined, catalog: ModelCatalog | undefined) {
  if (!(settings && catalog)) {
    return [];
  }
  const models: MissingModel[] = [
    { provider: 'CLAUDE', model: settings.defaultClaudeModel },
    { provider: 'CODEX', model: settings.defaultCodexModel },
  ];
  return models.filter(({ provider, model }) => isMissingModel(provider, model, catalog[provider]));
}

export function ModelCatalogWarningContent({ models }: { models: MissingModel[] }) {
  if (models.length === 0) {
    return null;
  }
  return (
    <StatusCallout
      role="alert"
      tone="warning"
      variant="strip"
      size="sm"
      align="start"
      className="shrink-0 py-2 sm:px-4"
    >
      <div className="space-y-1">
        {models.map(({ provider, model }) => (
          <p key={provider} className="[overflow-wrap:anywhere]">
            Your default {provider === 'CLAUDE' ? 'Claude' : 'Codex'} model{' '}
            <span className="font-medium">{model}</span> is not in the current model catalog.
          </p>
        ))}
        <p>
          New conversations may fail to start.{' '}
          <Link to="/admin" className="font-medium underline underline-offset-2 hover:no-underline">
            Review chat defaults
          </Link>
        </p>
      </div>
    </StatusCallout>
  );
}

/** Surface stale defaults across the app without changing the user's saved selection. */
export function ModelCatalogWarning() {
  const { data: settings } = useUserSettings();
  const { data: catalog } = useProviderOptions(undefined, {
    refetchOnWindowFocus: true,
    // Live discovery starts provider processes; poll only while there is a warning to resolve.
    refetchInterval: (query) =>
      getMissingModels(settings, query.state.data).length > 0 ? POLL_INTERVAL_MS.external : false,
  });
  return <ModelCatalogWarningContent models={getMissingModels(settings, catalog)} />;
}
