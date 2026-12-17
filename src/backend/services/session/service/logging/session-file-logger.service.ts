/**
 * Session File Logger Service
 *
 * Logs WebSocket events to a per-session file for debugging.
 * Log files are stored in .context/ws-logs/<session-id>.log
 */

import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readdirSync,
  statSync,
  unlinkSync,
  type WriteStream,
} from 'node:fs';
import { join } from 'node:path';
import { configService } from '@/backend/services/config.service';
import { createLogger } from '@/backend/services/logger.service';
import { sessionLogMetadata } from './session-log-metadata';

const logger = createLogger('session-file-logger');

/**
 * Direction icons for log formatting
 */
const DIRECTION_ICONS: Record<string, string> = {
  OUT_TO_CLIENT: '>>> OUT->CLIENT',
  IN_FROM_CLIENT: '<<< IN<-CLIENT',
  FROM_CLAUDE_CLI: '### FROM_CLI',
  INFO: '*** INFO',
};

/**
 * Extracts summary info from a stream event's content block
 */
function extractContentBlockSummary(event: Record<string, unknown>): string {
  const block = event.content_block as Record<string, unknown> | undefined;
  if (!block) {
    return '';
  }
  let summary = ` block_type=${String(block.type ?? 'unknown')}`;
  if (block.name) {
    summary += ` tool=${String(block.name)}`;
  }
  return summary;
}

/**
 * Extracts summary info from a stream event within agent_message data
 */
function extractStreamEventSummary(innerData: Record<string, unknown>): string {
  const event = innerData.event as Record<string, unknown> | undefined;
  if (!event) {
    return '';
  }
  let summary = ` event_type=${String(event.type ?? 'unknown')}`;
  summary += extractContentBlockSummary(event);
  return summary;
}

/**
 * Extracts summary info from a user message with tool_result content
 */
function extractUserMessageSummary(innerData: Record<string, unknown>): string {
  const msg = innerData.message as { content?: Array<{ type?: string }> } | undefined;
  if (!(msg?.content && Array.isArray(msg.content))) {
    return '';
  }
  const types = msg.content.map((c) => c.type).join(',');
  return ` content_types=[${types}]`;
}

/**
 * Extracts summary info from agent_message data based on inner type
 */
function extractClaudeMessageSummary(innerData: Record<string, unknown>): string {
  let summary = ` inner_type=${String(innerData.type ?? 'unknown')}`;

  switch (innerData.type) {
    case 'stream_event':
      summary += extractStreamEventSummary(innerData);
      break;
    case 'user':
      summary += extractUserMessageSummary(innerData);
      break;
    case 'result':
      summary += ` result_present=${innerData.result != null}`;
      break;
  }

  return summary;
}

/**
 * Extracts a summary string from log data for quick scanning
 */
export function extractLogSummary(data: unknown): string {
  if (typeof data !== 'object' || data === null) {
    return '';
  }

  const obj = data as Record<string, unknown>;
  let summary = `type=${String(obj.type ?? 'unknown')}`;

  if (obj.type === 'agent_message' && obj.data) {
    const innerData = obj.data as Record<string, unknown>;
    summary += extractClaudeMessageSummary(innerData);
  }

  return summary;
}

/**
 * State for an active session log
 */
interface SessionLogState {
  logFile: string;
  stream: WriteStream;
  pending: string[];
  flushing: boolean;
  closed: boolean; // Session closed intentionally - no more logs accepted but flush remaining
  errored: boolean; // Stream errored - do not write
  endWhenDone: boolean;
}

/**
 * Logs WebSocket events to a per-session file for debugging.
 * Log files are stored in .context/ws-logs/<session-id>.log
 */
export class SessionFileLogger {
  private enabled: boolean;
  private logDir: string;
  private sessionLogs = new Map<string, SessionLogState>();

  constructor() {
    // Default: only enabled in development unless explicitly overridden
    this.enabled = configService.isDevelopment() || configService.isWsLogsEnabled();
    // Get from config service (which uses WS_LOGS_PATH env var or falls back to .context/ws-logs in cwd)
    this.logDir = configService.getWsLogsPath();
    // Ensure log directory exists only when enabled
    if (this.enabled && !existsSync(this.logDir)) {
      mkdirSync(this.logDir, { recursive: true });
    }
  }

  /**
   * Initialize a log file for a session.
   * Returns early if already initialized to prevent duplicate log files.
   */
  initSession(sessionId: string): void {
    if (!this.enabled) {
      return;
    }
    // Skip if already initialized (prevents duplicate log files when multiple windows connect)
    if (this.sessionLogs.has(sessionId)) {
      return;
    }

    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const safeSessionId = sessionId.replace(/[^a-zA-Z0-9-]/g, '_');
    const logFile = join(this.logDir, `${safeSessionId}_${timestamp}.log`);
    const stream = createWriteStream(logFile, { flags: 'a' });

    // Handle stream errors to prevent crashes - log, mark session as errored, and destroy stream
    stream.on('error', (err) => {
      logger.error('Write stream error', { sessionId, logFile, error: err });
      const state = this.sessionLogs.get(sessionId);
      // Verify this error is for the current session's stream, not a stale one
      if (state?.stream === stream) {
        state.errored = true;
        this.sessionLogs.delete(sessionId);
      }
      // Always destroy this stream to release file descriptor
      stream.destroy();
    });

    this.sessionLogs.set(sessionId, {
      logFile,
      stream,
      pending: [],
      flushing: false,
      closed: false,
      errored: false,
      endWhenDone: false,
    });

    // Write header
    const header = [
      '='.repeat(80),
      `WebSocket Session Log`,
      `Session ID: ${sessionId}`,
      `Started: ${new Date().toISOString()}`,
      `Log File: ${logFile}`,
      '='.repeat(80),
      '',
    ].join('\n');

    stream.write(header);
    logger.info('Created log file', { sessionId, logFile });
  }

  /**
   * Log a message to the session's log file
   */
  log(
    sessionId: string,
    direction: 'OUT_TO_CLIENT' | 'IN_FROM_CLIENT' | 'FROM_CLAUDE_CLI' | 'INFO',
    data: unknown
  ): void {
    if (!this.enabled) {
      return;
    }

    const logState = this.sessionLogs.get(sessionId);
    if (!logState || logState.closed || logState.errored) {
      return;
    }

    const timestamp = new Date().toISOString();
    const directionIcon = DIRECTION_ICONS[direction] ?? '*** INFO';
    const summary = extractLogSummary(data);

    const logEntry = [
      '-'.repeat(80),
      `[${timestamp}] ${directionIcon}`,
      `Summary: ${summary}`,
      'Metadata:',
      JSON.stringify(sessionLogMetadata(data), null, 2),
      '',
    ].join('\n');

    logState.pending.push(logEntry);
    this.flushAsync(sessionId, logState);
  }

  /**
   * Close a session's log file
   */
  closeSession(sessionId: string): void {
    if (!this.enabled) {
      return;
    }

    const logState = this.sessionLogs.get(sessionId);
    if (logState && !logState.closed) {
      const footer = [
        '',
        '='.repeat(80),
        `Session ended: ${new Date().toISOString()}`,
        '='.repeat(80),
      ].join('\n');

      logState.pending.push(footer);
      logState.closed = true;
      // Store endWhenDone in state to avoid race condition when flush is already in progress
      logState.endWhenDone = true;
      this.flushAsync(sessionId, logState);
    }
  }

  /**
   * Close all active session logs (called during shutdown)
   */
  cleanup(): void {
    for (const sessionId of this.sessionLogs.keys()) {
      this.closeSession(sessionId);
    }
  }

  /**
   * Delete log files older than maxAgeDays (default 7 days)
   */
  cleanupOldLogs(maxAgeDays: number = 7): void {
    if (!this.enabled) {
      return;
    }
    try {
      if (!existsSync(this.logDir)) {
        return;
      }

      const files = readdirSync(this.logDir);
      const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;
      let deletedCount = 0;

      for (const file of files) {
        const filePath = join(this.logDir, file);
        try {
          const stat = statSync(filePath);
          if (stat.mtimeMs < cutoff) {
            unlinkSync(filePath);
            deletedCount++;
          }
        } catch {
          // Ignore individual file errors
        }
      }

      if (deletedCount > 0) {
        logger.info('Cleaned up old log files', { deletedCount, maxAgeDays });
      }
    } catch (error) {
      logger.error('Failed to cleanup old logs', { error });
    }
  }

  private flushAsync(sessionId: string, logState: SessionLogState): void {
    if (logState.flushing) {
      return;
    }
    logState.flushing = true;

    const flush = () => {
      // Check if stream has errored before writing
      if (logState.errored) {
        logState.flushing = false;
        return;
      }

      while (logState.pending.length > 0) {
        const chunk = logState.pending.shift();
        if (!chunk) {
          continue;
        }
        const canContinue = logState.stream.write(chunk);
        if (!canContinue) {
          // Set up drain handler and error handler to avoid getting stuck
          const onDrain = () => {
            logState.stream.removeListener('error', onError);
            logState.flushing = false;
            this.flushAsync(sessionId, logState);
          };
          const onError = () => {
            logState.stream.removeListener('drain', onDrain);
            logState.flushing = false;
            // Error handler already handles cleanup
          };
          logState.stream.once('drain', onDrain);
          logState.stream.once('error', onError);
          return;
        }
      }

      logState.flushing = false;

      // Read endWhenDone from state to avoid race condition
      if (logState.endWhenDone && logState.pending.length === 0) {
        logState.stream.end(() => {
          this.sessionLogs.delete(sessionId);
          logger.info('Closed log file', { sessionId, logFile: logState.logFile });
        });
      }
    };

    setImmediate(flush);
  }
}

/**
 * Singleton instance for use in handlers
 */
export const sessionFileLogger = new SessionFileLogger();
