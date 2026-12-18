import { expect, it } from 'vitest';
import { extractArchiveProposal } from './archive-proposal-result';
import { archiveProposalFixture } from './archive-proposal.fixture';

const text = JSON.stringify(archiveProposalFixture);

it('recognizes the proposal in text blocks under the MCP tool name', () => {
  expect(
    extractArchiveProposal(
      [{ type: 'text', text }],
      'mcp__factory-factory-child-workspace__cos_propose_archive'
    )
  ).toEqual(archiveProposalFixture);
});

it('ignores other tools and malformed output', () => {
  expect(extractArchiveProposal(text, 'Bash')).toBeNull();
  expect(extractArchiveProposal('plain', 'cos_propose_archive')).toBeNull();
  expect(
    extractArchiveProposal(JSON.stringify({ type: 'archive_proposal' }), 'cos_propose_archive')
  ).toBeNull();
});

it('recognizes the dotted tool name and serialized result envelope the Codex adapter emits', () => {
  const envelope = JSON.stringify({ result: { content: [{ type: 'text', text }] } });
  expect(
    extractArchiveProposal(envelope, 'mcp.factory-factory-child-workspace.cos_propose_archive')
  ).toEqual(archiveProposalFixture);
});

it('ignores a look-alike tool from another server', () => {
  expect(extractArchiveProposal(text, 'mcp__other-server__cos_propose_archive')).toBeNull();
  expect(extractArchiveProposal(text, 'evil_cos_propose_archive')).toBeNull();
});
