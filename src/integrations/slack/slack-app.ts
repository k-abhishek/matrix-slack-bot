import {
  App,
  Authorize,
  HTTPReceiver,
  LogLevel as BoltLogLevel,
  Logger as BoltLogger,
  SocketModeReceiver,
} from '@slack/bolt';
import type { Logger } from 'pino';
import type { Env } from '../../config/env';
import { checkDatabaseReadiness, prisma } from '../../infrastructure/database/prisma';
import { createCorrelationId, withCorrelation } from '../../infrastructure/logger/logger';
import { metrics } from '../../infrastructure/observability/metrics';
import {
  EventDeduplicationService,
  PrismaEventReceiptStore,
} from '../../infrastructure/reliability/event-deduplication';
import { AuditService } from '../../infrastructure/security/audit.service';
import { TokenVaultService } from '../../infrastructure/security/token-vault';
import { ClerkTokenAuthProvider } from '../agent-platform/agent-auth';
import { HttpAgentPlatformClient } from '../agent-platform/agent-client';
import { PrismaInstallationStore } from './installation-store';
import {
  AuthorizationService,
  PrismaAuthorizationRepository,
} from '../../modules/authorization/authorization.service';
import {
  PrismaSessionRepository,
  SessionService,
} from '../../modules/sessions/session.service';
import { AnalysisService } from '../../modules/analysis/analysis.service';
import { AssistantService } from '../../modules/assistant/assistant.service';
import { ConversationService } from '../../modules/conversations/conversation.service';
import { registerOrgAiCommand, type OnDemandAnalysisHandler } from './commands/org-ai.command';
import { registerAssistantEventHandlers } from './events/assistant-events';
import { createHealthRoutes } from './health-routes';
import { registerNativeAgentHandlers } from './native-agent';
import { registerAnalysisShortcuts } from './shortcuts/analysis-shortcuts';
import { SlackHistoryReader } from './slack-history';
import { formatAnalysisBlocks } from './views/analysis-blocks';
import { registerAppHomeHandlers } from './views/app-home';

export interface SlackAppBundle {
  app: App;
  receiver: HTTPReceiver | SocketModeReceiver;
  mode: 'socket' | 'http';
}

export interface CreateSlackAppOptions {
  env: Env;
  logger: Logger;
  checkDb?: () => Promise<boolean>;
  authorize?: Authorize<boolean>;
  assistantService?: AssistantService;
  onAnalyze?: OnDemandAnalysisHandler;
}

function createBoltLogger(logger: Logger): BoltLogger {
  let level: BoltLogLevel = BoltLogLevel.INFO;
  return {
    debug: (...msgs: unknown[]) => logger.debug({ bolt: msgs }, 'Bolt debug'),
    info: (...msgs: unknown[]) => logger.info({ bolt: msgs }, 'Bolt info'),
    warn: (...msgs: unknown[]) => logger.warn({ bolt: msgs }, 'Bolt warn'),
    error: (...msgs: unknown[]) => logger.error({ bolt: msgs }, 'Bolt error'),
    setLevel: (newLevel: BoltLogLevel) => {
      level = newLevel;
    },
    getLevel: () => level,
    setName: () => {
      // No-op: service name is fixed in Pino base config
    },
  };
}

export function createSlackApp(options: CreateSlackAppOptions): SlackAppBundle {
  const { env, logger } = options;
  const checkDb = options.checkDb ?? checkDatabaseReadiness;
  const customRoutes = createHealthRoutes({ checkDb });
  const boltLogger = createBoltLogger(logger);

  const vault = new TokenVaultService({
    masterKey: env.ENCRYPTION_MASTER_KEY,
    keyId: env.ENCRYPTION_KEY_ID,
    previousKey: env.ENCRYPTION_PREVIOUS_KEY,
    nodeEnv: env.NODE_ENV,
  });
  const auditService = new AuditService(prisma);
  const installationStore = new PrismaInstallationStore({ prisma, vault, audit: auditService });
  const useOAuth = Boolean(
    !options.authorize &&
      !env.SLACK_BOT_TOKEN &&
      env.SLACK_CLIENT_ID &&
      env.SLACK_CLIENT_SECRET
  );
  const oauthConfig = useOAuth
    ? {
        clientId: env.SLACK_CLIENT_ID,
        clientSecret: env.SLACK_CLIENT_SECRET,
        stateSecret: env.SLACK_STATE_SECRET || env.SLACK_SIGNING_SECRET,
        redirectUri: env.SLACK_REDIRECT_URI || undefined,
        installationStore,
      }
    : {};

  const receiver = env.SLACK_SOCKET_MODE
    ? new SocketModeReceiver({
        appToken: env.SLACK_APP_TOKEN,
        logger: boltLogger,
        customRoutes,
        ...oauthConfig,
        installerOptions: {
          port: env.PORT,
        },
        processEventErrorHandler: async ({ error, logger: eventLogger }) => {
          const correlationId = createCorrelationId();
          eventLogger.error('Socket Mode event processing error', {
            correlationId,
            message: error instanceof Error ? error.message : String(error),
          });
          return false;
        },
      })
    : new HTTPReceiver({
        signingSecret: env.SLACK_SIGNING_SECRET,
        signatureVerification: true,
        endpoints: ['/slack/events'],
        logger: boltLogger,
        customRoutes,
        ...oauthConfig,
        dispatchErrorHandler: ({ error, logger: dispatchLogger, response }) => {
          const correlationId = createCorrelationId();
          dispatchLogger.error('Slack HTTP dispatch error', {
            correlationId,
            message: error instanceof Error ? error.message : String(error),
          });
          if (!response.writableEnded) {
            response.writeHead(400, { 'Content-Type': 'application/json; charset=utf-8' });
            response.end(JSON.stringify({ ok: false, error: 'Invalid Slack request', correlationId }));
          }
        },
        processEventErrorHandler: async ({ error, logger: eventLogger, response }) => {
          const correlationId = createCorrelationId();
          eventLogger.error('Slack HTTP event processing error', {
            correlationId,
            message: error instanceof Error ? error.message : String(error),
          });
          if (!response.writableEnded) {
            response.writeHead(500, { 'Content-Type': 'application/json; charset=utf-8' });
            response.end(JSON.stringify({ ok: false, error: 'Internal server error', correlationId }));
          }
          return false;
        },
        unhandledRequestHandler: ({ logger: unhandledLogger, response }) => {
          const correlationId = createCorrelationId();
          unhandledLogger.warn('Unhandled Slack HTTP request', { correlationId });
          if (!response.writableEnded) {
            response.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' });
            response.end(JSON.stringify({ ok: false, error: 'Not found', correlationId }));
          }
        },
      });

  const app = new App({
    token: options.authorize || useOAuth ? undefined : env.SLACK_BOT_TOKEN || undefined,
    authorize: options.authorize,
    receiver,
    logger: boltLogger,
  });

  const authService = new AuthorizationService(new PrismaAuthorizationRepository(prisma));
  const sessionService = new SessionService(new PrismaSessionRepository(prisma));
  const agentClient = new HttpAgentPlatformClient({
    baseUrl: env.AGENT_PLATFORM_BASE_URL,
    timeoutMs: env.AGENT_PLATFORM_TIMEOUT_MS,
    authProvider: new ClerkTokenAuthProvider({
      staticBearerToken: env.AGENT_PLATFORM_CLERK_TOKEN,
    }),
    logger,
  });

  const assistantService =
    options.assistantService ??
    new AssistantService(authService, sessionService, agentClient, logger);

  const defaultOnAnalyze: OnDemandAnalysisHandler = async (params) => {
    const historyReader = new SlackHistoryReader(params.client);
    const conversationService = new ConversationService(authService, historyReader);
    const analysisService = new AnalysisService(
      authService,
      conversationService,
      agentClient,
      logger
    );
    const outcome = await analysisService.analyzeConversation({
      teamId: params.teamId,
      slackUserId: params.slackUserId,
      channelId: params.channelId,
      channelType: params.channelType,
      threadTs: params.threadTs,
      operation: params.operation,
      correlationId: params.correlationId,
    });
    return formatAnalysisBlocks(outcome);
  };

  const onAnalyze = options.onAnalyze ?? defaultOnAnalyze;

  const dedup = new EventDeduplicationService(new PrismaEventReceiptStore(prisma));
  app.use(async ({ body, context, next }) => {
    const eventId = (body as { event_id?: string })?.event_id;
    const eventType = (body as { event?: { type?: string } })?.event?.type || 'unknown';
    const teamId = context.teamId;
    if (eventId && teamId && env.NODE_ENV !== 'test') {
      metrics.inc('events_received');
      const isNew = await dedup.claimEvent(teamId, eventId, eventType);
      if (!isNew) {
        metrics.inc('events_deduplicated');
        return;
      }
    }
    await next();
  });

  app.event('app_uninstalled', async ({ context }) => {
    if (!context.teamId) return;
    await installationStore.deleteInstallation({
      teamId: context.teamId,
      enterpriseId: context.enterpriseId,
      isEnterpriseInstall: false,
    });
    logger.info({ teamId: context.teamId }, 'Slack app uninstalled; installation revoked');
  });

  app.event('tokens_revoked', async ({ context }) => {
    if (!context.teamId) return;
    await installationStore.deleteInstallation({
      teamId: context.teamId,
      enterpriseId: context.enterpriseId,
      isEnterpriseInstall: false,
    });
    logger.info({ teamId: context.teamId }, 'Slack tokens revoked; installation revoked');
  });

  registerAssistantEventHandlers(app, assistantService, logger);
  registerOrgAiCommand(app, {
    assistantService,
    logger,
    onAnalyze,
  });
  registerAnalysisShortcuts(app, {
    authService,
    logger,
    onAnalyze,
  });
  registerAppHomeHandlers(app, {
    authService,
    agentClient,
    assistantService,
    logger,
  });
  registerNativeAgentHandlers(app, {
    enabled: env.NATIVE_AGENT_ENABLED,
    logger,
  });
  registerErrorHandler(app, logger);

  return {
    app,
    receiver,
    mode: env.SLACK_SOCKET_MODE ? 'socket' : 'http',
  };
}

function registerErrorHandler(app: App, baseLogger: Logger): void {
  app.error(async (error) => {
    const log = withCorrelation(baseLogger);
    log.error(
      {
        errorName: error.name,
        message: error.message,
        code: (error as { code?: string }).code,
      },
      'Unhandled Bolt application error'
    );
  });
}
