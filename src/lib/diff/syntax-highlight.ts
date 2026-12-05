/**
 * Syntax highlighting for diff lines using refractor (Prism).
 *
 * Strategy:
 * 1. Reconstruct "new file" content from context + addition lines
 * 2. Reconstruct "old file" content from context + deletion lines
 * 3. Tokenize both using refractor
 * 4. Split HAST output by newlines into per-line token arrays
 * 5. Map tokens back to original diff line indices
 *
 * Tokens carry flattened Prism class names; the scoped One Light/One Dark CSS
 * in src/client/features/workspace/syntax-tokens.css colors them, so a theme
 * change never re-tokenizes. Import its values only from the highlight worker:
 * registering grammars pulls refractor into whichever chunk imports it, which
 * is why the diff barrel does not re-export it.
 */

import { refractor } from 'refractor';
import graphql from 'refractor/graphql';
import jsx from 'refractor/jsx';
import tsx from 'refractor/tsx';
import {
  FILE_HIGHLIGHT_BLOCK_LINES,
  FILE_HIGHLIGHT_BLOCK_TOKENS,
  isFileBlockWithinByteBudget,
} from './file-highlight-limits';
import type { DiffLine } from './types';

refractor.register(jsx);
refractor.register(tsx);
refractor.register(graphql);

// ---------------------------------------------------------------------------
// Lightweight HAST types (only what we need from the refractor output)
// ---------------------------------------------------------------------------

interface HastText {
  type: 'text';
  value: string;
}

interface HastElement {
  type: 'element';
  tagName: string;
  properties?: { className?: string[] };
  children: HastNode[];
}

interface HastRoot {
  type: 'root';
  children: HastNode[];
}

type HastNode = HastText | HastElement;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function isHastRoot(value: unknown): value is HastRoot {
  if (!isRecord(value)) {
    return false;
  }
  return value.type === 'root' && Array.isArray(value.children);
}

// ---------------------------------------------------------------------------
// Public types
// ---------------------------------------------------------------------------

/** A single syntax token for rendering */
export interface SyntaxToken {
  content: string;
  /** Flattened Prism ancestor and leaf classes, colored by the syntax token CSS. */
  className?: string;
}

/** Map from diff line index to its syntax tokens */
export type LineTokenMap = Map<number, SyntaxToken[]>;

// ---------------------------------------------------------------------------
// Language fallback map for languages not in refractor's default bundle
// ---------------------------------------------------------------------------

const LANGUAGE_FALLBACKS: Record<string, string> = {
  tsx: 'typescript',
  jsx: 'javascript',
  prisma: 'text',
  graphql: 'text',
};

function resolveLanguage(language: string): string | null {
  if (language === 'text' || language === 'plain' || language === 'plaintext') {
    return null;
  }
  try {
    refractor.highlight('', language);
    return language;
  } catch {
    const fallback = LANGUAGE_FALLBACKS[language];
    if (fallback && fallback !== 'text') {
      return resolveLanguage(fallback);
    }
    return null;
  }
}

// ---------------------------------------------------------------------------
// HAST walking — split tokenized output by newlines into per-line tokens
// ---------------------------------------------------------------------------

function processTextNode(node: HastText, classNames: string[], lines: SyntaxToken[][]) {
  const parts = node.value.split('\n');
  for (let i = 0; i < parts.length; i++) {
    if (i > 0) {
      lines.push([]);
    }
    const part = parts[i];
    if (part && part.length > 0) {
      const currentLine = lines[lines.length - 1];
      if (currentLine) {
        currentLine.push({ content: part, className: classNames.join(' ') });
      }
    }
  }
}

function walkHastNode(node: HastNode, inheritedClassNames: string[], lines: SyntaxToken[][]) {
  if (node.type === 'text') {
    processTextNode(node, inheritedClassNames, lines);
  } else if (node.type === 'element') {
    const classNames = [
      ...inheritedClassNames,
      ...((node.properties?.className as string[]) ?? []),
    ];
    for (const child of node.children) {
      walkHastNode(child, classNames, lines);
    }
  }
}

function splitHastByLine(root: HastRoot): SyntaxToken[][] {
  const lines: SyntaxToken[][] = [[]];
  for (const child of root.children) {
    walkHastNode(child, [], lines);
  }
  return lines;
}

// ---------------------------------------------------------------------------
// Diff line collection
// ---------------------------------------------------------------------------

interface FileLineEntry {
  content: string;
  diffIndex: number;
}

function collectFileLines(diffLines: DiffLine[]): {
  newFileLines: FileLineEntry[];
  oldFileLines: FileLineEntry[];
} {
  const newFileLines: FileLineEntry[] = [];
  const oldFileLines: FileLineEntry[] = [];

  for (let i = 0; i < diffLines.length; i++) {
    const line = diffLines[i];
    if (!line) {
      continue;
    }
    if (line.type === 'context') {
      newFileLines.push({ content: line.content, diffIndex: i });
      oldFileLines.push({ content: line.content, diffIndex: i });
    } else if (line.type === 'addition') {
      newFileLines.push({ content: line.content, diffIndex: i });
    } else if (line.type === 'deletion') {
      oldFileLines.push({ content: line.content, diffIndex: i });
    }
  }

  return { newFileLines, oldFileLines };
}

// ---------------------------------------------------------------------------
// Tokenization helpers
// ---------------------------------------------------------------------------

function tokenizeAndMapLines(
  fileLines: FileLineEntry[],
  language: string,
  tokenMap: LineTokenMap,
  lineTypeFilter?: string,
  diffLines?: DiffLine[]
) {
  if (fileLines.length === 0) {
    return;
  }

  const content = fileLines.map((l) => l.content).join('\n');
  const highlighted = refractor.highlight(content, language);
  if (!isHastRoot(highlighted)) {
    return;
  }
  const root = highlighted;
  const tokenLines = splitHastByLine(root);

  for (let i = 0; i < fileLines.length; i++) {
    const entry = fileLines[i];
    const tokens = tokenLines[i];
    if (!(entry && tokens)) {
      continue;
    }
    if (lineTypeFilter && diffLines) {
      if (diffLines[entry.diffIndex]?.type !== lineTypeFilter) {
        continue;
      }
    }
    tokenMap.set(entry.diffIndex, tokens);
  }
}

function boundedFileTokens(content: string, tokenLines: SyntaxToken[][]): LineTokenMap {
  const sourceLines = content.split('\n');
  const result: LineTokenMap = new Map();
  for (let start = 0; start < sourceLines.length; start += FILE_HIGHLIGHT_BLOCK_LINES) {
    const end = Math.min(start + FILE_HIGHLIGHT_BLOCK_LINES, sourceLines.length);
    const blockContent =
      sourceLines.slice(start, end).join('\n') + (end < sourceLines.length ? '\n' : '');
    if (!isFileBlockWithinByteBudget(blockContent)) {
      continue;
    }
    let tokenCount = 0;
    for (let line = start; line < end; line++) {
      tokenCount += tokenLines[line]?.length ?? 0;
    }
    if (tokenCount > FILE_HIGHLIGHT_BLOCK_TOKENS) {
      continue;
    }
    for (let line = start; line < end; line++) {
      result.set(line, tokenLines[line] ?? []);
    }
  }
  return result;
}

/**
 * Tokenize and split the complete file to preserve multiline syntax. Budgets
 * bound the transferred result, not tokenizer CPU or temporary worker memory.
 */
export function tokenizeFileContent(content: string, language: string): LineTokenMap | null {
  const resolved = resolveLanguage(language);
  if (!resolved) {
    return null;
  }
  try {
    const highlighted = refractor.highlight(content, resolved);
    if (!isHastRoot(highlighted)) {
      return null;
    }
    return boundedFileTokens(content, splitHastByLine(highlighted));
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Main tokenization function
// ---------------------------------------------------------------------------

/**
 * Tokenize diff lines using Prism, returning per-line syntax tokens.
 *
 * Reconstructs file content from the diff, tokenizes it as a whole
 * (preserving multi-line token context), then maps tokens back to
 * individual diff line indices.
 *
 * @param diffLines - Parsed diff lines
 * @param language - Language identifier (e.g. 'typescript', 'python')
 * @returns Map from diff line index to syntax tokens, or null if highlighting is unavailable
 */
export function tokenizeDiffLines(diffLines: DiffLine[], language: string): LineTokenMap | null {
  const resolvedLanguage = resolveLanguage(language);
  if (!resolvedLanguage) {
    return null;
  }

  try {
    const tokenMap: LineTokenMap = new Map();
    const { newFileLines, oldFileLines } = collectFileLines(diffLines);

    // Tokenize "new file" content (context + additions)
    tokenizeAndMapLines(newFileLines, resolvedLanguage, tokenMap);

    // Tokenize "old file" content, but only apply to deletion lines
    tokenizeAndMapLines(oldFileLines, resolvedLanguage, tokenMap, 'deletion', diffLines);

    return tokenMap;
  } catch {
    return null;
  }
}
