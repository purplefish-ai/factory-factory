// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { getProjectAgentPath } from '@/client/lib/project-navigation';
import { agentProposalSchema } from '@/shared/agent-proposal';
import { AgentProposalEditor } from './agent-proposal-card';

const proposal = agentProposalSchema.parse({
  id: 'proposal-1',
  workspaceId: 'workspace-1',
  revision: 1,
  agentDefinitionId: null,
  sourceNames: { 'slack-1:C-feedback': '#customer-feedback' },
  specification: {
    name: 'Bug investigator',
    instructions: 'Investigate reports.',
    triggers: [
      {
        type: 'SLACK_MESSAGE',
        connectionId: 'slack-1',
        description: 'Feedback messages',
        filterInstructions: 'Include human and automated bug reports.',
        config: { version: 1, channelIds: ['C-feedback'] },
      },
    ],
  },
});
let root: Root;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(() => root.unmount());
  document.body.innerHTML = '';
});
// The settings disclosures are buttons too; these are the form's own actions.
const ACTION_BUTTONS = 'button:not([aria-expanded])';
function actionButton() {
  return document.querySelector<HTMLButtonElement>(ACTION_BUTTONS);
}
function edit(label: string, value: string) {
  const input = document.querySelector(`[aria-label="${label}"]`);
  if (!(input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement)) {
    throw new Error(`Missing ${label}`);
  }
  const prototype =
    input instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
  act(() => {
    Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

function choose(label: string, value: string) {
  const select = document.querySelector(`[aria-label="${label}"]`);
  if (!(select instanceof HTMLSelectElement)) {
    throw new Error(`Missing ${label}`);
  }
  act(() => {
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
async function submit() {
  await act(async () => {
    document
      .querySelector('form')
      ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
}

function reactionProposal() {
  const specification = {
    name: 'Slack triage',
    instructions: 'Use the repository for evidence.',
    slackReactionSettings: {
      version: 1,
      defaultReplyPolicy: 'THREAD',
      notifyOutcome: true,
      notifyQuestion: false,
    },
    triggers: [
      { id: 'rule-triage', emoji: 'mag', description: 'Triage', promptTemplate: 'Investigate.' },
      {
        id: 'rule-repro',
        emoji: 'test_tube',
        description: 'Reproduce',
        promptTemplate: 'Find a repro.',
      },
    ].map(({ id, emoji, description, promptTemplate }) => ({
      id,
      type: 'SLACK_REACTION',
      connectionId: 'slack-1',
      description,
      config: { version: 1, channelIds: ['C-feedback'], emoji, promptTemplate },
    })),
  };
  return agentProposalSchema.parse({ ...proposal, specification });
}

it('creates a paused Slack reaction proposal with channel settings shared across rules', async () => {
  const fixture = reactionProposal();
  const create = vi.fn().mockResolvedValue({ ...fixture, agentDefinitionId: 'agent-1' });
  await act(() =>
    root.render(
      createElement(AgentProposalEditor, {
        proposal: fixture,
        onCreate: create,
        projectSlug: 'factory feedback',
      })
    )
  );

  expect(document.body.textContent).toContain('#customer-feedback');
  expect(document.querySelector('[aria-label="Filter 1"]')).toBeNull();
  const forwardReplies = document.querySelector<HTMLInputElement>(
    '[id$="-slack-forward-thread-replies"]'
  );
  expect(forwardReplies).toMatchObject({ checked: false });
  const forwardingHelp = document.getElementById(
    forwardReplies?.getAttribute('aria-describedby') ?? ''
  );
  expect(forwardingHelp?.textContent).toContain(
    'reinstall it and reconnect the bot in Factory Factory'
  );
  await act(() => forwardReplies?.click());
  edit('Slack connection ID', 'slack-2');
  expect(document.querySelector<HTMLInputElement>('[aria-label="Slack channel ID"]')?.value).toBe(
    ''
  );
  await submit();
  expect(create).not.toHaveBeenCalled();
  edit('Slack channel ID', 'C-triage');
  edit('Instructions', '');
  edit('Prompt template 1', 'Find the failing boundary and report evidence.');
  edit('Allowed Slack user IDs 2', 'U-one, U-two');
  choose('Thread replies for rule 2', 'READ_ONLY');
  await submit();

  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      specification: expect.objectContaining({
        instructions: 'Use the matched Slack rule’s task prompt.',
        executionConfig: { version: 1 },
        slackReactionSettings: {
          version: 1,
          defaultReplyPolicy: 'THREAD',
          forwardThreadReplies: true,
          notifyOutcome: true,
          notifyQuestion: false,
        },
        triggers: [
          expect.objectContaining({
            id: 'rule-triage',
            connectionId: 'slack-2',
            isEnabled: false,
            config: expect.objectContaining({
              channelIds: ['C-triage'],
              emoji: 'mag',
              promptTemplate: 'Find the failing boundary and report evidence.',
              replyPolicy: 'INHERIT',
            }),
          }),
          expect.objectContaining({
            id: 'rule-repro',
            connectionId: 'slack-2',
            isEnabled: false,
            config: expect.objectContaining({
              channelIds: ['C-triage'],
              promptTemplate: 'Find a repro.',
              reactorIds: ['U-one', 'U-two'],
              replyPolicy: 'READ_ONLY',
            }),
          }),
        ],
      }),
    })
  );
  expect(document.body.textContent).toContain('enable it on the Automations page');
  expect(document.querySelector('a')?.getAttribute('href')).toBe(
    '/projects/factory%20feedback/agents/agent-1?kind=event'
  );
});

it('keeps incomplete rule edits visible and blocks duplicate emoji names before submitting', async () => {
  const create = vi.fn();
  await act(() =>
    root.render(
      createElement(AgentProposalEditor, { proposal: reactionProposal(), onCreate: create })
    )
  );
  edit('Emoji name 2', '');
  expect(document.querySelector<HTMLInputElement>('[aria-label="Emoji name 2"]')?.value).toBe('');
  edit('Emoji name 2', ':mag:');
  await submit();
  expect(create).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toMatch(/emoji/i);
});

it('creates with the user-edited instructions and filter, preserving event settings', async () => {
  const create = vi.fn().mockResolvedValue({ ...proposal, agentDefinitionId: 'agent-1' });
  await act(() => root.render(createElement(AgentProposalEditor, { proposal, onCreate: create })));
  expect(document.body.textContent).toContain('#customer-feedback');
  expect(
    [...document.querySelectorAll(ACTION_BUTTONS)].map((button) => button.textContent)
  ).toEqual(['Create paused automation']);
  edit('Instructions', 'Investigate using the dev database.');
  edit('Filter 1', 'Investigate uncertain cases too.');
  await submit();
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      revision: 1,
      proposalId: 'proposal-1',
      specification: expect.objectContaining({
        instructions: 'Investigate using the dev database.',
        triggers: [
          expect.objectContaining({
            filterInstructions: 'Investigate uncertain cases too.',
            config: expect.objectContaining({
              channelIds: ['C-feedback'],
              context: { includeThread: true, nearbyMessageCount: 0 },
            }),
          }),
        ],
      }),
    })
  );
  expect(document.body.textContent).toContain('Automation created');
  expect(actionButton()?.textContent).toBe('Edit automation');
});

it('preserves edits and surfaces a failed acceptance', async () => {
  await act(() =>
    root.render(
      createElement(AgentProposalEditor, {
        proposal,
        onCreate: () =>
          Promise.reject(new Error('This proposal changed. Reload it before continuing.')),
      })
    )
  );
  edit('Name', 'My edited investigator');
  await submit();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain('This proposal changed');
  expect(document.querySelector<HTMLInputElement>('input')?.value).toBe('My edited investigator');
});

it('blocks invalid event JSON without sending a creation request', async () => {
  const create = vi.fn();
  await act(() => root.render(createElement(AgentProposalEditor, { proposal, onCreate: create })));
  edit('Event settings 1', '{invalid');
  await submit();
  expect(create).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')).not.toBeNull();
});

it('keeps the original source summary for an ID-less trigger during an incomplete edit', async () => {
  expect(proposal.specification.triggers[0]?.id).toBeUndefined();
  await act(() => root.render(createElement(AgentProposalEditor, { proposal, onCreate: vi.fn() })));
  edit('Event settings 1', '{');
  expect(document.body.textContent).toContain('Slack messages · #customer-feedback');
});

it('updates the visible source summary when event settings are edited', async () => {
  await act(() => root.render(createElement(AgentProposalEditor, { proposal, onCreate: vi.fn() })));
  edit(
    'Event settings 1',
    JSON.stringify({
      type: 'SLACK_MESSAGE',
      connectionId: 'slack-1',
      config: { version: 1, channelIds: ['C-review'] },
    })
  );
  expect(document.body.textContent).toContain('C-review');
  expect(document.body.textContent).not.toContain('#customer-feedback');
});

it('disables creation while a request is pending', async () => {
  let finish: (value: typeof proposal) => void = () => undefined;
  const create = vi.fn(
    () =>
      new Promise<typeof proposal>((resolve) => {
        finish = resolve;
      })
  );
  await act(() => root.render(createElement(AgentProposalEditor, { proposal, onCreate: create })));
  await submit();
  expect(actionButton()?.disabled).toBe(true);
  await act(async () => {
    finish({ ...proposal, agentDefinitionId: 'agent-1' });
    await Promise.resolve();
  });
  expect(document.body.textContent).toContain('Automation created');
});

it('allows editing an already-created agent through the same widget', async () => {
  const saved = { ...proposal, agentDefinitionId: 'agent-1' };
  const update = vi.fn(async (input) => ({
    ...saved,
    revision: 2,
    specification: input.specification,
  }));
  await act(() =>
    root.render(createElement(AgentProposalEditor, { proposal: saved, onCreate: update }))
  );
  await act(() => actionButton()?.click());
  edit('Instructions', 'Revised task instructions.');
  expect(actionButton()?.textContent).toBe('Save changes');
  await submit();
  expect(update).toHaveBeenCalledWith(
    expect.objectContaining({
      specification: expect.objectContaining({ instructions: 'Revised task instructions.' }),
    })
  );
  expect(document.body.textContent).toContain('Revised task instructions.');
});

it('combines local filter edits with newer conversational instructions', async () => {
  const create = vi.fn().mockResolvedValue({ ...proposal, agentDefinitionId: 'agent-1' });
  await act(() => root.render(createElement(AgentProposalEditor, { proposal, onCreate: create })));
  edit('Filter 1', 'Include uncertain human bug reports.');
  const revised = {
    ...proposal,
    revision: 2,
    specification: { ...proposal.specification, instructions: 'Use a fresh development database.' },
  };
  await act(() =>
    root.render(createElement(AgentProposalEditor, { proposal: revised, onCreate: create }))
  );
  expect(document.body.textContent).toContain('newer proposal');
  await act(() => actionButton()?.click());
  expect(document.querySelector<HTMLTextAreaElement>('[aria-label="Instructions"]')?.value).toBe(
    'Use a fresh development database.'
  );
  expect(document.querySelector<HTMLTextAreaElement>('[aria-label="Filter 1"]')?.value).toBe(
    'Include uncertain human bug reports.'
  );
  await submit();
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      revision: 2,
      specification: expect.objectContaining({
        instructions: revised.specification.instructions,
        triggers: [
          expect.objectContaining({ filterInstructions: 'Include uncertain human bug reports.' }),
        ],
      }),
    })
  );
});

it('says the automation is created paused and enabled from the Automations page', async () => {
  const create = vi.fn().mockResolvedValue({ ...proposal, agentDefinitionId: 'agent-1' });
  await act(() => root.render(createElement(AgentProposalEditor, { proposal, onCreate: create })));
  expect(document.body.textContent).toContain('created paused');
  expect(document.body.textContent).toContain('labeled or reopened');
  expect(document.body.textContent).not.toMatch(/not (yet )?available/);
  await submit();
  expect(document.body.textContent).toContain('Automation created');
  expect(document.body.textContent).toContain('enable it on the Automations page');
  expect(document.body.textContent).not.toMatch(/not (yet )?available/);
});

it('shows which project a Chief of Staff proposal is for, and links to that project once created', async () => {
  const targeted = {
    ...proposal,
    targetProject: { id: 'project-2', name: 'Example Service', slug: 'example-service' },
  };
  await act(async () => {
    root.render(createElement(AgentProposalEditor, { proposal: targeted, onCreate: vi.fn() }));
  });
  expect(document.body.textContent).toContain('For project Example Service (example-service)');

  await act(async () => {
    root.render(
      createElement(AgentProposalEditor, {
        proposal: { ...targeted, agentDefinitionId: 'agent-1' },
        projectSlug: undefined,
        onCreate: vi.fn(),
      })
    );
  });
  expect(document.querySelector('a')?.getAttribute('href')).toBe(
    getProjectAgentPath('example-service', 'agent-1', 'event')
  );
});

it('shows no project line for an ordinary proposal', async () => {
  await act(async () => {
    root.render(createElement(AgentProposalEditor, { proposal, onCreate: vi.fn() }));
  });
  expect(document.body.textContent).not.toContain('For project');
});
