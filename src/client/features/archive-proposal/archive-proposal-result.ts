import type { ToolResultContentValue } from '@/lib/chat-protocol';
import {
  type ArchiveProposal,
  type ArchiveProposalReference,
  archiveProposalSchema,
} from '@/shared/chief-of-staff-tools';

const SERVER = 'factory-factory-child-workspace';
// Only this app's own tool, in the encodings the supported agents emit. A
// look-alike tool from another MCP server must not render a card.
const PROPOSAL_TOOLS = new Set([
  `mcp__${SERVER}__cos_propose_archive`,
  `mcp.${SERVER}.cos_propose_archive`,
  `${SERVER}/cos_propose_archive`,
]);

function parseJson(text: string): unknown {
  try {
    const json: unknown = JSON.parse(text);
    return json;
  } catch {
    return undefined;
  }
}

/**
 * The proposal at the top level of a result: a list of text blocks, or the
 * `{ content }` / `{ result: { content } }` envelope an adapter wraps it in.
 * Nothing deeper is searched, so a proposal-shaped object inside other output
 * is not taken for the tool's answer.
 */
function topLevelProposal(value: unknown, depth = 0): ArchiveProposal | null {
  if (depth > 6) {
    return null;
  }
  if (typeof value === 'string') {
    const json = parseJson(value);
    return json === undefined ? null : topLevelProposal(json, depth + 1);
  }
  if (Array.isArray(value)) {
    for (const block of value) {
      const text =
        block && typeof block === 'object' && 'text' in block && typeof block.text === 'string'
          ? block.text
          : null;
      const found = text === null ? null : topLevelProposal(text, depth + 1);
      if (found) {
        return found;
      }
    }
    return null;
  }
  const proposal = archiveProposalSchema.safeParse(value);
  if (proposal.success) {
    return proposal.data;
  }
  if (value && typeof value === 'object') {
    if ('content' in value) {
      return topLevelProposal(value.content, depth + 1);
    }
    if ('result' in value) {
      return topLevelProposal(value.result, depth + 1);
    }
  }
  return null;
}

/**
 * The workspace IDs and threshold a `cos_propose_archive` call named. Nothing
 * else is taken: the card asks the server to describe those IDs, so text in a
 * tool result cannot give a row a name or evidence it does not have.
 */
export function extractArchiveProposal(
  content: ToolResultContentValue,
  toolName?: string
): ArchiveProposalReference | null {
  if (!(toolName && PROPOSAL_TOOLS.has(toolName))) {
    return null;
  }
  const proposal = topLevelProposal(content);
  if (!proposal || proposal.items.length === 0) {
    return null;
  }
  return {
    idleForDays: proposal.idleForDays,
    workspaceIds: [...new Set(proposal.items.map((item) => item.workspaceId))],
  };
}
