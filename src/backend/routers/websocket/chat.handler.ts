/**
 * Chat WebSocket Handler
 *
 * Handles WebSocket connections for Claude CLI chat sessions.
 * Manages session lifecycle, message forwarding, and tool interception.
 *
 * This is the entry point that delegates to specialized services:
 * - ChatConnectionRegistry: Connection tracking and session fan-out (WS adapter)
 * - ChatEventForwarderService: Client event setup and interactive request routing
 * - Chat message router: Transport-owned command composition and dispatch
 */

import { randomUUID } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import type { RawData, WebSocket } from 'ws';
import type { AppContext } from '@/backend/app-context';
import { toError } from '@/backend/lib/error-utils';
import { sendStateful } from '@/backend/lib/websocket-send';
import { ChatMessageSchema } from '@/backend/schemas/websocket';
import type { SessionCommandOutcome } from '@/backend/services/session';
import { applySessionCommandOutcome } from './chat-command-adapter';
import {
  attachChatTransport,
  type ConnectionInfo,
  getChatConnectionRegistryForApplication,
} from './chat-connection-registry';
import { createChatMessageRouterForApplication } from './chat-message-router';
import { parseWebSocketMessage, serializeChatFrame } from './message-utils';
import { createWebSocketUpgradeHandler, sendBadRequest } from './upgrade-utils';

// ============================================================================
// Chat Upgrade Handler Factory
// ============================================================================

export function createChatUpgradeHandler(appContext: AppContext) {
  const {
    acpRuntimeManager,
    chatEventForwarderService,
    chatImageStore,
    configService,
    createLogger,
    sessionFileLogger,
    sessionEventBus,
    sessionDomainService,
  } = appContext.services;
  const chatMessageRouter = createChatMessageRouterForApplication(appContext.services);
  const chatConnectionRegistry = getChatConnectionRegistryForApplication(appContext);

  const logger = createLogger('chat-handler');
  const DEBUG_CHAT_WS = configService.getDebugConfig().chatWebSocket;
  let isInitialized = false;

  function ensureInitialized(): void {
    if (isInitialized) {
      return;
    }
    isInitialized = true;

    // Bridge session domain events onto chat WebSocket connections
    attachChatTransport(
      { chatImageStore, configService, createLogger, sessionEventBus, sessionFileLogger },
      chatConnectionRegistry
    );
  }

  // ==========================================================================
  // Security Validation
  // ==========================================================================

  function validateWorkingDir(workingDir: string): string | null {
    if (workingDir.includes('..')) {
      return null;
    }

    if (!workingDir.startsWith('/')) {
      return null;
    }

    const normalized = resolve(workingDir);

    if (!existsSync(normalized)) {
      return null;
    }

    let realPath: string;
    try {
      realPath = realpathSync(normalized);
    } catch {
      return null;
    }

    let worktreeBaseDir: string;
    try {
      worktreeBaseDir = realpathSync(configService.getWorktreeBaseDir());
    } catch {
      return null;
    }
    if (!realPath.startsWith(`${worktreeBaseDir}/`) && realPath !== worktreeBaseDir) {
      return null;
    }

    return realPath;
  }

  function sendChatError(ws: WebSocket, dbSessionId: string | null, message: string): void {
    const errorResponse = { type: 'error' as const, message };
    sendStateful(ws, serializeChatFrame(errorResponse), logger, 'chat error', {
      onFlushed: (error) => {
        if (!error && dbSessionId) {
          sessionFileLogger.log(dbSessionId, 'OUT_TO_CLIENT', errorResponse);
        }
      },
    });
  }

  // ==========================================================================
  // Chat Upgrade Handler
  // ==========================================================================

  ensureInitialized();

  return createWebSocketUpgradeHandler({
    connectionName: 'chat WebSocket',
    configService,
    logger,
    authorize: ({ url, socket }) => {
      const connectionId = url.searchParams.get('connectionId') || `conn-${randomUUID()}`;
      const dbSessionId = url.searchParams.get('sessionId') || null;
      const rawWorkingDir = url.searchParams.get('workingDir');

      const workingDir = rawWorkingDir ? validateWorkingDir(rawWorkingDir) : null;
      if (rawWorkingDir && !workingDir) {
        logger.warn('Invalid workingDir rejected', { rawWorkingDir, dbSessionId, connectionId });
        sendBadRequest(socket, 'Invalid workingDir');
        return null;
      }

      return { connectionId, dbSessionId, workingDir };
    },
    onOpen: (ws, { auth }) => {
      const { connectionId, dbSessionId, workingDir } = auth;

      logger.info('Chat WebSocket connection established', {
        connectionId,
        dbSessionId,
      });

      // Set up workspace notification forwarding (idempotent)
      chatEventForwarderService.setupWorkspaceNotifications();

      // Only initialize file logging if we have a session
      if (dbSessionId) {
        sessionFileLogger.initSession(dbSessionId);
        sessionFileLogger.log(dbSessionId, 'INFO', {
          event: 'connection_established',
          connectionId,
          dbSessionId,
          workingDir,
        });
      }

      const existingConnection = chatConnectionRegistry.get(connectionId);
      if (existingConnection) {
        if (DEBUG_CHAT_WS) {
          logger.info('[Chat WS] Closing existing connection', {
            connectionId,
            oldDbSessionId: existingConnection.dbSessionId,
          });
        }
        existingConnection.ws.close(1000, 'New connection replacing old one');
      }

      const connectionInfo: ConnectionInfo = {
        ws,
        dbSessionId,
        workingDir,
      };
      chatConnectionRegistry.register(connectionId, connectionInfo);
      let inFlightMessageCount = 0;
      let disconnected = false;

      const releaseSessionIfDisconnectedAndInactive = (): void => {
        if (!disconnected || inFlightMessageCount > 0 || !dbSessionId) {
          return;
        }
        const isIdle = () =>
          !acpRuntimeManager.isSessionRunning(dbSessionId) &&
          chatConnectionRegistry.countViewers(dbSessionId) === 0;
        if (isIdle()) {
          // Kept for a grace period, so switching back replays it without reading history.
          sessionDomainService.releaseViewerless(dbSessionId, isIdle);
        }
      };

      if (DEBUG_CHAT_WS) {
        const viewingCount = chatConnectionRegistry.countViewers(dbSessionId);
        logger.info('[Chat WS] Connection registered', {
          connectionId,
          dbSessionId,
          totalConnectionsViewingSession: viewingCount,
        });
      }

      // Session hydration is handled by explicit load_session from the client.

      const handleMessage = async (data: RawData): Promise<void> => {
        if (disconnected || chatConnectionRegistry.get(connectionId)?.ws !== ws) {
          return;
        }
        inFlightMessageCount += 1;
        try {
          const message = parseWebSocketMessage(ChatMessageSchema, data, logger, 'chat message', {
            connectionId,
          });
          if (!message) {
            sendChatError(ws, dbSessionId, 'Invalid message format');
            return;
          }
          if (message.type === 'load_session') {
            chatConnectionRegistry.expectReplay(ws, message.loadRequestId);
            chatConnectionRegistry.offerCachedMetadata(ws, message.cachedMetadata);
          }
          if (dbSessionId) {
            sessionFileLogger.log(
              dbSessionId,
              'IN_FROM_CLIENT',
              message.type === 'queue_message' || message.type === 'user_input'
                ? { type: message.type }
                : message
            );
          }
          const replyToRequester = (outcome: SessionCommandOutcome) =>
            applySessionCommandOutcome(
              {
                send: (payload) => {
                  sendStateful(ws, payload, logger, 'chat command reply');
                },
              },
              outcome
            );
          const outcome = await chatMessageRouter.handleMessage(
            dbSessionId,
            workingDir ?? '',
            message,
            replyToRequester
          );
          replyToRequester(outcome);
        } catch (error) {
          logger.error('Error handling chat message', toError(error));
          sendChatError(ws, dbSessionId, 'Invalid message format');
        } finally {
          inFlightMessageCount = Math.max(0, inFlightMessageCount - 1);
          releaseSessionIfDisconnectedAndInactive();
        }
      };
      ws.on('message', (data) => {
        void handleMessage(data).catch((error: unknown) => {
          logger.error('Unhandled chat message failure', toError(error));
        });
      });

      ws.on('close', () => {
        logger.info('Chat WebSocket connection closed', { connectionId, dbSessionId });

        // Only unregister if this connection is still the active one for this connectionId
        // This prevents a race condition where a reconnected client gets unregistered
        // when the old connection's close event fires
        const current = chatConnectionRegistry.get(connectionId);
        if (current?.ws === ws) {
          chatConnectionRegistry.unregister(connectionId);
          if (dbSessionId) {
            sessionFileLogger.log(dbSessionId, 'INFO', {
              event: 'connection_closed',
              connectionId,
            });
            if (chatConnectionRegistry.countViewers(dbSessionId) === 0) {
              sessionFileLogger.closeSession(dbSessionId);
            }
          }
          disconnected = true;
          releaseSessionIfDisconnectedAndInactive();
        }
      });

      ws.on('error', (error) => {
        logger.error('Chat WebSocket error', error);
        if (dbSessionId) {
          sessionFileLogger.log(dbSessionId, 'INFO', {
            event: 'connection_error',
            connectionId,
            error: error.message,
          });
        }
      });
    },
  });
}

export type { ChatMessageInput } from '@/backend/schemas/websocket';
export type { ConnectionInfo } from './chat-connection-registry';
