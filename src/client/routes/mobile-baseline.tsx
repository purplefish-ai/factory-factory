import { GitBranchIcon } from '@phosphor-icons/react/dist/csr/GitBranch';
import { ListIcon } from '@phosphor-icons/react/dist/csr/List';
import { PlusIcon } from '@phosphor-icons/react/dist/csr/Plus';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';
import { PageShell } from '@/client/components/page-shell';
import { ChatInput } from '@/client/features/chat';
import { TestRunReviewCard } from '@/client/features/chat/agent-activity/message-renderers/test-run-review-card';
import { ProjectRepoForm } from '@/client/features/project/project-repo-form';
import { type PRDetailTab, PRDetailPanel } from '@/client/features/reviews/pr-detail-panel';
import { PRInboxItem } from '@/client/features/reviews/pr-inbox-item';
import { SettingsTabsList } from '@/client/features/settings';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Toaster } from '@/components/ui/sonner';
import { Switch } from '@/components/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { TooltipProvider } from '@/components/ui/tooltip';
import type { ChatSettings, TokenStats } from '@/lib/chat-protocol';
import type { TestRunReview } from '@/shared/acp-protocol/protocol/widget-surface';
import type { ChatBarCapabilities } from '@/shared/chat-capabilities';
import type { PRWithFullDetails } from '@/shared/github-types';
import { HoverActionsFixture } from './hover-actions-fixture';
import { MobileAgentsFixture } from './mobile-agents-fixture';
import { WorkspaceHeaderFixture } from './workspace-header-fixture';
import { WorkspaceToolsFixture } from './workspace-tools-fixture';

const mobileBaselinePRs: PRWithFullDetails[] = [
  {
    number: 101,
    title: 'Fix mobile workspace sheet interactions',
    url: 'https://github.com/example/repo/pull/101',
    author: { login: 'alice' },
    repository: { name: 'repo', nameWithOwner: 'example/repo' },
    createdAt: '2026-01-10T12:00:00.000Z',
    updatedAt: '2026-01-10T13:00:00.000Z',
    isDraft: false,
    state: 'OPEN',
    reviewDecision: 'REVIEW_REQUIRED',
    statusCheckRollup: null,
    reviews: [
      {
        id: 'r-1',
        author: { login: 'reviewer' },
        state: 'COMMENTED',
        submittedAt: '2026-01-10T13:15:00.000Z',
      },
    ],
    comments: [
      {
        id: 'c-1',
        author: { login: 'reviewer' },
        body: 'Please validate on iPhone SE and Pixel widths.',
        createdAt: '2026-01-10T13:20:00.000Z',
        updatedAt: '2026-01-10T13:20:00.000Z',
        url: 'https://github.com/example/repo/pull/101#discussion_r1',
      },
    ],
    labels: [{ name: 'mobile', color: '1d76db' }],
    additions: 42,
    deletions: 12,
    changedFiles: 7,
    headRefName: 'feature/mobile-layout',
    baseRefName: 'main',
    mergeStateStatus: 'CLEAN',
  },
  {
    number: 102,
    title: 'Improve chat input responsive controls',
    url: 'https://github.com/example/repo/pull/102',
    author: { login: 'bob' },
    repository: { name: 'repo', nameWithOwner: 'example/repo' },
    createdAt: '2026-01-11T08:00:00.000Z',
    updatedAt: '2026-01-11T09:00:00.000Z',
    isDraft: false,
    state: 'OPEN',
    reviewDecision: 'CHANGES_REQUESTED',
    statusCheckRollup: null,
    reviews: [],
    comments: [],
    labels: [{ name: 'ux', color: '0e8a16' }],
    additions: 28,
    deletions: 9,
    changedFiles: 4,
    headRefName: 'feature/chat-mobile',
    baseRefName: 'main',
    mergeStateStatus: 'BLOCKED',
  },
];

const mobileBaselineCapabilities: ChatBarCapabilities = {
  provider: 'CLAUDE',
  model: {
    enabled: true,
    selected: 'sonnet',
    options: [
      { value: 'sonnet', label: 'Sonnet' },
      { value: 'opus', label: 'Opus' },
    ],
  },
  reasoning: {
    enabled: true,
    selected: 'medium',
    options: [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' },
    ],
  },
  thinking: { enabled: true, defaultBudget: 10_000 },
  planMode: { enabled: true },
  attachments: { enabled: true, kinds: ['image', 'text'] },
  slashCommands: { enabled: true },
  usageStats: { enabled: true, contextWindow: true },
  rewind: { enabled: true },
};

const baselineTokenStats: TokenStats = {
  inputTokens: 5400,
  outputTokens: 1200,
  cacheReadInputTokens: 320,
  cacheCreationInputTokens: 0,
  sessionCost: { amount: 0.041, currency: 'USD' },
  totalDurationMs: 2200,
  totalDurationApiMs: 1800,
  turnCount: 6,
  webSearchRequests: 0,
  contextWindow: 200_000,
  contextUsedTokens: 6600,
  maxOutputTokens: 8192,
  serviceTier: 'default',
};

const noop = () => undefined;

/** The route mounts outside Root, so it supplies the app's root tooltip provider itself. */
export default function MobileBaselinePage() {
  return (
    <TooltipProvider delayDuration={0}>
      <MobileBaselineSurface />
    </TooltipProvider>
  );
}

const choiceControlsTestRun: TestRunReview = {
  id: 'root',
  component: 'TestRunReview',
  title: 'Fixture test results',
  command: 'pnpm test',
  durationMs: 4000,
  suites: [
    {
      id: 'replay',
      name: 'Transcript replay',
      passed: 3,
      failed: 1,
      durationMs: 4000,
      failure: { test: 'restores a streamed message', detail: 'Found two rows.' },
    },
  ],
};

function ChoiceControlsFixture() {
  return (
    <div className="space-y-4 p-3">
      <div className="flex items-center gap-2">
        <Switch id="fixture-switch" />
        <Label htmlFor="fixture-switch">Default switch</Label>
      </div>
      <div className="flex items-center gap-2">
        <Switch id="fixture-small-switch" size="sm" defaultChecked />
        <Label htmlFor="fixture-small-switch">Small switch</Label>
      </div>
      <div className="flex items-center gap-2">
        <Checkbox id="fixture-checkbox" />
        <Label htmlFor="fixture-checkbox">Checkbox</Label>
      </div>
      <RadioGroup defaultValue="first" aria-label="Radio options">
        <div className="flex items-center gap-2">
          <RadioGroupItem id="fixture-radio" value="first" />
          <Label htmlFor="fixture-radio">Radio</Label>
        </div>
      </RadioGroup>
      <Tabs defaultValue="info">
        <TabsList className="h-8" aria-label="Compact tabs">
          <TabsTrigger value="info">Info</TabsTrigger>
          <TabsTrigger value="diff">Diff</TabsTrigger>
        </TabsList>
      </Tabs>
      <Button type="button" onClick={() => toast.error('Fixture failure')}>
        Show error toast
      </Button>
      <Toaster />
      <TestRunReviewCard report={choiceControlsTestRun} onDraftFollowup={() => undefined} />
    </div>
  );
}

function MobileBaselineSurface() {
  const [searchParams] = useSearchParams();
  if (searchParams.get('surface') === 'tools') {
    return <WorkspaceToolsFixture />;
  }
  if (searchParams.get('surface') === 'settings') {
    return (
      <div className="h-full overflow-y-auto">
        <div className="space-y-6 p-3 md:p-6">
          <SettingsTabsList />
          <p>Choose a settings section.</p>
        </div>
      </div>
    );
  }
  if (searchParams.get('surface') === 'choice-controls') {
    return <ChoiceControlsFixture />;
  }
  if (searchParams.get('surface') === 'hover-actions') {
    return <HoverActionsFixture />;
  }
  if (searchParams.get('surface') === 'header') {
    return <WorkspaceHeaderFixture />;
  }
  return searchParams.get('surface') === 'agents' ? (
    <MobileAgentsFixture />
  ) : (
    <GeneralMobileBaselinePage />
  );
}

function GeneralMobileBaselinePage() {
  const [searchParams] = useSearchParams();
  const [statusFilter, setStatusFilter] = useState('all');
  const [repoPath, setRepoPath] = useState('/Users/example/repos/mobile-app');
  const [startupScript, setStartupScript] = useState('pnpm install && pnpm dev');
  const [scriptType, setScriptType] = useState<'command' | 'path'>('command');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewTab, setReviewTab] = useState<PRDetailTab>('info');
  const [draft, setDraft] = useState('');
  const [running, setRunning] = useState(() => searchParams.get('running') === '1');
  const pendingMessageCount = searchParams.get('pendingSend') === '1' ? 1 : 0;
  const [sentCommands, setSentCommands] = useState<string[]>([]);
  const recordCommand = (command: string) => {
    setSentCommands((commands) => [...commands, command]);
  };
  const [chatSettings, setChatSettings] = useState<ChatSettings>({
    selectedModel: 'sonnet',
    reasoningEffort: 'medium',
    thinkingEnabled: false,
    planModeEnabled: false,
  });

  const selectedPR = mobileBaselinePRs[selectedIndex] ?? null;
  return (
    <PageShell
      title="Mobile Baseline"
      description="Playwright mobile regression surface"
      className="mx-auto max-w-3xl"
      actions={
        <>
          <Select value={statusFilter} onValueChange={setStatusFilter}>
            <SelectTrigger className="w-full sm:w-[150px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Statuses</SelectItem>
              <SelectItem value="waiting">Needs attention</SelectItem>
              <SelectItem value="working">Working</SelectItem>
              <SelectItem value="done">Done</SelectItem>
            </SelectContent>
          </Select>
          <Button variant="outline" size="sm" aria-label="List view">
            <ListIcon />
          </Button>
          <Button variant="outline" size="sm">
            <GitBranchIcon />
            Resume branch
          </Button>
          <Button size="sm">
            <PlusIcon />
            New workspace
          </Button>
        </>
      }
    >
      <div className="rounded-lg border bg-card p-3 md:p-4">
        <ProjectRepoForm
          error=""
          repoPath={repoPath}
          setRepoPath={setRepoPath}
          factoryConfigExists
          helperText="Path to a git repository on your local machine."
          scriptType={scriptType}
          setScriptType={setScriptType}
          startupScript={startupScript}
          setStartupScript={setStartupScript}
          idPrefix="mobile-baseline"
          onSubmit={(event) => {
            event.preventDefault();
          }}
          isSubmitting={false}
          submitLabel="Add project"
          submittingLabel="Adding…"
          footerActions={
            <Button variant="secondary" type="button">
              Cancel
            </Button>
          }
        />
      </div>

      <div className="rounded-lg border bg-card p-2">
        <div className="px-2 py-1.5 text-sm font-medium border-b">Reviews Demo</div>
        <div className="space-y-2 p-2">
          {mobileBaselinePRs.map((pr, index) => (
            <PRInboxItem
              key={`${pr.repository.nameWithOwner}#${pr.number}`}
              pr={pr}
              isSelected={selectedIndex === index}
              onSelect={() => {
                setSelectedIndex(index);
                setReviewTab('info');
                setReviewOpen(true);
              }}
            />
          ))}
        </div>

        <Sheet open={reviewOpen} onOpenChange={setReviewOpen}>
          <SheetContent side="bottom" className="h-[88dvh] w-full max-w-none p-0 pb-safe">
            <SheetHeader className="sr-only">
              <SheetTitle>Review details</SheetTitle>
              <SheetDescription>Mobile review request detail panel</SheetDescription>
            </SheetHeader>
            <PRDetailPanel
              pr={selectedPR}
              activeTab={reviewTab}
              onTabChange={setReviewTab}
              diff={`diff --git a/src/app.tsx b/src/app.tsx\nindex 111..222 100644\n--- a/src/app.tsx\n+++ b/src/app.tsx\n@@ -1,3 +1,4 @@\n import React from 'react';\n+import { useMemo } from 'react';\n export default function App() {\n   return <div>Hello</div>;\n }`}
              diffLoading={false}
              onRetryDiff={noop}
              onOpenGitHub={noop}
              onApprove={noop}
            />
          </SheetContent>
        </Sheet>
      </div>

      <div
        data-testid="mobile-chat-demo"
        data-sent-commands={JSON.stringify(sentCommands)}
        className="rounded-lg border bg-card p-2"
      >
        <div className="px-2 py-1.5 text-sm font-medium border-b">Chat Composer Demo</div>
        <div className="h-[60dvh] min-h-0 flex flex-col overflow-hidden">
          <div
            data-testid="mobile-chat-messages"
            className="flex-1 overflow-y-auto p-3 space-y-2 text-sm"
          >
            {Array.from({ length: 20 }, (_, i) => `msg-${i}`).map((id, index) => (
              <div key={id} className="rounded-md border bg-muted/40 px-3 py-2">
                Sample message {index + 1}
              </div>
            ))}
          </div>
          <div data-testid="mobile-chat-composer" className="z-20 border-t bg-background pb-safe">
            <ChatInput
              onSend={recordCommand}
              onCompact={() => recordCommand('/compact')}
              disabled={false}
              running={running}
              onStop={() => setRunning(false)}
              pendingMessageCount={pendingMessageCount}
              value={draft}
              onChange={setDraft}
              settings={chatSettings}
              capabilities={mobileBaselineCapabilities}
              onSettingsChange={(next) => {
                setChatSettings((prev) => ({ ...prev, ...next }));
              }}
              tokenStats={baselineTokenStats}
              slashCommands={[
                { name: '/plan', description: 'Draft a plan' },
                { name: '/review', description: 'Review recent changes' },
              ]}
              slashCommandsLoaded
              workspaceId="mobile-baseline-workspace"
            />
          </div>
        </div>
      </div>
    </PageShell>
  );
}
