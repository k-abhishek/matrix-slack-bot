import type { WebClient } from '@slack/web-api';
import { AppError } from '../../shared/errors/app-error';
import type {
  ConversationHistoryReader,
  FetchHistoryParams,
  NormalizedMessage,
} from '../../modules/conversations/conversation.types';

export interface SlackHistoryReaderOptions {
  maxRetries?: number;
  sleepFn?: (ms: number) => Promise<void>;
  fetchPermalinks?: boolean;
}

interface SlackRawMessage {
  ts?: string;
  thread_ts?: string;
  user?: string;
  bot_id?: string;
  subtype?: string;
  text?: string;
}

export class SlackHistoryReader implements ConversationHistoryReader {
  private readonly maxRetries: number;
  private readonly sleepFn: (ms: number) => Promise<void>;
  private readonly fetchPermalinks: boolean;

  constructor(
    private readonly client: WebClient,
    options: SlackHistoryReaderOptions = {}
  ) {
    this.maxRetries = options.maxRetries ?? 3;
    this.sleepFn =
      options.sleepFn ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.fetchPermalinks = options.fetchPermalinks ?? true;
  }

  async checkBotMembership(channelId: string): Promise<boolean> {
    try {
      const info = await this.withRateLimitRetry(() =>
        this.client.conversations.info({ channel: channelId })
      );
      return Boolean(info.channel?.is_member);
    } catch {
      return false;
    }
  }

  async fetchMessages(params: FetchHistoryParams): Promise<{
    messages: NormalizedMessage[];
    truncated: boolean;
  }> {
    const maxMessages = params.maxMessages ?? 100;
    const pageLimit = Math.min(params.limit ?? 100, 200);
    const rawMessages: SlackRawMessage[] = [];
    let cursor: string | undefined;
    let truncated = false;

    do {
      const response = await this.withRateLimitRetry(() =>
        params.threadTs
          ? this.client.conversations.replies({
              channel: params.channelId,
              ts: params.threadTs,
              limit: pageLimit,
              cursor,
            })
          : this.client.conversations.history({
              channel: params.channelId,
              limit: pageLimit,
              cursor,
            })
      );

      const batch = (response.messages ?? []) as SlackRawMessage[];
      rawMessages.push(...batch);

      cursor = response.response_metadata?.next_cursor || undefined;
      if (rawMessages.length >= maxMessages) {
        truncated = Boolean(cursor) || rawMessages.length > maxMessages;
        break;
      }
    } while (cursor);

    const sliced = rawMessages.slice(0, maxMessages);

    // conversations.history returns newest-first; normalize to chronological order
    const ordered = params.threadTs ? sliced : [...sliced].reverse();

    const normalized: NormalizedMessage[] = [];
    for (const msg of ordered) {
      if (!msg.ts || !msg.text?.trim()) {
        continue;
      }

      let permalink: string | undefined;
      if (this.fetchPermalinks) {
        permalink = await this.getPermalinkSafe(params.channelId, msg.ts);
      }

      normalized.push({
        ts: msg.ts,
        threadTs: msg.thread_ts,
        userId: msg.user,
        isBot: Boolean(msg.bot_id || msg.subtype === 'bot_message'),
        text: msg.text.trim(),
        permalink,
      });
    }

    return { messages: normalized, truncated };
  }

  private async getPermalinkSafe(channelId: string, messageTs: string): Promise<string | undefined> {
    try {
      const res = await this.withRateLimitRetry(() =>
        this.client.chat.getPermalink({
          channel: channelId,
          message_ts: messageTs,
        })
      );
      return res.permalink || undefined;
    } catch {
      return undefined;
    }
  }

  private async withRateLimitRetry<T>(fn: () => Promise<T>): Promise<T> {
    let attempt = 0;
    while (true) {
      try {
        return await fn();
      } catch (err: unknown) {
        const slackErr = err as {
          code?: string;
          data?: { error?: string };
          retryAfter?: number;
          statusCode?: number;
        };
        const isRateLimit =
          slackErr?.data?.error === 'ratelimited' ||
          slackErr?.statusCode === 429 ||
          slackErr?.code === 'slack_webapi_rate_limited_error';

        if (isRateLimit && attempt < this.maxRetries) {
          attempt++;
          const waitSec = typeof slackErr.retryAfter === 'number' && slackErr.retryAfter > 0
            ? slackErr.retryAfter
            : Math.pow(2, attempt);
          await this.sleepFn(waitSec * 1000);
          continue;
        }

        if (isRateLimit) {
          throw new AppError(
            'Slack API rate limit exceeded while reading conversation history',
            429,
            'SLACK_RATE_LIMITED'
          );
        }
        throw err;
      }
    }
  }
}
