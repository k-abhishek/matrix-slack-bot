import type { App, MessageShortcut } from '@slack/bolt';
import type { KnownBlock } from '@slack/types';
import type { Logger } from 'pino';
import { createCorrelationId, withCorrelation } from '../../../infrastructure/logger/logger';
import type { AuthorizationService } from '../../../modules/authorization/authorization.service';
import { AppError } from '../../../shared/errors/app-error';
import type { AnalysisOperation, OnDemandAnalysisHandler } from '../commands/org-ai.command';

export const SHORTCUT_OPERATION_MAP: Record<string, AnalysisOperation> = {
  summarize_conversation: 'summarize',
  find_conversation_gaps: 'gaps',
  extract_decisions: 'decisions',
  extract_action_items: 'actions',
};

export interface RegisterShortcutsDeps {
  authService: AuthorizationService;
  logger: Logger;
  onAnalyze?: OnDemandAnalysisHandler;
}

export function registerAnalysisShortcuts(app: App, deps: RegisterShortcutsDeps): void {
  for (const [callbackId, operation] of Object.entries(SHORTCUT_OPERATION_MAP)) {
    app.shortcut(callbackId, async ({ shortcut, ack, client, respond }) => {
      await ack();

      const msgShortcut = shortcut as MessageShortcut;
      const correlationId = createCorrelationId();
      const log = withCorrelation(deps.logger, correlationId);
      const teamId = msgShortcut.team?.id;
      const channelId = msgShortcut.channel?.id;
      const slackUserId = msgShortcut.user?.id;
      const threadTs = msgShortcut.message?.thread_ts || msgShortcut.message?.ts;

      if (!teamId || !channelId || !slackUserId) {
        return;
      }

      const channelType: 'im' | 'channel' | 'group' = channelId.startsWith('D')
        ? 'im'
        : channelId.startsWith('G')
          ? 'group'
          : 'channel';

      const deliverPrivate = async (text: string, blocks?: KnownBlock[]) => {
        try {
          await client.chat.postEphemeral({
            channel: channelId,
            user: slackUserId,
            thread_ts: threadTs,
            text,
            ...(blocks ? { blocks } : {}),
          });
        } catch {
          await respond({
            response_type: 'ephemeral',
            text,
            ...(blocks ? { blocks } : {}),
          });
        }
      };

      try {
        await deps.authService.authorizeInteraction({
          teamId,
          slackUserId,
          channelId,
          channelType,
          checkBotMembershipLive: async (cid) => {
            try {
              const info = await client.conversations.info({ channel: cid });
              return Boolean(info.channel?.is_member);
            } catch {
              return false;
            }
          },
        });

        if (!deps.onAnalyze) {
          await deliverPrivate(
            `On-demand \`${operation}\` analysis is not enabled yet (scheduled for Phase 4).`
          );
          return;
        }

        const result = await deps.onAnalyze({
          operation,
          teamId,
          slackUserId,
          channelId,
          channelType,
          threadTs,
          client,
          correlationId,
        });

        if (typeof result === 'string') {
          await deliverPrivate(result);
        } else {
          await deliverPrivate(result.text, result.blocks);
        }
      } catch (err) {
        log.error(
          { callbackId, message: err instanceof Error ? err.message : String(err) },
          'Message shortcut execution failed'
        );
        const safeText =
          err instanceof AppError && (err.statusCode === 401 || err.statusCode === 403)
            ? err.message
            : 'Unable to process this shortcut right now.';
        await deliverPrivate(safeText);
      }
    });
  }
}
