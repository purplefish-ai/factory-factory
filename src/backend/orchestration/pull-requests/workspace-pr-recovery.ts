import type { z } from 'zod';
import type { githubCLIService, prSnapshotService } from '@/backend/services/github';
import type { SessionDataService } from '@/backend/services/session';
import type {
  workspaceDataService,
  workspacePrSnapshotService,
} from '@/backend/services/workspace';
import type {
  workspacePrRecoveryApplyInputSchema,
  workspacePrRecoveryApplyResultSchema,
  workspacePrRecoveryPreviewInputSchema,
  workspacePrRecoveryPreviewResultSchema,
} from '@/shared/workspace-pr-recovery';
import {
  isPRHistoryTool,
  readWorkspacePRCandidates,
  sameRecoveryPR,
} from './workspace-pr-recovery-evidence';

type RecoveryServices = {
  sessionDataService: Pick<
    SessionDataService,
    | 'findAgentSessionsByWorkspaceId'
    | 'findClosedSessionsByWorkspaceId'
    | 'readClosedSessionProviderIdentity'
    | 'readClaudeToolHistory'
  >;
  workspaceDataService: Pick<typeof workspaceDataService, 'findPRRecoveryContext'>;
  workspacePrSnapshotService: Pick<typeof workspacePrSnapshotService, 'findPRAssociationsByUrl'>;
  githubCLIService: Pick<typeof githubCLIService, 'getPRCreationDetails' | 'findRecentlyCreatedPR'>;
  prSnapshotService: Pick<typeof prSnapshotService, 'attachToolDiscoveredPRAndRefresh'>;
};
type Scope = z.infer<typeof workspacePrRecoveryPreviewInputSchema>;
type PreviewResult = z.infer<typeof workspacePrRecoveryPreviewResultSchema>;
type ApplyInput = z.infer<typeof workspacePrRecoveryApplyInputSchema>;
type ApplyResult = z.infer<typeof workspacePrRecoveryApplyResultSchema>;
type Evidence = ReturnType<typeof readWorkspacePRCandidates>[number];
type EvidenceQuery = Parameters<RecoveryServices['sessionDataService']['readClaudeToolHistory']>[0];
type SessionScope = Pick<EvidenceQuery, 'providerSessionId' | 'workingDir' | 'accountId'>;
type WorkspaceContext = NonNullable<
  Awaited<ReturnType<RecoveryServices['workspaceDataService']['findPRRecoveryContext']>>
>;
type Associations = Awaited<
  ReturnType<RecoveryServices['workspacePrSnapshotService']['findPRAssociationsByUrl']>
>;
type Association = NonNullable<ReturnType<Associations['get']>>;
type Candidate = {
  evidence: Evidence;
  workspace: WorkspaceContext;
  association?: Association;
};

const MAX_SESSIONS_PER_WORKSPACE = 50;
const MAX_REQUEST_EVIDENCE = 4000;

async function readSessionScopes(
  sessions: RecoveryServices['sessionDataService'],
  workspaceId: string,
  workingDir: string,
  from: Date,
  to: Date,
  signal: AbortSignal
) {
  const [active, closed] = await Promise.all([
    sessions.findAgentSessionsByWorkspaceId(workspaceId, {
      provider: 'CLAUDE',
      limit: MAX_SESSIONS_PER_WORKSPACE + 1,
      hidePendingProviderHistory: true,
    }),
    sessions.findClosedSessionsByWorkspaceId(workspaceId, MAX_SESSIONS_PER_WORKSPACE + 1, {
      provider: 'CLAUDE',
      from,
      to,
    }),
  ]);
  let complete =
    active.length <= MAX_SESSIONS_PER_WORKSPACE && closed.length <= MAX_SESSIONS_PER_WORKSPACE;
  const scopes = new Map<string, SessionScope>();
  function add(scope: SessionScope) {
    const key = JSON.stringify([
      scope.accountId ?? null,
      scope.providerSessionId,
      scope.workingDir,
    ]);
    scopes.set(key, scope);
  }

  for (const session of active.slice(0, MAX_SESSIONS_PER_WORKSPACE)) {
    if (session.providerSessionId && session.createdAt <= to) {
      add({
        providerSessionId: session.providerSessionId,
        workingDir: session.providerProjectPath ?? workingDir,
        accountId: session.claudeAccountId ?? undefined,
      });
    }
  }
  for (const session of closed.slice(0, MAX_SESSIONS_PER_WORKSPACE)) {
    if (signal.aborted) {
      complete = false;
      break;
    }
    const identity = await sessions
      .readClosedSessionProviderIdentity(session.id, { headerOnly: true })
      .catch(() => null);
    if (!identity) {
      complete = false;
    } else {
      add({
        providerSessionId: identity.providerSessionId,
        workingDir: identity.workingDir,
        accountId: identity.claudeAccountId ?? undefined,
      });
    }
  }
  return { scopes: [...scopes.values()], complete };
}

async function collectCandidates(
  services: RecoveryServices,
  input: Scope,
  signal: AbortSignal,
  selectedIds?: ReadonlySet<string>
) {
  const from = new Date(input.from);
  const to = new Date(input.to);
  // The audit covered unusually long Claude sessions. Stream their history
  // with one request-wide budget so one large workspace cannot cause an
  // unbounded directory scan or keep a recovery request running indefinitely.
  const budget = { bytes: 768 * 1024 * 1024, files: 1024 };
  const workspaces: PreviewResult['workspaces'] = [];
  const candidates: Candidate[] = [];
  let truncated = false;
  for (const id of new Set(input.workspaceIds)) {
    const workspace = await services.workspaceDataService.findPRRecoveryContext(id);
    const status = {
      id,
      historyComplete: true,
      eligible: workspace?.status === 'READY' && !!workspace.worktreePath,
    };
    workspaces.push(status);
    if (!workspace?.worktreePath || signal.aborted || budget.files < 1 || budget.bytes < 1) {
      status.historyComplete = false;
      continue;
    }
    const { scopes, complete } = await readSessionScopes(
      services.sessionDataService,
      id,
      workspace.worktreePath,
      from,
      to,
      signal
    );
    status.historyComplete = complete && scopes.length > 0;
    const evidence: Evidence[] = [];
    for (const scope of scopes) {
      if (
        signal.aborted ||
        budget.files < 1 ||
        budget.bytes < 1 ||
        candidates.length + evidence.length >= MAX_REQUEST_EVIDENCE
      ) {
        status.historyComplete = false;
        truncated = true;
        break;
      }
      const result = await services.sessionDataService.readClaudeToolHistory({
        ...scope,
        from,
        to,
        budget,
        signal,
        includeTool: isPRHistoryTool,
      });
      status.historyComplete &&= result.complete;
      for (const transcript of result.transcripts) {
        const recovered = readWorkspacePRCandidates({
          workspaceId: id,
          workspace,
          providerSessionId: scope.providerSessionId,
          transcript,
        }).filter((row) => !selectedIds || selectedIds.has(row.evidenceId));
        const remaining = MAX_REQUEST_EVIDENCE - candidates.length - evidence.length;
        if (recovered.length > remaining) {
          status.historyComplete = false;
          truncated = true;
        }
        evidence.push(...recovered.slice(0, remaining));
      }
    }
    if (evidence.length > 0) {
      const associations = await services.workspacePrSnapshotService.findPRAssociationsByUrl(id, [
        ...new Set(evidence.map((row) => row.url)),
      ]);
      candidates.push(
        ...evidence.map((row) => ({
          workspace,
          evidence: row,
          association: associations.get(row.url) ?? undefined,
        }))
      );
    }
  }
  return { candidates, workspaces, truncated: truncated || signal.aborted };
}

function recoverable({ workspace }: Candidate) {
  return workspace.worktreePath !== null && workspace.status === 'READY';
}

async function verifyEvidence(
  github: RecoveryServices['githubCLIService'],
  evidence: Evidence,
  signal: AbortSignal
): Promise<boolean> {
  if (evidence.evidence === 'provider_reference' || signal.aborted) {
    return false;
  }
  try {
    if (evidence.evidence === 'exact_head_lookup') {
      const verified = await github.findRecentlyCreatedPR({
        repository: evidence.repository,
        headBranch: evidence.headBranch,
        baseBranch: evidence.baseBranch,
        startedAt: evidence.at,
        completedAt: evidence.completedAt,
        signal,
      });
      return !signal.aborted && verified !== null && sameRecoveryPR(verified, evidence.url);
    }
    const preview = await github.getPRCreationDetails(evidence.repo, evidence.number, signal);
    // GitHub rounds timestamps to whole seconds. The paired command and
    // result supply the URL, so the same start second is admissible here.
    const created = Date.parse(preview.createdAt);
    const first = Math.floor(evidence.at.getTime() / 1000) * 1000;
    return (
      !signal.aborted &&
      sameRecoveryPR(preview.url, evidence.url) &&
      (evidence.headBranch === undefined || evidence.headBranch === preview.headRefName) &&
      (evidence.baseBranch === undefined || evidence.baseBranch === preview.baseRefName) &&
      created >= first &&
      created <= evidence.completedAt.getTime()
    );
  } catch {
    return false;
  }
}

const evidenceRank = { paired_creation: 0, exact_head_lookup: 1, provider_reference: 2 };

function priority({ evidence, association }: Candidate) {
  return evidenceRank[evidence.evidence] + (association ? 3 : 0);
}

function previewIdentity(evidence: Evidence) {
  const { evidenceId, workspaceId, repo, number, url, at, source } = evidence;
  return {
    evidenceId,
    workspaceId,
    repo,
    number,
    url,
    at: at.toISOString(),
    source,
    evidence: evidence.evidence,
  };
}

function orderRecoveryCandidates(rows: Candidate[]) {
  const grouped = new Map<string, Candidate[]>();
  for (const row of rows.sort(
    (a, b) => priority(a) - priority(b) || a.evidence.at.getTime() - b.evidence.at.getTime()
  )) {
    const { evidence } = row;
    const key = JSON.stringify([
      evidence.workspaceId,
      evidence.repo.toLowerCase(),
      evidence.number,
    ]);
    const current = grouped.get(key);
    if (current) {
      current.push(row);
    } else {
      grouped.set(key, [row]);
    }
  }
  return grouped.values();
}

function recoverySignal(signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(180_000);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export async function previewWorkspacePRRecovery(
  services: RecoveryServices,
  input: Scope,
  requestSignal?: AbortSignal
): Promise<PreviewResult> {
  const signal = recoverySignal(requestSignal);
  const batch = await collectCandidates(services, input, signal);
  const candidates: PreviewResult['candidates'] = [];
  let githubChecks = 0;
  let truncated = batch.truncated;
  for (const [first, ...alternatives] of orderRecoveryCandidates(batch.candidates)) {
    if (candidates.length >= input.candidateLimit || signal.aborted) {
      truncated = true;
      break;
    }
    if (!first) {
      continue;
    }
    let { evidence } = first;
    const { association } = first;
    let status: PreviewResult['candidates'][number]['status'];
    if (association) {
      status = association.detachedAt ? 'detached' : 'already_linked';
    } else if (!recoverable(first)) {
      status = 'workspace_unavailable';
    } else {
      status = 'ambiguous';
      const proofs = [first, ...alternatives].filter(
        (row) => row.evidence.evidence !== 'provider_reference'
      );
      for (const proof of proofs) {
        if (githubChecks >= input.candidateLimit * 2 || signal.aborted) {
          truncated = true;
          break;
        }
        githubChecks += 1;
        if (await verifyEvidence(services.githubCLIService, proof.evidence, signal)) {
          status = 'eligible';
          evidence = proof.evidence;
          break;
        }
      }
    }
    candidates.push({ ...previewIdentity(evidence), status });
  }
  return { candidates, truncated, workspaces: batch.workspaces };
}

export async function applyWorkspacePRRecovery(
  services: RecoveryServices,
  input: ApplyInput,
  requestSignal?: AbortSignal
): Promise<ApplyResult> {
  const signal = recoverySignal(requestSignal);
  const batch = await collectCandidates(
    services,
    { ...input, workspaceIds: input.selected.map((row) => row.workspaceId) },
    signal,
    new Set(input.selected.map((row) => row.evidenceId))
  );
  const outcomes: ApplyResult = [];
  for (const selection of input.selected) {
    const row = batch.candidates.find(
      ({ evidence }) =>
        evidence.evidenceId === selection.evidenceId &&
        evidence.workspaceId === selection.workspaceId &&
        evidence.repo.toLowerCase() === selection.repo.toLowerCase() &&
        evidence.number === selection.number &&
        evidence.evidence !== 'provider_reference'
    );
    if (!row) {
      const workspace = batch.workspaces.find(({ id }) => id === selection.workspaceId);
      outcomes.push({
        ...selection,
        outcome: workspace?.eligible ? 'evidence_unavailable' : 'workspace_unavailable',
      });
      continue;
    }
    const { workspace, evidence, association } = row;
    if (association?.detachedAt) {
      outcomes.push({ ...selection, outcome: 'detached', prId: association.id });
    } else if (association) {
      outcomes.push({
        ...selection,
        outcome: 'already_linked',
        prId: association.id,
        syncStatus: association.syncedAt ? 'synced' : 'pending',
      });
    } else if (workspace.status !== 'READY' || !workspace.worktreePath) {
      outcomes.push({ ...selection, outcome: 'workspace_unavailable' });
    } else if (!(await verifyEvidence(services.githubCLIService, evidence, signal))) {
      outcomes.push({ ...selection, outcome: 'evidence_unavailable' });
    } else {
      try {
        const result = await services.prSnapshotService.attachToolDiscoveredPRAndRefresh(
          selection.workspaceId,
          workspace.worktreePath,
          evidence.url,
          () => !signal.aborted
        );
        outcomes.push({ ...selection, ...result });
      } catch {
        outcomes.push({ ...selection, outcome: 'failed' });
      }
    }
  }
  return outcomes;
}

export function createWorkspacePrRecovery(getServices: () => RecoveryServices) {
  return {
    preview: (input: Scope, signal?: AbortSignal) =>
      previewWorkspacePRRecovery(getServices(), input, signal),
    applySelected: (input: ApplyInput, signal?: AbortSignal) =>
      applyWorkspacePRRecovery(getServices(), input, signal),
  };
}
