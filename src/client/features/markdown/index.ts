// Markdown rendering for application content: transcripts, prompts, file
// previews and PR comments. One renderer owns the parser (Streamdown), the link,
// image and Mermaid handling, and the typography (`variant`), so callers never
// add their own `prose` classes. Mermaid stays behind the lazy import in
// base-markdown.tsx.

export { ChatImageWorkspaceContext } from './chat-image-context';
export { MarkdownRenderer } from './markdown';
