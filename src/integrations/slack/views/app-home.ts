import type { App } from '@slack/bolt';
import type { KnownBlock, View } from '@slack/types';
import type { Logger } from 'pino';
import { createCorrelationId, withCorrelation } from '../../../infrastructure/logger/logger';
import type {
  AgentPlatformClient,
  PlatformAgentSummary,
} from '../../agent-platform/agent.types';
import type { AssistantService } from '../../../modules/assistant/assistant.service';
import type { AuthorizationService } from '../../../modules/authorization/authorization.service';
import { AppError } from '../../../shared/errors/app-error';

export interface AppHomeViewParams {
  authorized: boolean;
  teamId: string;
  workspaceId?: string;
  platformUserId?: string;
  agents?: PlatformAgentSummary[];
  errorNotice?: string;
}

export function buildAppHomeView(params: AppHomeViewParams): View {
  const blocks: KnownBlock[] = [
    {
      type: 'header',
      text: { type: 'plain_text', text: 'Matrix AI Assistant', emoji: true },
    },
    {
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: 'Welcome to *Matrix AI* — your organization AI assistant. Mention `@Matrix AI` in any invited channel, send a direct message, use `/org-ai ask <question>`, or use message shortcuts.',
      },
    },
    { type: 'divider' },
  ];

  if (!params.authorized) {
    blocks.push({
      type: 'section',
      text: {
        type: 'mrkdwn',
        text: `*Account Linking Required*\n${params.errorNotice || 'Your Slack account is not yet linked to an authorized Matrix workspace user.'}`,
      },
    });
    return { type: 'home', blocks };
  }

  blocks.push(
    {
      type: 'section',
      text: { type: 'mrkdwn', text: '*Quick Actions*' },
    },
    {
      type: 'actions',
      elements: [
        {
          type: 'button',
          text: { type: 'plain_text', text: 'Ask Matrix AI', emoji: true },
          style: 'primary',
          action_id: 'app_home_open_ask_modal',
        },
        {
          type: 'button',
          text: { type: 'plain_text', text: 'Refresh', emoji: true },
          action_id: 'app_home_refresh',
        },
      ],
    },
    { type: 'divider' },
    {
      type: 'section',
      fields: [
        { type: 'mrkdwn', text: `*Workspace:*\n\`${params.workspaceId}\`` },
        { type: 'mrkdwn', text: `*Slack Team:*\n\`${params.teamId}\`` },
        { type: 'mrkdwn', text: '*Delivery Preference:*\nPrivate (ephemeral / DM)' },
        { type: 'mrkdwn', text: '*Automatic Monitoring:*\nDisabled (available in Phase 5)' },
      ],
    }
  );

  if (params.agents && params.agents.length > 0) {
    const agentLines = params.agents
      .slice(0, 5)
      .map((a) => `• *${a.name}* (\`${a.slug}\`) — ${a.visibility}`)
      .join('\n');
    blocks.push(
      { type: 'divider' },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: `*Available Platform Agents:*\n${agentLines}`,
        },
      }
    );
  } else {
    blocks.push(
      { type: 'divider' },
      {
        type: 'section',
        text: {
          type: 'mrkdwn',
          text: '*Active Assistant:*\nDefault Matrix Assistant',
        },
      }
    );
  }

  return { type: 'home', blocks };
}

export interface RegisterAppHomeDeps {
  authService: AuthorizationService;
  agentClient: AgentPlatformClient;
  assistantService: AssistantService;
  logger: Logger;
}

export function registerAppHomeHandlers(app: App, deps: RegisterAppHomeDeps): void {
  const publishHome = async (
    client: Parameters<Parameters<App['event']>[1]>[0]['client'],
    teamId: string,
    slackUserId: string,
    correlationId: string
  ) => {
    const log = withCorrelation(deps.logger, correlationId);
    let viewParams: AppHomeViewParams = { authorized: false, teamId };

    try {
      const actor = await deps.authService.authorizeInteraction({
        teamId,
        slackUserId,
        channelId: slackUserId,
        channelType: 'im',
      });

      let agents: PlatformAgentSummary[] = [];
      try {
        agents = await deps.agentClient.listAgents(
          {
            workspaceId: actor.workspaceId,
            userId: actor.platformUserId,
            orgRole: actor.platformOrgRole,
          },
          { status: 'ACTIVE', correlationId }
        );
      } catch (agentErr) {
        log.warn(
          { message: agentErr instanceof Error ? agentErr.message : String(agentErr) },
          'Could not fetch platform agents for App Home; falling back to default display'
        );
      }

      viewParams = {
        authorized: true,
        teamId,
        workspaceId: actor.workspaceId,
        platformUserId: actor.platformUserId,
        agents,
      };
    } catch (err) {
      viewParams = {
        authorized: false,
        teamId,
        errorNotice: err instanceof AppError ? err.message : 'Authorization unavailable.',
      };
    }

    await client.views.publish({
      user_id: slackUserId,
      view: buildAppHomeView(viewParams),
    });
  };

  app.event('app_home_opened', async ({ event, context, client }) => {
    const teamId = context.teamId;
    if (!teamId || !event.user) return;
    await publishHome(client, teamId, event.user, createCorrelationId());
  });

  app.action('app_home_refresh', async ({ ack, body, context, client }) => {
    await ack();
    const teamId = context.teamId;
    const userId = body.user?.id;
    if (!teamId || !userId) return;
    await publishHome(client, teamId, userId, createCorrelationId());
  });

  app.action('app_home_open_ask_modal', async ({ ack, body, client }) => {
    await ack();
    const triggerId = (body as { trigger_id?: string }).trigger_id;
    if (!triggerId) return;

    await client.views.open({
      trigger_id: triggerId,
      view: {
        type: 'modal',
        callback_id: 'matrix_ask_modal',
        title: { type: 'plain_text', text: 'Ask Matrix AI' },
        submit: { type: 'plain_text', text: 'Send' },
        close: { type: 'plain_text', text: 'Cancel' },
        blocks: [
          {
            type: 'input',
            block_id: 'question_block',
            label: { type: 'plain_text', text: 'Question' },
            element: {
              type: 'plain_text_input',
              action_id: 'question_input',
              multiline: true,
              placeholder: { type: 'plain_text', text: 'Ask anything about your workspace...' },
            },
          },
        ],
      },
    });
  });

  app.view('matrix_ask_modal', async ({ ack, body, view, context, client }) => {
    await ack();
    const teamId = context.teamId;
    const slackUserId = body.user?.id;
    const question = view.state?.values?.question_block?.question_input?.value?.trim();
    if (!teamId || !slackUserId || !question) return;

    const correlationId = createCorrelationId();
    const log = withCorrelation(deps.logger, correlationId);

    try {
      const dm = await client.conversations.open({ users: slackUserId });
      const dmChannelId = dm.channel?.id;
      if (!dmChannelId) return;

      const reply = await deps.assistantService.handleUserMessage({
        teamId,
        slackUserId,
        channelId: dmChannelId,
        channelType: 'im',
        threadTs: dmChannelId,
        prompt: question,
        correlationId,
      });

      await client.chat.postMessage({
        channel: dmChannelId,
        text: `*Q:* ${question}\n\n${reply.text}`,
      });
    } catch (err) {
      log.error(
        { message: err instanceof Error ? err.message : String(err) },
        'App Home modal ask failed'
      );
    }
  });
}
