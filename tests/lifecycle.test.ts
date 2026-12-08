import { describe, it, expect, vi, beforeEach } from 'vitest';
import { parseEnv } from '../src/config/env';

vi.mock('../src/infrastructure/database/prisma', () => ({
  prisma: {
    $connect: vi.fn().mockResolvedValue(undefined),
    $disconnect: vi.fn().mockResolvedValue(undefined),
    $queryRaw: vi.fn().mockResolvedValue([{ '?column?': 1 }]),
  },
  checkDatabaseReadiness: vi.fn().mockResolvedValue(true),
}));

import { prisma } from '../src/infrastructure/database/prisma';
import { startServer } from '../src/server';
import { startWorker } from '../src/worker';

describe('Startup and graceful shutdown lifecycle', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('starts and gracefully stops the HTTP server', async () => {
    const env = parseEnv({
      NODE_ENV: 'test',
      PORT: '0',
      LOG_LEVEL: 'silent',
      SLACK_SOCKET_MODE: 'false',
      SLACK_SIGNING_SECRET: 'test-secret',
      SLACK_BOT_TOKEN: 'xoxb-test-token',
    });

    const running = await startServer(env);
    expect(running.bundle.mode).toBe('http');

    await running.stop();
    expect(prisma.$disconnect).toHaveBeenCalledTimes(1);
  });

  it('starts and gracefully stops the worker process', async () => {
    const env = parseEnv({
      NODE_ENV: 'test',
      LOG_LEVEL: 'silent',
      WORKER_POLL_INTERVAL_MS: '10000',
      MONITORING_ENABLED: 'false',
    });

    const worker = await startWorker(env);
    expect(prisma.$connect).toHaveBeenCalledTimes(1);

    await worker.stop();
    expect(prisma.$disconnect).toHaveBeenCalledTimes(1);
  });
});
