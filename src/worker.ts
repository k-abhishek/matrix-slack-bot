import os from 'node:os';
import { WebClient } from '@slack/web-api';
import { getEnv, type Env } from './config/env';
import { prisma } from './infrastructure/database/prisma';
import { PrismaJobQueueRepository, WorkerRunner } from './infrastructure/jobs/job-queue';
import { logger } from './infrastructure/logger/logger';
import { ClerkTokenAuthProvider } from './integrations/agent-platform/agent-auth';
import { HttpAgentPlatformClient } from './integrations/agent-platform/agent-client';
import { SlackHistoryReader } from './integrations/slack/slack-history';
import { SlackWebNotificationSender } from './integrations/slack/slack-notifier';
import { AnalysisService } from './modules/analysis/analysis.service';
import {
  AuthorizationService,
  PrismaAuthorizationRepository,
} from './modules/authorization/authorization.service';
import { ConversationService } from './modules/conversations/conversation.service';
import {
  MONITOR_ANALYZE_JOB_TYPE,
  MonitoringService,
  PrismaMonitoringRepository,
  type MonitoringJobPayload,
} from './modules/monitoring/monitoring.service';

export interface RunningWorker {
  stop: () => Promise<void>;
}

export async function startWorker(customEnv?: Env): Promise<RunningWorker> {
  const env = customEnv ?? getEnv();
  await prisma.$connect();

  let runner: WorkerRunner | null = null;
  if (env.MONITORING_ENABLED) {
    const authRepo = new PrismaAuthorizationRepository(prisma);
    const authService = new AuthorizationService(authRepo);
    const monitoringRepo = new PrismaMonitoringRepository(prisma);
    const jobQueue = new PrismaJobQueueRepository(prisma);
    const agentClient = new HttpAgentPlatformClient({
      baseUrl: env.AGENT_PLATFORM_BASE_URL,
      timeoutMs: env.AGENT_PLATFORM_TIMEOUT_MS,
      authProvider: new ClerkTokenAuthProvider({
        staticBearerToken: env.AGENT_PLATFORM_CLERK_TOKEN,
      }),
      logger,
    });

    const resolveBotToken = async () => env.SLACK_BOT_TOKEN || null;
    const notificationSender = new SlackWebNotificationSender(resolveBotToken);

    const monitoringService = new MonitoringService({
      globalEnabled: env.MONITORING_ENABLED,
      defaultDebounceSeconds: env.MONITORING_DEFAULT_DEBOUNCE_SECONDS,
      monitoringRepo,
      authRepo,
      authService,
      jobQueue,
      analysisService: new AnalysisService(
        authService,
        new ConversationService(
          authService,
          new SlackHistoryReader(new WebClient(env.SLACK_BOT_TOKEN || undefined))
        ),
        agentClient,
        logger
      ),
      notificationSender,
      logger,
    });

    runner = new WorkerRunner({
      workerId: `${os.hostname()}-${process.pid}`,
      queue: jobQueue,
      leaseTimeoutMs: env.WORKER_LEASE_TIMEOUT_MS,
      logger,
      handlers: {
        [MONITOR_ANALYZE_JOB_TYPE]: async (job) => {
          await monitoringService.executeMonitoringJob(
            job.payload as unknown as MonitoringJobPayload
          );
        },
      },
    });
  }

  logger.info(
    {
      monitoringEnabled: env.MONITORING_ENABLED,
      pollIntervalMs: env.WORKER_POLL_INTERVAL_MS,
    },
    env.MONITORING_ENABLED
      ? 'Slack background worker started with monitoring enabled'
      : 'Slack background worker foundation started (monitoring jobs disabled until Phase 5)'
  );

  const timer = setInterval(() => {
    if (runner) {
      runner.processOnce().catch((err) => {
        logger.error(
          { message: err instanceof Error ? err.message : String(err) },
          'Worker poll cycle failed'
        );
      });
    } else {
      logger.debug('Worker idle heartbeat (monitoring disabled)');
    }
  }, env.WORKER_POLL_INTERVAL_MS);

  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    if (runner) {
      await runner.stop();
    }
    logger.info('Shutting down Slack background worker...');
    await prisma.$disconnect();
    logger.info('Slack background worker stopped cleanly');
  };

  return { stop };
}

if (require.main === module) {
  startWorker()
    .then(({ stop }) => {
      const handleSignal = (signal: string) => {
        logger.info({ signal }, 'Worker shutdown signal received');
        stop()
          .then(() => process.exit(0))
          .catch((err) => {
            logger.error({ err }, 'Error during worker shutdown');
            process.exit(1);
          });
      };

      process.on('SIGINT', () => handleSignal('SIGINT'));
      process.on('SIGTERM', () => handleSignal('SIGTERM'));
    })
    .catch((err) => {
      logger.error({ err }, 'Failed to start Slack background worker');
      process.exit(1);
    });
}
