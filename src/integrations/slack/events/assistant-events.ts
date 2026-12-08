import type { App } from '@slack/bolt';
import type { WebClient } from '@slack/web-api';
import type { Logger } from 'pino';
import { createCorrelationId, withCorrelation } from '../../../infrastructure/logger/logger';
import type { AssistantService } from '../../../modules/assistant/assistant.service';
import type { MonitoringService } from '../../../modules/monitoring/monitoring.service';
import { AppError } from '../../../shared/errors/app-error';

export function stripBotMention(text: string, botUserId?: string): string {
  if (!text) return '';
  if (botUserId) {
    return text.replace(new RegExp(`<@${botUserId}>`, 'g'), '').trim();
  }
  return text.replace(/^<@[A-Z0-9]+>\s*/i, '').trim();
}

export function formatSlackResponse(
  text: string,
  citations: Array<{ index?: number; title?: string; url: string }>
): string {
  if (!citations.length) {
    return text;
  }

  const citationLines = citations
    .slice(0, 5)
    .map((c, idx) => `${c.index ?? idx + 1}. <${c.url}|${c.title || c.url}>`)
    .join('\n');

  return `${text}\n\n*Sources:*\n${citationLines}`;
}

function toSafeUserError(err: unknown): string {
  if (err instanceof AppError) {
    if (err.statusCode === 401 || err.statusCode === 403) {
      return err.message;
    }
    if (err.statusCode === 504) {
      return 'The AI assistant took too long to respond. Please try again.';
    }
    return 'Unable to complete your request right now. Please try again shortly.';
  }
  return 'An unexpected error occurred while processing your request.';
}

async function checkLiveMembership(client: WebClient, channelId: string): Promise<boolean> {
  try {
    const info = await client.conversations.info({ channel: channelId });
    return Boolean(info.channel?.is_member);
  } catch {
    return false;
  }
}

export function registerAssistantEventHandlers(
  app: App,
  assistantService: AssistantService,
  baseLogger: Logger,
  monitoringService?: MonitoringService
): void {
  const executeAndReply = async (params: {
    client: WebClient;
    teamId: string;
    slackUserId: string;
    channelId: string;
    channelType: 'im' | 'channel' | 'group';
    threadTs: string;
    prompt: string;
    correlationId: string;
  }) => {
    const log = withCorrelation(baseLogger, params.correlationId);
    let placeholderTs: string | undefined;

    try {
      const posted = await params.client.chat.postMessage({
        channel: params.channelId,
        thread_ts: params.threadTs,
        text: '_Thinking..._',
      });
      placeholderTs = posted.ts;
    } catch (postErr) {
      log.warn({ err: postErr }, 'Failed to post thinking indicator');
    }

    try {
      const reply = await assistantService.handleUserMessage({
        teamId: params.teamId,
        slackUserId: params.slackUserId,
        channelId: params.channelId,
        channelType: params.channelType,
        threadTs: params.threadTs,
        prompt: params.prompt,
        correlationId: params.correlationId,
        checkBotMembershipLive: (channelId) => checkLiveMembership(params.client, channelId),
      });

      const formatted = formatSlackResponse(reply.text, reply.citations);

      if (placeholderTs) {
        await params.client.chat.update({
          channel: params.channelId,
          ts: placeholderTs,
          text: formatted,
        });
      } else {
        await params.client.chat.postMessage({
          channel: params.channelId,
          thread_ts: params.threadTs,
          text: formatted,
        });
      }
    } catch (err) {
      log.error(
        {
          errorName: err instanceof Error ? err.name : 'UnknownError',
          message: err instanceof Error ? err.message : String(err),
        },
        'Assistant execution failed for Slack event'
      );

      const safeMessage = toSafeUserError(err);
      if (placeholderTs) {
        await params.client.chat
          .update({
            channel: params.channelId,
            ts: placeholderTs,
            text: safeMessage,
          })
          .catch(() => undefined);
      } else {
        await params.client.chat
          .postMessage({
            channel: params.channelId,
            thread_ts: params.threadTs,
            text: safeMessage,
          })
          .catch(() => undefined);
      }
    }
  };

  app.event('app_mention', async ({ event, context, client }) => {
    const evt = event as {
      bot_id?: string;
      user?: string;
      text?: string;
      channel: string;
      ts: string;
      thread_ts?: string;
      channel_type?: string;
    };

    if (evt.bot_id || !evt.user || evt.user === context.botUserId) {
      return;
    }

    const teamId = context.teamId;
    if (!teamId) return;

    const correlationId = createCorrelationId();
    const prompt = stripBotMention(evt.text || '', context.botUserId);
    const channelType: 'channel' | 'group' =
      evt.channel.startsWith('G') || evt.channel_type === 'group' ? 'group' : 'channel';

    await executeAndReply({
      client,
      teamId,
      slackUserId: evt.user,
      channelId: evt.channel,
      channelType,
      threadTs: evt.thread_ts || evt.ts,
      prompt,
      correlationId,
    });
  });

  app.message(async ({ message, context, client }) => {
    const msg = message as {
      subtype?: string;
      bot_id?: string;
      user?: string;
      text?: string;
      channel: string;
      ts: string;
      thread_ts?: string;
      channel_type?: string;
    };

    if (msg.bot_id || msg.subtype === 'bot_message') {
      return;
    }
    if (!msg.user || msg.user === context.botUserId) {
      return;
    }

    const teamId = context.teamId;
    if (!teamId) return;

    if (monitoringService && (msg.channel_type === 'channel' || msg.channel_type === 'group' || msg.channel_type === 'im')) {
      monitoringService
        .processMessageEvent({
          teamId,
          channelId: msg.channel,
          channelType: msg.channel_type,
          threadTs: msg.thread_ts,
          slackUserId: msg.user,
        })
        .catch((err) => {
          baseLogger.warn(
            { message: err instanceof Error ? err.message : String(err) },
            'Monitoring event tracking failed'
          );
        });
    }

    if (msg.channel_type !== 'im') {
      return;
    }

    const correlationId = createCorrelationId();
    await executeAndReply({
      client,
      teamId,
      slackUserId: msg.user,
      channelId: msg.channel,
      channelType: 'im',
      threadTs: msg.thread_ts || msg.ts,
      prompt: msg.text || '',
      correlationId,
    });
  });
}
