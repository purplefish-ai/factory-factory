import { ClockIcon } from '@phosphor-icons/react/dist/csr/Clock';
import { LightningIcon } from '@phosphor-icons/react/dist/csr/Lightning';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { SlackLogoIcon } from '@phosphor-icons/react/dist/csr/SlackLogo';
import { useRef } from 'react';
import { Link } from 'react-router';
import { PageSectionTitle } from '@/client/components/page-shell';
import { trpc } from '@/client/data/trpc';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { AgentCreationKind } from './types';

const choices = [
  {
    kind: 'scheduled',
    label: 'Scheduled automation',
    description: 'Run recurring tasks. By default, the first run starts shortly after creation.',
    icon: ClockIcon,
  },
  {
    kind: 'event',
    label: 'Event-triggered automation',
    description:
      'Describe an event such as a GitHub issue label and review an agent’s proposal. Starts paused.',
    icon: LightningIcon,
  },
  {
    kind: 'slack-reaction',
    label: 'Slack reaction',
    description:
      'Start work when someone reacts with an emoji. Starts paused and requires Slack verification.',
    icon: SlackLogoIcon,
  },
] as const;

interface CreationProps {
  onCreate: (kind: AgentCreationKind) => void;
  disabled?: boolean;
}

function Choice({ label, description, icon: Icon }: (typeof choices)[number]) {
  return (
    <>
      <Icon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
      <span className="space-y-1">
        <span className="block font-medium">{label}</span>
        <span className="block font-normal text-muted-foreground">{description}</span>
      </span>
    </>
  );
}

export function FirstAutomation({ onCreate, disabled }: CreationProps) {
  const slack = trpc.slack.list.useQuery();
  const disconnected = slack.data?.every((item) => !(item.isEnabled && item.hasCredentials));
  return (
    <section className="mx-auto max-w-xl space-y-3 md:pt-6">
      <PageSectionTitle>Create your first automation</PageSectionTitle>
      <p className="text-sm text-muted-foreground">Choose how work should start.</p>
      {choices.map((choice) => (
        <Button
          key={choice.kind}
          variant="outline"
          disabled={disabled}
          aria-label={choice.label}
          aria-description={choice.description}
          className="h-auto w-full items-start justify-start gap-3 px-4 py-3 text-left whitespace-normal"
          onClick={() => onCreate(choice.kind)}
        >
          <Choice {...choice} />
        </Button>
      ))}
      <p role="status" aria-busy={slack.isPending} className="text-sm text-muted-foreground">
        {slack.isPending && 'Checking Slack connections…'}
        {slack.isError && 'Couldn’t check Slack connections. '}
        {(disconnected || slack.isError) && (
          <Link
            to="/admin/integrations"
            className="font-medium text-primary underline underline-offset-4"
          >
            {slack.isError ? 'Open integration settings' : 'Connect Slack'}
          </Link>
        )}
      </p>
    </section>
  );
}

export function CreateAgentMenu({ onCreate, disabled }: CreationProps) {
  const pendingCreation = useRef<AgentCreationKind | null>(null);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button size="sm" disabled={disabled}>
          <PlusIcon className="size-4" aria-hidden="true" />
          Create automation
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-80"
        onCloseAutoFocus={(event) => {
          const kind = pendingCreation.current;
          pendingCreation.current = null;
          if (kind) {
            // Let the new form own focus after the menu's focus scope has closed.
            event.preventDefault();
            onCreate(kind);
          }
        }}
      >
        {choices.map((choice) => (
          <DropdownMenuItem
            key={choice.kind}
            aria-label={choice.label}
            aria-description={choice.description}
            textValue={choice.label}
            className="items-start py-2"
            onSelect={() => {
              pendingCreation.current = choice.kind;
            }}
          >
            <Choice {...choice} />
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
