import { expect, it } from 'vitest';
import type { ChatMessage } from './acp-protocol';
import { workspaceMetadataTranscript } from './workspace-metadata-transcript';

const notification =
  '[Message from child workspace "build"]: Build updated.\n\nSee the checks.\n\n<!-- factory-factory-workspace-notification:alert -->';
const mail =
  'You have workspace mail (revision 1). Use list_mail.\n\n<!-- workspace-mail-wake-w:1 -->';
const question = 'What changed?';
function input(text: string, id = 'restored'): ChatMessage {
  return { id, order: 1, timestamp: '2026-12-15T10:00:00Z', source: 'user', text };
}
const reply: ChatMessage = {
  id: 'response',
  source: 'agent',
  order: 2,
  timestamp: '2026-12-15T10:01:00Z',
  message: { type: 'assistant', message: { role: 'assistant', content: 'One file' } },
};

it.each([
  [notification, question],
  [question, notification],
  [mail, question, notification],
  [notification, mail, question],
])('retains the human question in combined prompts (%#)', (...parts: string[]) => {
  const live = parts.map((part, index) =>
    input(part, part === question ? 'human' : `workspace-notification-${index}`)
  );
  for (const batch of [live, [input(parts.join('\n\n'))]]) {
    const { humanTurn, rows } = workspaceMetadataTranscript([...batch, reply]);
    expect(humanTurn).toBe(true);
    expect(rows).toEqual([expect.objectContaining({ text: question }), reply]);
  }
});

it('omits notification-only batches and keeps quoted receipts in ordinary questions', () => {
  const quoted = input('Explain this <!-- workspace-mail-wake-w:1 -->');
  const result = workspaceMetadataTranscript([
    quoted,
    reply,
    input([notification, mail].join('\n\n')),
    reply,
  ]);
  expect(result).toEqual({ humanTurn: false, rows: [quoted, reply] });
});
