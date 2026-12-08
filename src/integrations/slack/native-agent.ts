import type { App } from '@slack/bolt';
import type { WebClient } from '@slack/web-api';
import type { Logger } from 'pino';
import { withCorrelation } from '../../infrastructure/logger/logger';

export interface NativeAgentStreamSession {
  append(markdownText: string): Promise<void>;
  stop(): Promise<void>;
}

export class SlackNativeStreamAdapter {
  async startStream(
    client: WebClient,
    params: { channel: string; threadTs: string; recipientUserId?: string }
  ): Promise<NativeAgentStreamSession> {
    const startRes = (await client.apiCall('chat.startStream', {
      channel: params.channel,
      thread_ts: params.threadTs,
      ...(params.recipientUserId ? { recipient_user_id: params.recipientUserId } : {}),
    })) as { ok?: boolean; ts?: string };

    const streamTs = startRes.ts;
    if (!streamTs) {
      throw new Error('Slack chat.startStream did not return a stream timestamp');
    }

    return {
      append: async (markdownText: string) => {
        if (!markdownText) return;
        await client.apiCall('chat.appendStream', {
          channel: params.channel,
          ts: streamTs,
          markdown_text: markdownText,
        });
      },
      stop: async () => {
        await client.apiCall('chat.stopStream', {
          channel: params.channel,
          ts: streamTs,
        });
      },
    };
  }
}

export interface NativeAgentRegistryDeps {
  enabled: boolean;
  logger: Logger;
  activeStreams?: Map<string, AbortController>;
}

export function registerNativeAgentHandlers(
  app: App,
  deps: NativeAgentRegistryDeps
): Map<string, AbortController> {
  const activeStreams = deps.activeStreams ?? new Map<string, AbortController>();

  if (!deps.enabled) {
    deps.logger.info(
      'Native Slack Agent surfaces disabled (NATIVE_AGENT_ENABLED=false); traditional bot surfaces active'
    );
    return activeStreams;
  }

  // Verified Native Agent event: stop in-flight generation when user clicks Stop
  app.event('agent_session_stopped' as any, async ({ event, context }) => {
    const evt = event as { channel?: string; thread_ts?: string };
    const log = withCorrelation(deps.logger);
    const key = `${context.teamId}:${evt.channel}:${evt.thread_ts}`;
    const controller = activeStreams.get(key);
    if (controller) {
      controller.abort();
      activeStreams.delete(key);
    }
    log.info({ teamId: context.teamId, channel: evt.channel }, 'Handled agent_session_stopped');
  });

  // Verified Native Agent event: track channel/context switches
  app.event('app_context_changed' as any, async ({ event, context }) => {
    const evt = event as { channel_id?: string };
    const log = withCorrelation(deps.logger);
    log.info(
      { teamId: context.teamId, channelId: evt.channel_id },
      'Handled app_context_changed'
    );
  });

  return activeStreams;
}
