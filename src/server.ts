import { getEnv, type Env } from './config/env';
import { prisma } from './infrastructure/database/prisma';
import { logger } from './infrastructure/logger/logger';
import { createSlackApp, type SlackAppBundle } from './integrations/slack/slack-app';

export interface RunningServer {
  bundle: SlackAppBundle;
  stop: () => Promise<void>;
}

export async function startServer(customEnv?: Env): Promise<RunningServer> {
  const env = customEnv ?? getEnv();
  const bundle = createSlackApp({ env, logger });

  if (bundle.mode === 'socket') {
    await bundle.app.start();
    logger.info({ port: env.PORT, mode: 'socket' }, 'Slack app started in Socket Mode');
  } else {
    await bundle.app.start(env.PORT);
    logger.info({ port: env.PORT, mode: 'http' }, 'Slack HTTP receiver listening');
  }

  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    logger.info('Shutting down Slack API server...');
    await bundle.app.stop();
    await prisma.$disconnect();
    logger.info('Slack API server stopped cleanly');
  };

  return { bundle, stop };
}

if (require.main === module) {
  startServer()
    .then(({ stop }) => {
      const handleSignal = (signal: string) => {
        logger.info({ signal }, 'Shutdown signal received');
        stop()
          .then(() => process.exit(0))
          .catch((err) => {
            logger.error({ err }, 'Error during graceful shutdown');
            process.exit(1);
          });
      };

      process.on('SIGINT', () => handleSignal('SIGINT'));
      process.on('SIGTERM', () => handleSignal('SIGTERM'));
    })
    .catch((err) => {
      logger.error({ err }, 'Failed to start Slack API server');
      process.exit(1);
    });
}
