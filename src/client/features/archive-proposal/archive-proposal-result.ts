import type { ToolResultContentValue } from '@/lib/chat-protocol';
import { type ArchiveProposal, archiveProposalSchema } from '@/shared/chief-of-staff-tools';

const SERVER = 'factory-factory-child-workspace';
// Only the built-in tool, in the encodings the supported agents emit; a
// look-alike tool from another MCP server must not render a card.
const PROPOSAL_TOOLS = new Set([
  'cos_propose_archive',
  `mcp__${SERVER}__cos_propose_archive`,
  `mcp.${SERVER}.cos_propose_archive`,
  `${SERVER}/cos_propose_archive`,
]);

function search(value: unknown, depth = 0): ArchiveProposal | null {
  if (depth > 12) {
    return null;
  }
  const parsed = archiveProposalSchema.safeParse(value);
  if (parsed.success) {
    return parsed.data;
  }
  if (typeof value === 'string') {
    try {
      const json: unknown = JSON.parse(value);
      return search(json, depth + 1);
    } catch {
      return null;
    }
  }
  const children = Array.isArray(value)
    ? value
    : value && typeof value === 'object'
      ? Object.values(value)
      : [];
  for (const item of children) {
    const found = search(item, depth + 1);
    if (found) {
      return found;
    }
  }
  return null;
}

/** The archive proposal a `cos_propose_archive` call returned, if this is one. */
export function extractArchiveProposal(
  content: ToolResultContentValue,
  toolName?: string
): ArchiveProposal | null {
  if (!(toolName && PROPOSAL_TOOLS.has(toolName))) {
    return null;
  }
  return search(content);
}
