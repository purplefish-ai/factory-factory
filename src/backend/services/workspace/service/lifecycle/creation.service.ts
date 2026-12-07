import { ApplicationError } from '@/backend/lib/application-error';
import type { createLogger } from '@/backend/services/logger.service';
import { userSettingsService } from '@/backend/services/settings';
import { projectAccessor } from '@/backend/services/workspace/resources/project.accessor';
import {
  type WorkspaceWithRatchet,
  workspaceAccessor,
} from '@/backend/services/workspace/resources/workspace.accessor';
import { gitOpsService } from '@/backend/services/workspace/service/worktree/git-ops.service';
import { worktreeLifecycleService } from '@/backend/services/workspace/service/worktree/worktree-lifecycle.service';
import type { MessageAttachment } from '@/shared/acp-protocol';
import type { Prisma, SessionProvider } from '@prisma-gen/client';
import { eventWorkspaceSourceSchema, type EventWorkspaceSource } from './event-workspace-source';
import { workspaceStateMachine } from './state-machine.service';

type Logger = ReturnType<typeof createLogger>;

/**
 * Workspace creation source discriminated union.
 * Each source type has specific validation and semantic behavior.
 */
export type WorkspaceCreationSource =
  | {
      type: 'MANUAL';
      projectId: string;
      name: string;
      nameIsGenerated?: boolean;
      description?: string;
      branchName?: string;
      ratchetEnabled?: boolean;
      initialPrompt?: string;
      initialAttachments?: MessageAttachment[];
      startupModePreset?: 'non_interactive' | 'plan';
      provider?: SessionProvider;
      model?: string;
      accessMode?: string;
      codexAccountId?: string;
      claudeAccountId?: string;
      reasoningEffort?: string | null;
      planModeEnabled?: boolean;
    }
  | {
      type: 'RESUME_BRANCH';
      projectId: string;
      branchName: string;
      name?: string;
      description?: string;
      ratchetEnabled?: boolean;
    }
  | {
      type: 'GITHUB_ISSUE';
      projectId: string;
      issueNumber: number;
      issueUrl: string;
      name?: string;
      description?: string;
      ratchetEnabled?: boolean;
      initialPrompt?: string;
      startupModePreset?: 'non_interactive' | 'plan';
      provider?: SessionProvider;
    }
  | {
      type: 'LINEAR_ISSUE';
      projectId: string;
      issueId: string;
      issueIdentifier: string;
      issueUrl: string;
      name?: string;
      description?: string;
      ratchetEnabled?: boolean;
      initialPrompt?: string;
      startupModePreset?: 'non_interactive' | 'plan';
      provider?: SessionProvider;
    }
  | {
      type: 'CHILD_WORKSPACE';
      parentWorkspaceId: string;
      projectId: string;
      name: string;
      description?: string;
      initialPrompt?: string;
      reportBackOn?: string;
    }
  | {
      type: 'PERIODIC_TASK';
      projectId: string;
      periodicTaskId: string;
      name: string;
      description?: string;
      initialPrompt: string;
      ratchetEnabled?: boolean;
    };

/**
 * Service dependencies for workspace creation.
 */
export interface WorkspaceCreationDependencies {
  logger: Logger;
}

type PreparedWorkspaceCreation = {
  preparedInput: {
    projectId: string;
    name: string;
    description?: string;
    branchName?: string;
    githubIssueNumber?: number;
    githubIssueUrl?: string;
    linearIssueId?: string;
    linearIssueIdentifier?: string;
    linearIssueUrl?: string;
    creationSource:
      | 'MANUAL'
      | 'RESUME_BRANCH'
      | 'GITHUB_ISSUE'
      | 'LINEAR_ISSUE'
      | 'PERIODIC_TASK'
      | 'CHILD_WORKSPACE';
    creationMetadata?: Prisma.InputJsonValue;
    defaultSessionProvider?: Prisma.WorkspaceCreateInput['defaultSessionProvider'];
    parentWorkspaceId?: string;
    periodicTaskId?: string;
  };
  initMode?: {
    useExistingBranch: boolean;
  };
};

function hasInitialPrompt(source: { initialPrompt?: string }): source is { initialPrompt: string } {
  return typeof source.initialPrompt === 'string';
}

/**
 * Canonical workspace creation orchestrator.
 *
 * Responsibilities:
 * - Source-specific validation (branch checkout conflicts, etc.)
 * - Ratchet defaulting from user settings
 * - Workspace record creation with source metadata
 * All workspace creation paths (UI, issue intake, branch resume) must
 * flow through this service for consistent behavior.
 */
export class WorkspaceCreationService {
  constructor(private readonly deps: WorkspaceCreationDependencies) {}

  async createEventWorkspaceOnce(input: EventWorkspaceSource): Promise<WorkspaceWithRatchet> {
    const source = eventWorkspaceSourceSchema.parse(input);
    const result = await workspaceAccessor.createEventOnce({
      id: source.reservedWorkspaceId,
      runId: source.runId,
      projectId: source.projectId,
      name: source.name,
      creationSource: 'EVENT_AGENT',
      defaultSessionProvider: source.execution.provider,
      githubIssueNumber: source.issue?.number,
      githubIssueUrl: source.issue?.url,
      creationMetadata: {
        version: 1,
        runId: source.runId,
        reservedSessionId: source.reservedSessionId,
        initialMessageId: source.initialMessageId,
      },
      ratchetEnabled: false,
    });
    if (result.created) {
      workspaceStateMachine.publishCreated(result.workspace);
    }
    return result.workspace;
  }

  /**
   * Create a workspace from a source-discriminated input.
   */
  async create(source: WorkspaceCreationSource): Promise<WorkspaceWithRatchet> {
    if (String(source.type) === 'EVENT_AGENT') {
      throw new ApplicationError('INVALID_INPUT', 'Event sources require createEventWorkspaceOnce');
    }
    this.deps.logger.debug('Creating workspace from source', { sourceType: source.type });

    // Validate and prepare creation based on source type
    const { preparedInput, initMode } = await this.prepareCreation(source);

    // Apply workspace creation defaults from user settings where needed.
    const ratchetEnabled = await this.resolveWorkspaceCreationDefaults(
      'ratchetEnabled' in source ? source.ratchetEnabled : undefined
    );

    // Create workspace record
    const workspace = await workspaceAccessor
      .create({ ...preparedInput, ratchetEnabled })
      .catch(async (error: unknown) => {
        if (error && typeof error === 'object' && 'code' in error && error.code === 'P2025') {
          const project = await projectAccessor.findById(source.projectId);
          if (!project) {
            throw new ApplicationError('NOT_FOUND', `Project not found: ${source.projectId}`, {
              cause: error,
            });
          }
          if (project.isArchived) {
            throw new ApplicationError(
              'PRECONDITION_FAILED',
              'Cannot create a workspace in an archived project',
              { cause: error }
            );
          }
        }
        throw error;
      });

    workspaceStateMachine.publishCreated(workspace);

    // Set initialization mode if resuming existing branch
    if (initMode) {
      await worktreeLifecycleService.setInitMode(workspace.id, initMode.useExistingBranch);
    }

    return workspace;
  }

  /**
   * Prepare workspace creation based on source type.
   * Returns normalized create input and optional init mode for branch resume.
   */
  private async prepareCreation(
    source: WorkspaceCreationSource
  ): Promise<PreparedWorkspaceCreation> {
    switch (source.type) {
      case 'MANUAL':
        return this.prepareManualCreation(source);
      case 'RESUME_BRANCH':
        return await this.prepareResumeBranchCreation(source);
      case 'GITHUB_ISSUE':
        return this.prepareGitHubIssueCreation(source);
      case 'LINEAR_ISSUE':
        return this.prepareLinearIssueCreation(source);
      case 'CHILD_WORKSPACE':
        return await this.prepareChildWorkspaceCreation(source);
      case 'PERIODIC_TASK':
        return this.preparePeriodicTaskCreation(source);
    }
  }

  private prepareManualCreation(
    source: Extract<WorkspaceCreationSource, { type: 'MANUAL' }>
  ): PreparedWorkspaceCreation {
    const metadata: Record<string, unknown> = {};
    if (source.nameIsGenerated && source.initialPrompt?.trim()) {
      metadata.autoGeneratedName = source.name;
    }
    if (hasInitialPrompt(source)) {
      metadata.initialPrompt = source.initialPrompt;
    }
    if (source.initialAttachments && source.initialAttachments.length > 0) {
      metadata.initialAttachments = source.initialAttachments;
    }
    if (source.startupModePreset) {
      metadata.startupModePreset = source.startupModePreset;
    }

    return {
      preparedInput: {
        projectId: source.projectId,
        name: source.name,
        description: source.description,
        branchName: source.branchName,
        defaultSessionProvider: source.provider,
        creationSource: 'MANUAL',
        ...(Object.keys(metadata).length > 0
          ? { creationMetadata: metadata as Prisma.InputJsonValue }
          : {}),
      },
    };
  }

  private async prepareResumeBranchCreation(
    source: Extract<WorkspaceCreationSource, { type: 'RESUME_BRANCH' }>
  ): Promise<PreparedWorkspaceCreation> {
    const project = await projectAccessor.findById(source.projectId);
    if (!project) {
      throw new ApplicationError('NOT_FOUND', `Project not found: ${source.projectId}`);
    }

    const isCheckedOut = await gitOpsService.isBranchCheckedOut(project, source.branchName);
    if (isCheckedOut) {
      throw new ApplicationError(
        'INVALID_INPUT',
        `Branch '${source.branchName}' is already checked out in another worktree.`
      );
    }

    return {
      preparedInput: {
        projectId: source.projectId,
        name: source.name || source.branchName,
        description: source.description,
        branchName: source.branchName,
        creationSource: 'RESUME_BRANCH',
        creationMetadata: {
          resumedBranch: source.branchName,
        },
      },
      initMode: {
        useExistingBranch: true,
      },
    };
  }

  private prepareGitHubIssueCreation(
    source: Extract<WorkspaceCreationSource, { type: 'GITHUB_ISSUE' }>
  ): PreparedWorkspaceCreation {
    const metadata: Record<string, unknown> = {
      issueNumber: source.issueNumber,
      issueUrl: source.issueUrl,
    };
    if (source.startupModePreset) {
      metadata.startupModePreset = source.startupModePreset;
    }
    if (hasInitialPrompt(source)) {
      metadata.initialPrompt = source.initialPrompt;
    }

    return {
      preparedInput: {
        projectId: source.projectId,
        name: source.name || `Issue #${source.issueNumber}`,
        description: source.description,
        githubIssueNumber: source.issueNumber,
        githubIssueUrl: source.issueUrl,
        defaultSessionProvider: source.provider,
        creationSource: 'GITHUB_ISSUE',
        creationMetadata: metadata as Prisma.InputJsonValue,
      },
    };
  }

  private prepareLinearIssueCreation(
    source: Extract<WorkspaceCreationSource, { type: 'LINEAR_ISSUE' }>
  ): PreparedWorkspaceCreation {
    const metadata: Record<string, unknown> = {
      issueId: source.issueId,
      issueIdentifier: source.issueIdentifier,
      issueUrl: source.issueUrl,
    };
    if (source.startupModePreset) {
      metadata.startupModePreset = source.startupModePreset;
    }
    if (hasInitialPrompt(source)) {
      metadata.initialPrompt = source.initialPrompt;
    }

    return {
      preparedInput: {
        projectId: source.projectId,
        name: source.name || source.issueIdentifier,
        description: source.description,
        linearIssueId: source.issueId,
        linearIssueIdentifier: source.issueIdentifier,
        linearIssueUrl: source.issueUrl,
        defaultSessionProvider: source.provider,
        creationSource: 'LINEAR_ISSUE',
        creationMetadata: metadata as Prisma.InputJsonValue,
      },
    };
  }

  private async prepareChildWorkspaceCreation(
    source: Extract<WorkspaceCreationSource, { type: 'CHILD_WORKSPACE' }>
  ): Promise<PreparedWorkspaceCreation> {
    const parent = await workspaceAccessor.findRawById(source.parentWorkspaceId);
    if (!parent) {
      throw new ApplicationError(
        'NOT_FOUND',
        `Parent workspace not found: ${source.parentWorkspaceId}`
      );
    }
    if (parent.status === 'ARCHIVED') {
      throw new ApplicationError(
        'INVALID_INPUT',
        'Cannot create a child workspace under an archived parent'
      );
    }
    if (parent.parentWorkspaceId) {
      throw new ApplicationError(
        'INVALID_INPUT',
        'Child workspaces cannot have children (max depth 1)'
      );
    }

    const metadata: Record<string, unknown> = {
      parentWorkspaceId: source.parentWorkspaceId,
    };
    if (source.initialPrompt) {
      metadata.initialPrompt = source.initialPrompt;
    }
    if (source.reportBackOn) {
      metadata.reportBackOn = source.reportBackOn;
    }

    return {
      preparedInput: {
        projectId: source.projectId,
        name: source.name,
        description: source.description,
        creationSource: 'CHILD_WORKSPACE',
        creationMetadata: metadata as Prisma.InputJsonValue,
        parentWorkspaceId: source.parentWorkspaceId,
      },
    };
  }

  private preparePeriodicTaskCreation(
    source: Extract<WorkspaceCreationSource, { type: 'PERIODIC_TASK' }>
  ): PreparedWorkspaceCreation {
    return {
      preparedInput: {
        projectId: source.projectId,
        periodicTaskId: source.periodicTaskId,
        name: source.name,
        description: source.description,
        creationSource: 'PERIODIC_TASK',
        creationMetadata: { initialPrompt: source.initialPrompt },
      },
    };
  }

  private async resolveWorkspaceCreationDefaults(
    explicitRatchetEnabled?: boolean
  ): Promise<boolean> {
    const settings = await userSettingsService.get();
    return explicitRatchetEnabled ?? settings.ratchetEnabled;
  }
}
