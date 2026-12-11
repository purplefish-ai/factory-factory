// Whole-diff tokenization runs in a module worker so multiline syntax is kept
// without running Prism on the UI thread.
import { tokenizeDiffLines, tokenizeFileContent } from '@/lib/diff/syntax-highlight';
import { diffHighlightRequestSchema, fileHighlightRequestSchema } from './diff-highlight-protocol';

self.onmessage = (event: MessageEvent<unknown>) => {
  const file = fileHighlightRequestSchema.safeParse(event.data);
  if (file.success) {
    self.postMessage(tokenizeFileContent(file.data.content, file.data.language));
    return;
  }
  const request = diffHighlightRequestSchema.safeParse(event.data);
  if (!request.success) {
    self.postMessage(null);
    return;
  }
  const { lines, language } = request.data;
  self.postMessage(tokenizeDiffLines(lines, language));
};
