// @vitest-environment jsdom

import { act, createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentMessage } from '@/lib/chat-protocol';
import { A2UI_BASIC_CATALOG_ID } from '@/shared/acp-protocol/protocol/widget-surface';
import { createTestRoot } from '@/test-utils/react-root';
import { AssistantMessageRenderer, LoadingIndicator } from './assistant-message-renderer';
import { ThinkingCompletionProvider } from './thinking-completion-context';
import { resolveWidgetSurface } from './widget-surface-tree';

vi.mock('./widget-surface-tree', { spy: true });

afterEach(() => {
  document.body.innerHTML = '';
});

it('renders directed messages as separate from user-facing responses', () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    flushSync(() =>
      root.render(
        <AssistantMessageRenderer
          message={{ type: 'system', subtype: 'session_message', text: 'Check the focused tests.' }}
        />
      )
    );
    expect(container.textContent).toContain('Message between sessions');
    expect(container.textContent).toContain('Check the focused tests.');
  } finally {
    flushSync(() => root.unmount());
  }
});

it('renders an answered question as readable pairs with collapsed tool details', () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    flushSync(() =>
      root.render(
        <AssistantMessageRenderer
          message={{
            type: 'question_response',
            questionResponse: {
              toolUseId: 'tool-1',
              status: 'answered',
              questions: [
                {
                  question: 'Which processes?',
                  header: 'Why view',
                  answers: ['CPU', 'Memory'],
                  note: 'Group by workspace',
                },
                { question: 'What does the graph show?', answers: [] },
              ],
            },
            questionToolDetails: { toolName: 'AskUserQuestion', result: 'Raw response' },
          }}
        />
      )
    );
    expect(container.querySelector('section')?.getAttribute('aria-label')).toBe('Answered');
    expect(container.querySelector('dt')?.textContent).toContain('Which processes?');
    expect([...container.querySelectorAll('dd li')].map((item) => item.textContent)).toEqual([
      'CPU',
      'Memory',
    ]);
    expect(container.querySelector('dd')?.textContent).toContain('Group by workspace');
    expect(container.textContent).toContain('Answer unavailable');
    const toggle = container.querySelector('button[aria-expanded]');
    expect(toggle?.getAttribute('aria-expanded')).toBe('false');
    expect(toggle?.textContent).toBe('Raw tool details');
  } finally {
    root.unmount();
  }
});

it('hides supplied private answers, notes, and raw details when any question is redacted', () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  try {
    flushSync(() =>
      root.render(
        <AssistantMessageRenderer
          message={{
            type: 'question_response',
            questionResponse: {
              toolUseId: 'tool-1',
              status: 'answered',
              questions: [
                { question: 'Which processes?', answers: ['CPU'] },
                {
                  question: 'Which token?',
                  answers: ['Private answer value'],
                  note: 'Private note value',
                  redacted: true,
                },
              ],
            },
            questionToolDetails: { toolName: 'AskUserQuestion', result: 'Private raw response' },
          }}
        />
      )
    );
    expect([...container.querySelectorAll('dd')].map((answer) => answer.textContent)).toEqual([
      'CPU',
      'Private answer hidden',
    ]);
    expect(container.textContent).not.toContain('Private raw response');
    expect(container.querySelector('details')).toBeNull();
  } finally {
    root.unmount();
  }
});

it('renders questions with duplicate IDs and duplicate text without duplicate React keys', () => {
  const container = document.createElement('div');
  const root = createRoot(container);
  const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  try {
    flushSync(() =>
      root.render(
        <AssistantMessageRenderer
          message={{
            type: 'question_response',
            questionResponse: {
              toolUseId: 'tool-1',
              status: 'answered',
              questions: [
                { id: 'choice', question: 'First choice?', answers: ['One'] },
                { id: 'choice', question: 'Second choice?', answers: ['Two'] },
                { question: 'Another choice?', answers: ['Three'] },
                { question: 'Another choice?', answers: ['Four'] },
              ],
            },
          }}
        />
      )
    );
    expect([...container.querySelectorAll('dd')].map((answer) => answer.textContent)).toEqual([
      'One',
      'Two',
      'Three',
      'Four',
    ]);
    expect(consoleError).not.toHaveBeenCalled();
  } finally {
    root.unmount();
    consoleError.mockRestore();
  }
});

function widgetMessage(
  publicationId: string,
  text: string
): Extract<AgentMessage, { type: 'widget_surface' }> {
  return {
    type: 'widget_surface',
    widget: {
      publicationId,
      fallback: '<img src=x> Plain widget fallback',
      surface: {
        version: '1.0',
        createSurface: {
          surfaceId: publicationId,
          catalogId: A2UI_BASIC_CATALOG_ID,
          components: [{ id: 'root', component: 'Text', text }],
        },
      },
    },
  };
}

describe('assistant widget rendering', () => {
  it('renders a valid widget and commits an already loaded widget synchronously', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      await act(() => {
        flushSync(() =>
          root.render(
            <AssistantMessageRenderer
              message={widgetMessage('first-widget', 'Two suites passed')}
            />
          )
        );
        // Let React retry Suspense after the module requested by the render has loaded.
        return import('./widget-surface-renderer');
      });
      expect(
        container.querySelector('[data-testid="agent-widget-surface"]')?.textContent
      ).toContain('Two suites passed');

      await act(() => {
        flushSync(() =>
          root.render(
            <AssistantMessageRenderer
              message={widgetMessage('second-widget', 'Three suites passed')}
            />
          )
        );
        expect(container.textContent).toContain('Three suites passed');
        expect(container.textContent).not.toContain('Plain widget fallback');
      });
    } finally {
      await act(() => root.unmount());
      vi.unstubAllGlobals();
    }
  });

  it('catches a widget rendering error and shows the literal widget fallback', async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('reportError', vi.fn());
    const error = new Error('Widget renderer failed');
    const renderer = vi.mocked(resolveWidgetSurface);
    renderer.mockImplementation(() => {
      throw error;
    });
    const container = document.createElement('div');
    const onCaughtError = vi.fn();
    const root = createRoot(container, { onCaughtError });
    const message = widgetMessage('broken-widget', 'Widget text');
    try {
      await act(() => {
        flushSync(() => root.render(<AssistantMessageRenderer message={message} />));
        return import('./widget-surface-renderer');
      });
      expect(onCaughtError).toHaveBeenCalledWith(error, expect.anything());
      expect(container.textContent).toBe(message.widget.fallback);
      expect(container.querySelector('img')).toBeNull();
    } finally {
      await act(() => root.unmount());
      renderer.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});

describe('LoadingIndicator', () => {
  it('preserves all paragraphs for the inline activity indicator', () => {
    const container = document.createElement('div');
    const root = createRoot(container);
    try {
      flushSync(() =>
        root.render(<LoadingIndicator latestReasoning={'**First step**\n\n**Current step**'} />)
      );
      expect(container.textContent).toBe('First step Current step');
    } finally {
      root.unmount();
    }
  });

  it('renders reasoning text as plain text with markdown stripped', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    flushSync(() => {
      root.render(
        createElement(LoadingIndicator, {
          latestReasoning: '**Testing** `API` ~~calls~~ with _escalation_',
        })
      );
    });

    expect(container.textContent).toContain('Testing API calls with escalation');
    expect(container.textContent).not.toContain('**');
    expect(container.textContent).not.toContain('`');
    expect(container.textContent).not.toContain('~~');
    expect(container.querySelector('strong')).toBeNull();

    root.unmount();
  });

  it('shows fallback loading text when reasoning is empty', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    flushSync(() => {
      root.render(createElement(LoadingIndicator, { latestReasoning: null }));
    });

    expect(container.textContent).toContain('Agent is working…');

    root.unmount();
  });

  it('strips markdown links to plain text', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    flushSync(() => {
      root.render(
        createElement(LoadingIndicator, {
          latestReasoning: 'Read [the docs](https://example.com/docs) before running this.',
        })
      );
    });

    expect(container.textContent).toContain('Read the docs before running this.');
    expect(container.textContent).not.toContain('[');
    expect(container.textContent).not.toContain('https://example.com/docs');

    root.unmount();
  });

  it('truncates long stripped text to 200 chars with ellipsis', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    flushSync(() => {
      root.render(
        createElement(LoadingIndicator, {
          latestReasoning: `${'a'.repeat(190)} **bold** ${'b'.repeat(40)}`,
        })
      );
    });

    expect(container.textContent).toContain('...');
    expect(container.textContent?.length).toBeLessThanOrEqual(200);
    expect(container.textContent).not.toContain('**');

    root.unmount();
  });

  it('shows fallback text when markdown-only input strips to empty content', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    flushSync(() => {
      root.render(
        createElement(LoadingIndicator, {
          latestReasoning: '***~~~```',
        })
      );
    });

    expect(container.textContent).toContain('Agent is working…');

    root.unmount();
  });

  it('removes dangling underscores from unmatched markdown tokens', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    flushSync(() => {
      root.render(
        createElement(LoadingIndicator, {
          latestReasoning: 'Working through ___partial markdown',
        })
      );
    });

    expect(container.textContent).toContain('Working through partial markdown');
    expect(container.textContent).not.toContain('_');

    root.unmount();
  });
});

describe('AssistantMessageRenderer', () => {
  it('routes lifecycle messages to the dedicated renderer', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const message = {
      type: 'session_lifecycle',
      lifecycle: {
        eventId: 'event-1',
        kind: 'TURN_INTERRUPTED',
        reason: 'PROMPT_TIMEOUT',
        message: 'Turn stopped: reached the 4-hour limit.',
        timestamp: '2026-07-30T12:22:23.353Z',
      },
    } satisfies AgentMessage;

    flushSync(() => {
      root.render(createElement(AssistantMessageRenderer, { message }));
    });

    expect(container.querySelector('[data-testid="session-lifecycle-message"]')).not.toBeNull();
    expect(container.textContent).toContain('Turn stopped: reached the 4-hour limit.');
    root.unmount();
  });
});

const raw = ':codex-file-citation{path="/repo/report.xlsx" artifact_kind=workbook purpose=output}';
const cases: [AgentMessage, string | null][] = [
  [
    { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: raw }] } },
    'report.xlsx',
  ],
  [{ type: 'result', result: raw }, 'report.xlsx'],
  [
    {
      type: 'stream_event',
      event: { type: 'content_block_start', index: 0, content_block: { type: 'text', text: raw } },
    },
    'report.xlsx',
  ],
  [
    {
      type: 'assistant',
      message: { role: 'assistant', content: '[/repo/report.xlsx](/repo/report.xlsx)' },
    },
    '/repo/report.xlsx',
  ],
  [{ type: 'user', message: { role: 'user', content: raw } }, null],
  [
    {
      type: 'assistant',
      message: { role: 'assistant', content: [{ type: 'thinking', thinking: raw }] },
    },
    null,
  ],
  [
    {
      type: 'user',
      message: {
        role: 'user',
        content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: raw }],
      },
    },
    null,
  ],
];

it.each(cases)('handles citations by message role (#%#)', async (message, label) => {
  const snapshot = structuredClone(message);
  const root = createTestRoot();
  const { container } = root;
  const open = vi.fn();
  try {
    await act(() =>
      root.render(
        <AssistantMessageRenderer
          message={message}
          resolveWorkspaceFileLink={(href) => (href === '/repo/report.xlsx' ? 'report.xlsx' : null)}
          onWorkspaceFileLink={open}
        />
      )
    );
    if (label) {
      expect(container.querySelectorAll('a')).toHaveLength(1);
      const link = container.querySelector('a');
      expect(link?.textContent).toBe(label);
      expect(open).not.toHaveBeenCalled();
      link?.click();
      expect(open).toHaveBeenCalledExactlyOnceWith('report.xlsx');
    } else {
      const toggle = container.querySelector('button');
      if (toggle) {
        await act(() => toggle.click());
      }
      expect(container.querySelector('a')).toBeNull();
      expect(container.textContent).toContain(raw);
    }
    expect(message).toEqual(snapshot);
  } finally {
    await root.cleanup();
  }
});

it('links only answer text when a reply mixes thinking and text blocks', async () => {
  const root = createTestRoot();
  const { container } = root;
  const message: AgentMessage = {
    type: 'assistant',
    message: {
      role: 'assistant',
      content: [
        { type: 'text', text: 'Before' },
        { type: 'thinking', thinking: raw },
        { type: 'text', text: '**Final' },
        { type: 'text', text: 'answer**' },
        { type: 'text', text: raw },
      ],
    },
  };
  try {
    await act(() =>
      root.render(
        <AssistantMessageRenderer
          message={message}
          resolveWorkspaceFileLink={() => 'report.xlsx'}
          onWorkspaceFileLink={vi.fn()}
        />
      )
    );
    expect(container.querySelectorAll('a')).toHaveLength(1);
    expect(container.textContent).toContain(raw);
    expect(container.textContent).toMatch(/Before.*Thinking.*Final.*report\.xlsx/s);
    expect(container.querySelector('strong')?.textContent).toContain('answer');
  } finally {
    await root.cleanup();
  }
});

it('shows progress only for trailing reasoning in an active assistant message', async () => {
  const root = createTestRoot();
  const thinking = [
    { type: 'thinking' as const, thinking: 'First step' },
    { type: 'thinking' as const, thinking: 'Second step' },
  ];
  const render = (answered: boolean) =>
    act(() =>
      root.render(
        <ThinkingCompletionProvider running lastThinkingMessageId="active">
          <AssistantMessageRenderer
            messageId="active"
            message={{
              type: 'assistant',
              message: {
                role: 'assistant',
                content: answered ? [...thinking, { type: 'text', text: 'Answer' }] : thinking,
              },
            }}
          />
        </ThinkingCompletionProvider>
      )
    );
  try {
    await render(false);
    const spinners = root.container.querySelectorAll('[data-slot="spinner"]');
    expect(spinners).toHaveLength(1);
    const lastBlock = root.container.lastElementChild;
    expect(lastBlock?.textContent).toContain('Second step');
    expect(lastBlock?.querySelector('[data-slot="spinner"]')).toBe(spinners[0]);
    await render(true);
    expect(root.container.querySelector('[data-slot="spinner"]')).toBeNull();
    expect(root.container.textContent).toContain('Answer');
  } finally {
    await root.cleanup();
  }
});
