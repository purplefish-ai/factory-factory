import { createHash } from 'node:crypto';
import { join, resolve } from 'node:path';
import { getGithubMcpCreatedPrUrl } from '@/backend/interceptors/github-mcp-pr-result';
import {
  canCorroborateShellPRCreate,
  SHELL_PR_CORROBORATION_WINDOW_MS,
  shellCreatedPrUrls,
  shellExactHeadPRView,
  shellPRCreationCoordinates,
  shellPRCreateIntent,
  shellPRCreateReportedFailure,
} from '@/backend/interceptors/shell-pr-result';
import type { ToolEvent } from '@/backend/interceptors/types';
import type { SessionDataService } from '@/backend/services/session';
import type { workspaceDataService } from '@/backend/services/workspace';
import { parseGitHubPRLink } from '@/shared/github-pr-preview';
import type { GithubRepo } from '@/shared/github-url';

type WorkspaceContext = NonNullable<
  Awaited<ReturnType<(typeof workspaceDataService)['findPRRecoveryContext']>>
>;
type Transcript = Awaited<
  ReturnType<SessionDataService['readClaudeToolHistory']>
>['transcripts'][number];
type Tool = Transcript['tools'][number];

type EvidenceProof =
  | { evidence: 'paired_creation'; completedAt: Date; headBranch?: string; baseBranch?: string }
  | {
      evidence: 'exact_head_lookup';
      completedAt: Date;
      repository: GithubRepo;
      headBranch: string;
      baseBranch: string;
    }
  | { evidence: 'provider_reference' };
type CandidateIdentity = {
  evidenceId: string;
  workspaceId: string;
  repo: string;
  number: number;
  url: string;
  at: Date;
  source: 'claude_session' | 'native_claude_subagent';
};
type SavedCandidate = CandidateIdentity & EvidenceProof;

type TranscriptScope = {
  workspaceId: string;
  workspace: WorkspaceContext;
  providerSessionId: string;
  transcript: Transcript;
};

export function isPRHistoryTool(name: string, input: Record<string, unknown>) {
  return (
    name === 'mcp__github__create_pull_request' ||
    name === 'github_create_pull_request' ||
    (name === 'Bash' &&
      typeof input.command === 'string' &&
      input.command.includes('gh') &&
      /\b(?:create|view|pulls)\b/.test(input.command))
  );
}

function toolEvent(tool: Tool): ToolEvent {
  const name =
    tool.name === 'mcp__github__create_pull_request' ? 'mcp.github.create_pull_request' : tool.name;
  return {
    toolUseId: tool.id,
    toolName: name,
    input: { command: tool.input.command },
    output: { content: tool.content, isError: tool.isError },
  };
}

function canonicalPR(url: string) {
  const link = parseGitHubPRLink(url);
  return link && url === `https://github.com/${link.repo}/pull/${link.number}` ? link : null;
}

export function sameRecoveryPR(left: string, right: string) {
  const a = canonicalPR(left);
  const b = canonicalPR(right);
  return !!a && !!b && a.number === b.number && a.repo.toLowerCase() === b.repo.toLowerCase();
}

function pairedUrls(event: ToolEvent) {
  const standard = shellCreatedPrUrls(event);
  if (standard.length > 0 || !event.output) {
    return standard;
  }

  // GitHub CLI may print a watch hint with the new URL instead of a URL-only
  // line. Run the same creation-command parser with only the hint's URL.
  const hints = Array.from(
    event.output.content.matchAll(
      /^\s+gh event listen --resource (https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+) --event /gm
    ),
    (match) => match[1]
  );
  const linked = [...new Set(hints)].filter((url): url is string => url !== undefined);
  return linked.length === 1
    ? shellCreatedPrUrls({ ...event, output: { ...event.output, content: linked[0] ?? '' } })
    : [];
}

function pairedEvidence(tool: Tool) {
  const event = toolEvent(tool);
  const mcpUrl = getGithubMcpCreatedPrUrl(event);
  const proof = { evidence: 'paired_creation' as const, completedAt: tool.completedAt };
  if (mcpUrl) {
    return [{ url: mcpUrl, proof }];
  }
  if (shellPRCreateReportedFailure(tool.content)) {
    return [];
  }
  const coordinates = shellPRCreationCoordinates(event);
  if (!coordinates) {
    return [];
  }
  const explicitRepo = coordinates.repo?.toLowerCase();
  return pairedUrls(event)
    .filter((url) => !explicitRepo || canonicalPR(url)?.repo.toLowerCase() === explicitRepo)
    .map((url) => ({
      url,
      proof: { ...proof, headBranch: coordinates.headBranch, baseBranch: coordinates.baseBranch },
    }));
}

function exactHeadEvidence(scope: TranscriptScope, create: Tool, lookup: Tool | undefined) {
  if (
    !lookup ||
    lookup.sequence !== create.sequence + 1 ||
    lookup.startedAt.getTime() - create.completedAt.getTime() > SHELL_PR_CORROBORATION_WINDOW_MS ||
    lookup.startedAt < create.completedAt ||
    !create.workingDir ||
    lookup.workingDir !== create.workingDir
  ) {
    return null;
  }
  const creation = toolEvent(create);
  if (!canCorroborateShellPRCreate(creation.output, create.startedAt, create.completedAt)) {
    return null;
  }
  const intent = shellPRCreateIntent(creation, { allowImplicitRepository: true });
  const result = shellExactHeadPRView(toolEvent(lookup));
  const { worktreePath, project } = scope.workspace;
  const { subagentId } = scope.transcript;
  if (
    !intent ||
    !result ||
    result.headBranch !== intent.headBranch ||
    !project.githubOwner ||
    !project.githubRepo
  ) {
    return null;
  }

  const cwd = resolve(create.workingDir);
  const nativeWorktree = subagentId && join(project.repoPath, '.claude', 'worktrees', subagentId);
  const repository = { owner: project.githubOwner, repo: project.githubRepo };
  if (
    !(cwd === worktreePath || cwd === nativeWorktree) ||
    (intent.directory !== null && intent.directory !== cwd) ||
    canonicalPR(result.url)?.repo.toLowerCase() !==
      `${repository.owner}/${repository.repo}`.toLowerCase() ||
    (intent.repo &&
      `${intent.repo.owner}/${intent.repo.repo}`.toLowerCase() !==
        `${repository.owner}/${repository.repo}`.toLowerCase())
  ) {
    return null;
  }
  return {
    url: result.url,
    proof: {
      evidence: 'exact_head_lookup' as const,
      completedAt: create.completedAt,
      repository,
      headBranch: intent.headBranch,
      baseBranch: intent.baseBranch,
    },
  };
}

/** Reduce bounded provider history to PR identities and validation inputs. */
export function readWorkspacePRCandidates(scope: TranscriptScope): SavedCandidate[] {
  const { transcript, providerSessionId, workspaceId, workspace } = scope;
  const { githubOwner, githubRepo } = workspace.project;
  const configuredRepo =
    githubOwner && githubRepo ? `${githubOwner}/${githubRepo}`.toLowerCase() : null;
  const candidates: SavedCandidate[] = [];
  function addCandidate(url: string, at: Date, reference: string, proof: EvidenceProof) {
    const link = canonicalPR(url);
    if (!link) {
      return;
    }
    const scopedProof: EvidenceProof =
      link.repo.toLowerCase() === configuredRepo ? proof : { evidence: 'provider_reference' };
    const evidenceId = createHash('sha256')
      .update(
        JSON.stringify([
          workspaceId,
          workspace.worktreePath,
          providerSessionId,
          transcript.subagentId,
          reference,
          url,
          at,
          scopedProof,
        ])
      )
      .digest('hex');
    candidates.push({
      ...link,
      ...scopedProof,
      evidenceId,
      workspaceId,
      url,
      at,
      source: transcript.subagentId ? 'native_claude_subagent' : 'claude_session',
    });
  }
  for (const [index, tool] of transcript.tools.entries()) {
    const duration = tool.completedAt.getTime() - tool.startedAt.getTime();
    if (tool.isError || duration < 0 || duration > 15 * 60_000) {
      continue;
    }
    const paired = pairedEvidence(tool);
    for (const { url, proof } of paired) {
      addCandidate(url, tool.startedAt, tool.id, proof);
    }
    if (paired.length === 0) {
      const proof = exactHeadEvidence(scope, tool, transcript.tools[index + 1]);
      if (proof) {
        addCandidate(proof.url, tool.startedAt, tool.id, proof.proof);
      }
    }
  }
  for (const { url, at } of transcript.references) {
    addCandidate(url, at, url, { evidence: 'provider_reference' });
  }
  return candidates;
}
