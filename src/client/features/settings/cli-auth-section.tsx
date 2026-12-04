import { TerminalIcon } from '@phosphor-icons/react/dist/csr/Terminal';
import { useState } from 'react';
import { SettingsSection } from '@/client/components/settings-section';
import { OnboardingCliHealth, SetupTerminalModal } from '@/client/features/project';
import { useCLIHealthRefresh } from '@/client/hooks/use-cli-health-refresh';

export function CliAuthSection() {
  const [terminalOpen, setTerminalOpen] = useState(false);
  const { refresh } = useCLIHealthRefresh();

  const handleCloseTerminal = () => {
    setTerminalOpen(false);
    void refresh();
  };

  return (
    <SettingsSection
      title="CLI authentication"
      icon={<TerminalIcon className="w-5 h-5" />}
      description="Check and manage authentication for Claude, Codex, and GitHub CLI"
    >
      <OnboardingCliHealth onOpenTerminal={() => setTerminalOpen(true)} />
      <SetupTerminalModal open={terminalOpen} onClose={handleCloseTerminal} />
    </SettingsSection>
  );
}
