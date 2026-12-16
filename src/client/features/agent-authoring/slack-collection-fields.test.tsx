// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { fireEvent, within } from 'storybook/test';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { agentProposalSchema } from '@/shared/agent-proposal';
import { AgentProposalEditor } from './agent-proposal-card';

const trigger = {
  id: 'slack-rule',
  type: 'SLACK_MESSAGE',
  connectionId: 'slack',
  description: 'Support requests',
  config: { version: 1, channelIds: ['C1'], messageContains: 'help' },
};
let container: HTMLDivElement;
let root: Root;
let screen: ReturnType<typeof within>;

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  container = document.createElement('div');
  document.body.append(container);
  root = createRoot(container);
  screen = within(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function render(triggers = [trigger]) {
  const proposal = agentProposalSchema.parse({
    id: 'p',
    workspaceId: 'w',
    revision: 1,
    agentDefinitionId: null,
    sourceNames: {},
    specification: { name: 'Support', instructions: 'Investigate', triggers },
  });
  act(() => root.render(<AgentProposalEditor proposal={proposal} onCreate={vi.fn()} />));
  const checkbox = screen.getAllByLabelText('Group Slack messages')[0];
  if (!(checkbox instanceof HTMLInputElement)) {
    throw new Error('Expected a grouping checkbox');
  }
  return checkbox;
}

async function change(label: string, value: string) {
  await act(async () => {
    await fireEvent.change(screen.getByLabelText(label), { target: { value } });
  });
}

it('groups only by explicit choice and preserves other JSON edits through switching modes', async () => {
  const group = render();
  const settings = container.querySelector<HTMLTextAreaElement>('[aria-label="Event settings 1"]')!;
  const raw = {
    ...JSON.parse(settings.value),
    extra: 2,
    config: { ...trigger.config, future: true },
  };
  await change('Event settings 1', JSON.stringify(raw));
  expect(group.checked).toBe(false);
  act(() => group.click());
  expect(JSON.parse(settings.value)).toEqual({
    ...raw,
    config: { ...raw.config, collection: { groupBy: 'THREAD', quietSeconds: 15, maxSeconds: 120 } },
  });
  expect(container.textContent).toMatch(/unrelated/i);
  await change('Group by', 'SENDER');
  await change('Quiet period (seconds)', '');
  await change('Quiet period (seconds)', '125');
  const quiet = screen.getByLabelText('Quiet period (seconds)');
  expect(quiet.getAttribute('aria-invalid')).toBe('true');
  expect(document.getElementById(quiet.getAttribute('aria-describedby'))?.textContent).toMatch(
    /cannot exceed/i
  );
  await change('Maximum wait (seconds)', '150');
  expect(container.textContent).not.toMatch(/cannot exceed/i);
  expect(JSON.parse(settings.value).config.collection).toEqual({
    groupBy: 'SENDER',
    quietSeconds: 125,
    maxSeconds: 150,
  });
  act(() => group.click());
  expect(JSON.parse(settings.value)).toEqual(raw);
});

it('never writes the original configuration over invalid or unfamiliar collection JSON', async () => {
  const group = render();
  for (const raw of [
    '{',
    JSON.stringify({ ...trigger, config: { ...trigger.config, collection: { future: true } } }),
  ]) {
    await change('Event settings 1', raw);
    expect(group.disabled).toBe(true);
    act(() => group.click());
    expect(screen.getByLabelText('Event settings 1')).toMatchObject({ value: raw });
  }
});

it('disables grouping when another configured trigger exists', () => {
  render([trigger, { ...trigger, id: 'second' }]);
  expect(screen.getAllByLabelText('Group Slack messages')).toMatchObject([
    { disabled: true },
    { disabled: true },
  ]);
});
