import { createHash, randomBytes } from 'node:crypto';
import { ApplicationError } from '@/backend/lib/application-error';
import type { CurrentSlackThreadRoute } from '@/backend/services/agent-definition';
import type {
  SlackThreadReadInput,
  SlackThreadReadResult,
  SlackThreadReplyInput,
  SlackThreadReplyResult,
} from '@/shared/slack-thread';
import { slackThreadMcpGrantEnv, slackThreadMcpReplyEnv } from '@/shared/slack-thread';

type Runtime = {
  sessionId: string;
  workspaceId: string;
  incarnationId: string;
  isActive: () => boolean;
};

type Grant = Runtime & { bindingId: string; canReply: boolean };

type SlackThreadAddress = Omit<CurrentSlackThreadRoute, 'workspaceLink'>;
type CurrentSlackThreadBinding = SlackThreadAddress & { ffWorkspaceId: string };

type BindingPorts = {
  readRouteForSession: (sessionId: string) => Promise<CurrentSlackThreadRoute | null>;
  readRouteForRun: (runId: string) => Promise<CurrentSlackThreadRoute | null>;
  readWorkspaceOrigin: (input: { projectId: string; workspaceId: string }) => Promise<{
    origin: {
      projectId: string;
      workspaceId: string;
      runId: string;
      workspaceState: 'LIVE' | 'DELETED';
    };
    workspaceStatus: string | null;
  } | null>;
  findSessionWorkspaceId: (sessionId: string) => Promise<string | null>;
  findSessionOrigin: (sessionId: string) => Promise<{
    sessionId: string;
    runId: string;
    workspaceId: string;
  } | null>;
};

export function createSlackThreadBindingReader(ports: BindingPorts) {
  async function liveWorkspaceId(route: CurrentSlackThreadRoute) {
    if (!route.workspaceLink) {
      return null;
    }
    const { projectId, workspaceId } = route.workspaceLink;
    try {
      const workspace = await ports.readWorkspaceOrigin({ projectId, workspaceId });
      return workspace?.workspaceStatus === 'READY' &&
        workspace.origin.workspaceState === 'LIVE' &&
        workspace.origin.runId === route.runId &&
        workspace.origin.projectId === projectId &&
        workspace.origin.workspaceId === workspaceId
        ? workspaceId
        : null;
    } catch (error) {
      if (error instanceof ApplicationError && error.code === 'NOT_FOUND') {
        return null;
      }
      throw error;
    }
  }

  return {
    async readCurrent(sessionId: string): Promise<CurrentSlackThreadBinding | null> {
      const route = await ports.readRouteForSession(sessionId);
      if (!route?.workspaceLink) {
        return null;
      }
      const { workspaceLink, ...address } = route;
      if ((await ports.findSessionWorkspaceId(sessionId)) !== workspaceLink.workspaceId) {
        return null;
      }
      const origin = await ports.findSessionOrigin(sessionId);
      if (
        origin?.sessionId !== sessionId ||
        origin.runId !== address.runId ||
        origin.workspaceId !== workspaceLink.workspaceId
      ) {
        return null;
      }
      const ffWorkspaceId = await liveWorkspaceId(route);
      return ffWorkspaceId ? { ...address, ffWorkspaceId } : null;
    },

    async readCurrentForRun(runId: string) {
      const route = await ports.readRouteForRun(runId);
      if (!route) {
        return null;
      }
      const { workspaceLink: _workspaceLink, ...address } = route;
      return { ...address, ffWorkspaceId: await liveWorkspaceId(route) };
    },
  };
}

type Ports = {
  readBinding: (sessionId: string) => Promise<CurrentSlackThreadBinding | null>;
  readThread: (input: {
    binding: CurrentSlackThreadBinding;
    after: string;
    limit: number;
  }) => Promise<SlackThreadReadResult>;
  reply: (input: {
    binding: CurrentSlackThreadBinding;
    input: SlackThreadReplyInput;
    authorize: () => Promise<CurrentSlackThreadBinding | null>;
  }) => Promise<SlackThreadReplyResult>;
};

function digest(token: string) {
  return createHash('sha256').update(token).digest('hex');
}

function unavailable() {
  return new ApplicationError('NOT_FOUND', 'Slack thread access is unavailable for this session.');
}

export function createSlackThreadActions(ports: Ports) {
  const grants = new Map<string, Grant>();

  function readGrant(authorization: string | undefined) {
    const token = /^Bearer (ffst_[A-Za-z0-9_-]{43})$/.exec(authorization ?? '')?.[1];
    return token ? grants.get(digest(token)) : undefined;
  }

  async function authorize(
    authorization: string | undefined,
    operation: 'read' | 'reply'
  ): Promise<CurrentSlackThreadBinding | null> {
    const grant = readGrant(authorization);
    if (!grant?.isActive() || (operation === 'reply' && !grant.canReply)) {
      return null;
    }
    const binding = await ports.readBinding(grant.sessionId);
    if (
      binding?.id !== grant.bindingId ||
      binding.ffWorkspaceId !== grant.workspaceId ||
      (operation === 'reply' && !binding.canReply) ||
      readGrant(authorization) !== grant ||
      !grant.isActive()
    ) {
      return null;
    }
    return binding;
  }

  return {
    async prepareMcpGrant(runtime: Runtime) {
      const binding = await ports.readBinding(runtime.sessionId);
      if (!binding || binding.ffWorkspaceId !== runtime.workspaceId) {
        return null;
      }
      const token = `ffst_${randomBytes(32).toString('base64url')}`;
      const key = digest(token);
      grants.set(key, { ...runtime, bindingId: binding.id, canReply: binding.canReply });
      return {
        token,
        canReply: binding.canReply,
        environment: {
          [slackThreadMcpGrantEnv]: token,
          [slackThreadMcpReplyEnv]: binding.canReply ? '1' : '0',
        },
        revoke: () => {
          grants.delete(key);
        },
      };
    },

    async read(authorization: string | undefined, input: SlackThreadReadInput) {
      const binding = await authorize(authorization, 'read');
      if (!binding) {
        throw unavailable();
      }
      const result = await ports.readThread({
        binding,
        after: input.after ?? binding.reactionTs,
        limit: input.limit,
      });
      const current = await authorize(authorization, 'read');
      if (!current || current.id !== binding.id) {
        throw unavailable();
      }
      return result;
    },

    async reply(authorization: string | undefined, input: SlackThreadReplyInput) {
      const binding = await authorize(authorization, 'reply');
      if (!binding) {
        throw unavailable();
      }
      return ports.reply({
        binding,
        input,
        authorize: () => authorize(authorization, 'reply'),
      });
    },
  };
}
