import { ArrowSquareOutIcon } from '@phosphor-icons/react/dist/csr/ArrowSquareOut';
import type { QueryStateQuery } from '@/client/components/query-state';
import { SettingsSection } from '@/client/components/settings-section';
import { trpc } from '@/client/data/trpc';
import { Label } from '@/components/ui/label';
import { formatPortLabel, getFrontendPortLabel } from './app-info-presentation';

interface ServerInfo {
  environment: string;
  backendPort: number | null | undefined;
}

export function AppInfoView({
  query,
  frontendPort,
}: {
  query: QueryStateQuery<ServerInfo>;
  frontendPort: string;
}) {
  return (
    <SettingsSection
      title="App info"
      description="Repository and runtime details"
      query={query}
      errorTitle="Couldn't load app info"
    >
      {(serverInfo) => (
        <>
          <div className="space-y-2">
            <Label>Repository</Label>
            <a
              href="https://github.com/purplefish-ai/factory-factory"
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground transition-colors"
            >
              GitHub
              <ArrowSquareOutIcon className="size-3.5" />
            </a>
          </div>
          <div className="space-y-2">
            <Label>Environment</Label>
            <div className="text-sm text-muted-foreground">{serverInfo.environment}</div>
          </div>
          <div className="space-y-2">
            <Label>Ports</Label>
            <div className="space-y-1 text-sm text-muted-foreground">
              <div className="flex items-center justify-between">
                <span>Frontend</span>
                <code className="rounded-md bg-muted px-1.5 py-0.5">{frontendPort}</code>
              </div>
              <div className="flex items-center justify-between">
                <span>Backend</span>
                <code className="rounded-md bg-muted px-1.5 py-0.5">
                  {formatPortLabel(serverInfo.backendPort)}
                </code>
              </div>
            </div>
          </div>
        </>
      )}
    </SettingsSection>
  );
}

export function AppInfoSection() {
  const serverInfoQuery = trpc.admin.getServerInfo.useQuery();
  return (
    <AppInfoView query={serverInfoQuery} frontendPort={getFrontendPortLabel(window.location)} />
  );
}
