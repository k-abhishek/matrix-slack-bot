import { describe, it, expect, vi } from 'vitest';
import {
  formatSlackResponse,
  stripBotMention,
} from '../src/integrations/slack/events/assistant-events';

describe('Slack event helpers', () => {
  it('strips bot mention prefix cleanly', () => {
    expect(stripBotMention('<@U01BOT> what is our PTO policy?', 'U01BOT')).toBe(
      'what is our PTO policy?'
    );
    expect(stripBotMention('<@U99OTHER>   hello')).toBe('hello');
  });

  it('formats citations as Slack links', () => {
    const formatted = formatSlackResponse('Here is the answer.', [
      { index: 1, title: 'HR Handbook', url: 'https://docs.example.com/hr' },
    ]);
    expect(formatted).toContain('Here is the answer.');
    expect(formatted).toContain('<https://docs.example.com/hr|HR Handbook>');
  });
});

describe('Slack event routing and bot-message filtering', () => {
  it('routes app_mention and message.im and ignores bot self-messages', async () => {
    const handlers: Record<string, Function> = {};
    const mockApp = {
      event: vi.fn((name: string, fn: Function) => {
        handlers[`event:${name}`] = fn;
      }),
      message: vi.fn((fn: Function) => {
        handlers['message'] = fn;
      }),
    } as any;

    const assistantService = {
      handleUserMessage: vi.fn().mockResolvedValue({
        text: 'Matrix reply',
        chatId: 'chat-1',
        citations: [],
      }),
    } as any;

    const { registerAssistantEventHandlers } = await import(
      '../src/integrations/slack/events/assistant-events'
    );
    const { createLogger } = await import('../src/infrastructure/logger/logger');

    registerAssistantEventHandlers(mockApp, assistantService, createLogger('silent'));

    const mockClient = {
      chat: {
        postMessage: vi.fn().mockResolvedValue({ ts: '1700.999' }),
        update: vi.fn().mockResolvedValue({ ok: true }),
      },
      conversations: {
        info: vi.fn().mockResolvedValue({ channel: { is_member: true } }),
      },
    };

    // 1. Bot self-message should be ignored
    await handlers['event:app_mention']({
      event: { bot_id: 'B1', user: 'U_BOT', text: '<@U_BOT> loop', channel: 'C1', ts: '1700.1' },
      context: { teamId: 'T1', botUserId: 'U_BOT' },
      client: mockClient,
    });
    expect(assistantService.handleUserMessage).not.toHaveBeenCalled();

    // 2. Valid app_mention should post Thinking... and update with reply
    await handlers['event:app_mention']({
      event: { user: 'U1', text: '<@U_BOT> explain SLA', channel: 'C1', ts: '1700.2' },
      context: { teamId: 'T1', botUserId: 'U_BOT' },
      client: mockClient,
    });
    expect(assistantService.handleUserMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        teamId: 'T1',
        slackUserId: 'U1',
        channelId: 'C1',
        channelType: 'channel',
        prompt: 'explain SLA',
      })
    );
    expect(mockClient.chat.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({ text: '_Thinking..._' })
    );
    expect(mockClient.chat.update).toHaveBeenCalledWith(
      expect.objectContaining({ ts: '1700.999', text: 'Matrix reply' })
    );

    // 3. Valid DM (message.im) should route to assistant
    await handlers['message']({
      message: { user: 'U1', text: 'hi in dm', channel: 'D1', channel_type: 'im', ts: '1700.3' },
      context: { teamId: 'T1', botUserId: 'U_BOT' },
      client: mockClient,
    });
    expect(assistantService.handleUserMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        channelType: 'im',
        prompt: 'hi in dm',
      })
    );
  });
});
