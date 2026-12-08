import type { App } from '@slack/bolt';
import type { KnownBlock } from '@slack/types';
import type { WebClient } from '@slack/web-api';
import type { Logger } from 'pino';
import { createCorrelationId, withCorrelation } from '../../../infrastructure/logger/logger';
import type { AssistantService } from '../../../modules/assistant/assistant.service';
import { AppError } from '../../../shared/errors/app-error';
import { formatSlackResponse } from '../events/assistant-events';

export type OrgAiSubcommand =
  | { type: 'ask'; question: string }
  | { type: 'summarize' }
  | { type: 'gaps' }
  | { type: 'decisions' }
  | { type: 'actions' }
  | { type: 'help' }
  | { type: 'invalid'; reason: string };

export const ORG_AI_HELP_TEXT = [
  '*Matrix AI (`/org-ai`) Usage:*',
  '• `/org-ai ask <question>` — Ask Matrix AI a question',
  '• `/org-ai summarize` — Summarize the current channel conversation',
  '• `/org-ai gaps` — Find unanswered questions and gaps',
  '• `/org-ai decisions` — Extract decisions from the conversation',
  '• `/org-ai actions` — Extract action items from the conversation',
  '• `/org-ai help` — Show this help message',
].join('\n');

export function parseOrgAiCommand(rawText: string): OrgAiSubcommand {
  const trimmed = (rawText || '').trim();
  if (!trimmed) {
    return { type: 'help' };
  }

  const firstSpace = trimmed.search(/\s/);
  const verb = (firstSpace === -1 ? trimmed : trimmed.slice(0, firstSpace)).toLowerCase();
  const rest = firstSpace === -1 ? '' : trimmed.slice(firstSpace + 1).trim();

  switch (verb) {
    case 'ask':
      if (!rest) {
        return {
          type: 'invalid',
          reason: 'Please provide a question after `ask`, e.g. `/org-ai ask What is our SLA?`.',
        };
      }
      return { type: 'ask', question: rest };
    case 'summarize':
      return { type: 'summarize' };
    case 'gaps':
      return { type: 'gaps' };
    case 'decisions':
      return { type: 'decisions' };
    case 'actions':
      return { type: 'actions' };
    case 'help':
      return { type: 'help' };
    default:
      return {
        type: 'invalid',
        reason: `Unknown subcommand \`${verb}\`. Use \`/org-ai help\` to see supported commands.`,
      };
  }
}

export type AnalysisOperation = 'summarize' | 'gaps' | 'decisions' | 'actions';

export type AnalysisResponsePayload = string | { text: string; blocks?: KnownBlock[] };

export interface OnDemandAnalysisHandler {
  (params: {
    operation: AnalysisOperation;
    teamId: string;
    slackUserId: string;
    channelId: string;
    channelType: 'im' | 'channel' | 'group';
    threadTs?: string;
    client: WebClient;
    correlationId: string;
  }): Promise<AnalysisResponsePayload>;
}

export interface RegisterOrgAiCommandDeps {
  assistantService: AssistantService;
  logger: Logger;
  onAnalyze?: OnDemandAnalysisHandler;
}

export function registerOrgAiCommand(app: App, deps: RegisterOrgAiCommandDeps): void {
  app.command('/org-ai', async ({ command, ack, respond, client }) => {
    await ack();

    const correlationId = createCorrelationId();
    const log = withCorrelation(deps.logger, correlationId);
    const parsed = parseOrgAiCommand(command.text);

    if (parsed.type === 'help') {
      await respond({ response_type: 'ephemeral', text: ORG_AI_HELP_TEXT });
      return;
    }

    if (parsed.type === 'invalid') {
      await respond({
        response_type: 'ephemeral',
        text: `${parsed.reason}\n\n${ORG_AI_HELP_TEXT}`,
      });
      return;
    }

    const channelType: 'im' | 'channel' | 'group' = command.channel_id.startsWith('D')
      ? 'im'
      : command.channel_id.startsWith('G')
        ? 'group'
        : 'channel';

    if (parsed.type === 'ask') {
      try {
        const reply = await deps.assistantService.handleUserMessage({
          teamId: command.team_id,
          slackUserId: command.user_id,
          channelId: command.channel_id,
          channelType,
          threadTs: command.channel_id,
          prompt: parsed.question,
          correlationId,
          checkBotMembershipLive: async (channelId) => {
            try {
              const info = await client.conversations.info({ channel: channelId });
              return Boolean(info.channel?.is_member);
            } catch {
              return false;
            }
          },
        });

        await respond({
          response_type: 'ephemeral',
          text: formatSlackResponse(reply.text, reply.citations),
        });
      } catch (err) {
        log.error(
          { message: err instanceof Error ? err.message : String(err) },
          '/org-ai ask failed'
        );
        const message =
          err instanceof AppError && (err.statusCode === 401 || err.statusCode === 403)
            ? err.message
            : 'Unable to process your question right now. Please try again.';
        await respond({ response_type: 'ephemeral', text: message });
      }
      return;
    }

    // Analysis subcommands: route only when analysis capability is available
    if (!deps.onAnalyze) {
      await respond({
        response_type: 'ephemeral',
        text: `On-demand \`${parsed.type}\` analysis is not enabled yet (scheduled for Phase 4). Use \`/org-ai ask <question>\` to ask Matrix AI directly.`,
      });
      return;
    }

    try {
      const result = await deps.onAnalyze({
        operation: parsed.type,
        teamId: command.team_id,
        slackUserId: command.user_id,
        channelId: command.channel_id,
        channelType,
        client,
        correlationId,
      });
      if (typeof result === 'string') {
        await respond({ response_type: 'ephemeral', text: result });
      } else {
        await respond({
          response_type: 'ephemeral',
          text: result.text,
          blocks: result.blocks,
        });
      }
    } catch (err) {
      log.error(
        { operation: parsed.type, message: err instanceof Error ? err.message : String(err) },
        '/org-ai analysis failed'
      );
      const message =
        err instanceof AppError && (err.statusCode === 401 || err.statusCode === 403)
          ? err.message
          : 'Unable to run conversation analysis right now.';
      await respond({ response_type: 'ephemeral', text: message });
    }
  });
}
