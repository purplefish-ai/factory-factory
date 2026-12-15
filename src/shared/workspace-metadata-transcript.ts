import type { ChatMessage } from './acp-protocol';
import { isWorkspaceNotificationId } from './workspace-notifications';

// A restored provider prompt can combine multiple messages with blank lines.
// Strip only a complete notification envelope, never a bare receipt in user text.
function humanText(text: string) {
  if (!text.includes('<!-- ')) {
    return text;
  }
  return text
    .replace(
      /(?:^|\n\n)\[Message from (?:parent|child) workspace "[^\n]*"\]: [\s\S]*?\n\n<!-- factory-factory-workspace-notification:[^\n]+ -->/gu,
      ''
    )
    .replace(
      /(?:^|\n\n)You have workspace mail \(revision \d+\)\.[^\n]*\n\n<!-- workspace-mail-wake-[^\n]+ -->/gu,
      ''
    )
    .trim();
}

/** Live batches have one row per input. A human prompt in any position owns
 * the reply, even when the provider receives a notification or PR update last. */
export function workspaceMetadataTranscript(transcript: readonly ChatMessage[]) {
  const rows: ChatMessage[] = [];
  let humanTurn: boolean | undefined;
  let collecting = false;
  for (const row of transcript) {
    const pr = row.message?.type === 'pr_update' && !row.message.prDeliveryState;
    if (row.source === 'user' || pr) {
      if (!collecting) {
        humanTurn = false;
        collecting = true;
      }
      if (pr || isWorkspaceNotificationId(row.id)) {
        continue;
      }
      const text = row.text && humanText(row.text);
      if (row.text && !text) {
        continue;
      }
      humanTurn = true;
      rows.push(text === row.text ? row : { ...row, text });
      continue;
    }
    if (row.message?.type === 'assistant') {
      collecting = false;
    }
    if (humanTurn !== false) {
      rows.push(row);
    }
  }
  return { rows, humanTurn };
}
