/**
 * Shared WebSocket configuration for frontend components.
 * This centralizes the WebSocket connection settings used by chat and agent-activity hooks.
 */

/** Foreground retries wait 0.5, 1, 2, then 4 seconds, plus up to 25% jitter. */
export const RECONNECT_BASE_DELAY_MS = 500;
const RECONNECT_MAX_DELAY_MS = 4000;

/** Give a busy backend up to 30 s to finish an upgrade unless HTTP proves it is responsive. */
export const CONNECT_TIMEOUT_MS = 30_000;

/**
 * How long a connection must stay open, and answering when the server pings,
 * before the backoff starts again from its shortest delay.
 */
export const STABLE_CONNECTION_MS = 10_000;

/** Keep the slower retry schedule for hidden tabs. Returning to a tab bypasses the wait. */
export function getReconnectDelay(attempt: number, hidden = false): number {
  const initial = hidden ? 1000 : RECONNECT_BASE_DELAY_MS;
  const cap = hidden ? 10_000 : RECONNECT_MAX_DELAY_MS;
  const baseDelay = Math.min(initial * 2 ** attempt, cap);
  return baseDelay * (1 + Math.random() * 0.25);
}

/**
 * Constructs a WebSocket URL for the given endpoint with query parameters.
 * Uses a root-absolute path (e.g. '/chat?...') so the proxy's monkey-patched
 * WebSocket constructor can intercept and prepend the proxy path prefix.
 * Hardcoding ws://host bypasses the proxy tunnel entirely.
 * In development, Vite proxies WebSocket connections to the backend.
 * In production, the backend serves both HTTP and WebSocket on the same port.
 * @param endpoint - The WebSocket endpoint path (e.g., '/chat', '/agent-activity')
 * @param params - Query parameters to append to the URL
 */
export function buildWebSocketUrl(
  endpoint: string,
  params: Record<string, string | undefined>
): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      query.set(key, value);
    }
  }
  const queryString = query.toString();
  return `${endpoint}?${queryString}`;
}
