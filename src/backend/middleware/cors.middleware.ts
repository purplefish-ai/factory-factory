import type { NextFunction, Request, Response } from 'express';
import type { AppContext } from '@/backend/app-context';
import { isBrowserOriginAllowed } from '@/backend/lib/request-trust';

/**
 * CORS middleware.
 * Configures Cross-Origin Resource Sharing based on CORS_ALLOWED_ORIGINS env var.
 * The CLI sets this automatically to the frontend origin; fallback defaults are
 * only used when running outside the CLI (e.g., custom deployments).
 * Handles OPTIONS preflight requests.
 *
 * Never sends `Access-Control-Allow-Credentials`. The client calls the API
 * same-origin (including through `ff tailscale`, where Tailscale Serve proxies
 * the page and the API on one HTTPS origin), and this server authenticates
 * nothing with cookies, so credentialed cross-origin reads would only matter
 * to a page that should not have them, for example under `DISABLE_CORS_CHECKS`.
 */
export function createCorsMiddleware(appContext: AppContext) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const corsConfig = appContext.services.configService.getCorsConfig();

    const origin = req.headers.origin;
    if (origin && isBrowserOriginAllowed(origin, corsConfig, req.socket.localPort)) {
      res.header('Access-Control-Allow-Origin', origin);
    }
    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.header(
      'Access-Control-Allow-Headers',
      'Origin, X-Requested-With, Content-Type, Accept, Authorization, trpc-accept'
    );

    if (req.method === 'OPTIONS') {
      res.sendStatus(200);
      return;
    }
    next();
  };
}
