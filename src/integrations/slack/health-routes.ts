import { IncomingMessage, ServerResponse } from 'node:http';
import { CustomRoute } from '@slack/bolt';
import { metrics } from '../../infrastructure/observability/metrics';

export interface HealthRoutesOptions {
  checkDb: () => Promise<boolean>;
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

export function createHealthRoutes(options: HealthRoutesOptions): CustomRoute[] {
  return [
    {
      path: '/health',
      method: ['GET'],
      handler: (_req: IncomingMessage, res: ServerResponse) => {
        sendJson(res, 200, {
          status: 'ok',
          service: 'matrix-slack-bot',
          uptime: process.uptime(),
          timestamp: new Date().toISOString(),
        });
      },
    },
    {
      path: '/ready',
      method: ['GET'],
      handler: async (_req: IncomingMessage, res: ServerResponse) => {
        const dbUp = await options.checkDb().catch(() => false);
        const statusCode = dbUp ? 200 : 503;

        sendJson(res, statusCode, {
          status: dbUp ? 'ready' : 'not_ready',
          checks: {
            database: dbUp ? 'up' : 'down',
          },
          timestamp: new Date().toISOString(),
        });
      },
    },
    {
      path: '/metrics',
      method: ['GET'],
      handler: (_req: IncomingMessage, res: ServerResponse) => {
        sendJson(res, 200, {
          service: 'matrix-slack-bot',
          uptime: process.uptime(),
          counters: metrics.snapshot(),
          timestamp: new Date().toISOString(),
        });
      },
    },
  ];
}
