import { describe, it, expect, vi } from 'vitest';
import { createLogger } from '../src/infrastructure/logger/logger';
import {
  ORG_AI_HELP_TEXT,
  parseOrgAiCommand,
  registerOrgAiCommand,
} from '../src/integrations/slack/commands/org-ai.command';
import { registerAnalysisShortcuts } from '../src/integrations/slack/shortcuts/analysis-shortcuts';
import { ForbiddenError } from '../src/modules/authorization/authorization.service';

describe('/org-ai command parser', () => {
  it('parses ask, analysis subcommands, help, empty, and invalid inputs', () => {
    expect(parseOrgAiCommand('')).toEqual({ type: 'help' });
    expect(parseOrgAiCommand('help')).toEqual({ type: 'help' });
    expect(parseOrgAiCommand('ask What is our SLA?')).toEqual({
      type: 'ask',
      question: 'What is our SLA?',
    });
    expect(parseOrgAiCommand('ask   ')).toMatchObject({ type: 'invalid' });
    expect(parseOrgAiCommand('summarize')).toEqual({ type: 'summarize' });
    expect(parseOrgAiCommand('gaps')).toEqual({ type: 'gaps' });
    expect(parseOrgAiCommand('decisions')).toEqual({ type: 'decisions' });
    expect(parseOrgAiCommand('actions')).toEqual({ type: 'actions' });
    expect(parseOrgAiCommand('unknowncmd')).toMatchObject({ type: 'invalid' });
  });
});

describe('/org-ai command handler', () => {
  it('acknowledges promptly and routes ask and analysis subcommands safely', async () => {
    const handlers: Record<string, Function> = {};
    const mockApp = {
      command: vi.fn((cmd: string, fn: Function) => {
        handlers[cmd] = fn;
      }),
    } as any;

    const assistantService = {
      handleUserMessage: vi.fn().mockResolvedValue({
        text: 'SLA is 99.9%',
        chatId: 'chat-1',
        citations: [],
      }),
    } as any;

    registerOrgAiCommand(mockApp, {
      assistantService,
      logger: createLogger('silent'),
    });

    const ack = vi.fn().mockResolvedValue(undefined);
    const respond = vi.fn().mockResolvedValue(undefined);
    const client = {
      conversations: { info: vi.fn().mockResolvedValue({ channel: { is_member: true } }) },
    };

    // 1. help
    await handlers['/org-ai']({
      command: { text: 'help', team_id: 'T1', user_id: 'U1', channel_id: 'C1' },
      ack,
      respond,
      client,
    });
    expect(ack).toHaveBeenCalledTimes(1);
    expect(respond).toHaveBeenCalledWith({ response_type: 'ephemeral', text: ORG_AI_HELP_TEXT });

    // 2. ask
    await handlers['/org-ai']({
      command: { text: 'ask What is SLA?', team_id: 'T1', user_id: 'U1', channel_id: 'C1' },
      ack,
      respond,
      client,
    });
    expect(assistantService.handleUserMessage).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: 'What is SLA?' })
    );
    expect(respond).toHaveBeenLastCalledWith({
      response_type: 'ephemeral',
      text: 'SLA is 99.9%',
    });

    // 3. summarize without Phase 4 handler does NOT fabricate placeholder analysis
    await handlers['/org-ai']({
      command: { text: 'summarize', team_id: 'T1', user_id: 'U1', channel_id: 'C1' },
      ack,
      respond,
      client,
    });
    expect(respond).toHaveBeenLastCalledWith(
      expect.objectContaining({
        response_type: 'ephemeral',
        text: expect.stringContaining('not enabled yet'),
      })
    );
  });
});

describe('Message shortcuts', () => {
  it('enforces authorization and delivers private ephemeral responses', async () => {
    const handlers: Record<string, Function> = {};
    const mockApp = {
      shortcut: vi.fn((id: string, fn: Function) => {
        handlers[id] = fn;
      }),
    } as any;

    const authService = {
      authorizeInteraction: vi.fn(),
    } as any;

    const onAnalyze = vi.fn().mockResolvedValue('Summary: Agreed to ship Friday.');

    registerAnalysisShortcuts(mockApp, {
      authService,
      logger: createLogger('silent'),
      onAnalyze,
    });

    const ack = vi.fn().mockResolvedValue(undefined);
    const respond = vi.fn().mockResolvedValue(undefined);
    const client = {
      chat: { postEphemeral: vi.fn().mockResolvedValue({ ok: true }) },
      conversations: { info: vi.fn().mockResolvedValue({ channel: { is_member: true } }) },
    };

    // 1. Authorized shortcut
    authService.authorizeInteraction.mockResolvedValueOnce({
      workspaceId: 'org_1',
      teamId: 'T1',
      platformUserId: 'user_1',
    });

    await handlers['summarize_conversation']({
      shortcut: {
        team: { id: 'T1' },
        channel: { id: 'C1' },
        user: { id: 'U1' },
        message: { ts: '1700.1' },
      },
      ack,
      client,
      respond,
    });

    expect(ack).toHaveBeenCalledTimes(1);
    expect(onAnalyze).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'summarize', channelId: 'C1' })
    );
    expect(client.chat.postEphemeral).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'C1',
        user: 'U1',
        text: 'Summary: Agreed to ship Friday.',
      })
    );

    // 2. Unauthorized user/channel denied privately
    authService.authorizeInteraction.mockRejectedValueOnce(
      new ForbiddenError('The Matrix bot is not a member of this conversation')
    );

    await handlers['find_conversation_gaps']({
      shortcut: {
        team: { id: 'T1' },
        channel: { id: 'C_PRIVATE' },
        user: { id: 'U1' },
        message: { ts: '1700.2' },
      },
      ack,
      client,
      respond,
    });

    expect(client.chat.postEphemeral).toHaveBeenLastCalledWith(
      expect.objectContaining({
        channel: 'C_PRIVATE',
        text: 'The Matrix bot is not a member of this conversation',
      })
    );
  });
});
