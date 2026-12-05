/**
 * Shared diff parsing and rendering utilities
 *
 * This module provides unified diff parsing and styling utilities used across:
 * - Workspace diff viewer (detailed line-by-line with line numbers)
 * - PR detail panel (file-based with hunks)
 *
 * Syntax highlighting is deliberately absent: `./syntax-highlight` registers
 * refractor grammars on import and belongs in the highlight worker only.
 */

export { calculateLineNumberWidth, parseDetailedDiff, parseFileDiff } from './parse';
export {
  getDiffLineBackground,
  getDiffLinePrefix,
  getDiffLineTextColor,
  getSimpleDiffLineClassName,
  getSimpleDiffLinePrefix,
} from './styles';
export type {
  DiffFile,
  DiffHunk,
  DiffLine,
  DiffLineType,
  LineNumber,
  SimpleDiffLine,
  SimpleDiffLineType,
} from './types';
