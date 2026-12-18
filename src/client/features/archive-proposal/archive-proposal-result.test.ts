import { expect, it } from 'vitest';
import { extractArchiveProposal } from './archive-proposal-result';
import { archiveProposalFixture } from './archive-proposal.fixture';

const text = JSON.stringify(archiveProposalFixture);
const TOOL = 'mcp__factory-factory-child-workspace__cos_propose_archive';
const reference = { idleForDays: 14, workspaceIds: ['ws-1', 'ws-2'] };

it('takes only the IDs and threshold, never names or evidence', () => {
  const result = extractArchiveProposal([{ type: 'text', text }], TOOL);
  expect(result).toEqual(reference);
  expect(Object.keys(result ?? {}).sort()).toEqual(['idleForDays', 'workspaceIds']);
});

it('recognizes the dotted name and serialized envelope the Codex adapter emits', () => {
  const envelope = JSON.stringify({ result: { content: [{ type: 'text', text }] } });
  expect(
    extractArchiveProposal(envelope, 'mcp.factory-factory-child-workspace.cos_propose_archive')
  ).toEqual(reference);
  expect(
    extractArchiveProposal(
      [{ type: 'text', text }],
      'factory-factory-child-workspace/cos_propose_archive'
    )
  ).toEqual(reference);
});

it('ignores a look-alike tool from another server and bare names', () => {
  for (const name of [
    'mcp__other-server__cos_propose_archive',
    'evil_cos_propose_archive',
    'cos_propose_archive',
    'Bash',
  ]) {
    expect(extractArchiveProposal([{ type: 'text', text }], name)).toBeNull();
  }
});

it('ignores a proposal nested inside other output', () => {
  const nested = JSON.stringify({ report: { details: archiveProposalFixture } });
  expect(extractArchiveProposal([{ type: 'text', text: nested }], TOOL)).toBeNull();
  const inList = JSON.stringify({ items: [archiveProposalFixture] });
  expect(extractArchiveProposal([{ type: 'text', text: inList }], TOOL)).toBeNull();
});

it('ignores malformed output and a proposal with nothing to archive', () => {
  expect(extractArchiveProposal('plain', TOOL)).toBeNull();
  expect(extractArchiveProposal(JSON.stringify({ type: 'archive_proposal' }), TOOL)).toBeNull();
  const empty = JSON.stringify({ ...archiveProposalFixture, items: [] });
  expect(extractArchiveProposal(empty, TOOL)).toBeNull();
});
