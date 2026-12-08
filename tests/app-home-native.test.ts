import { describe, it, expect, vi } from 'vitest';
import { createLogger } from '../src/infrastructure/logger/logger';
import {
  buildAppHomeView,
  registerAppHomeHandlers,
} from '../src/integrations/slack/views/app-home';
import {
  SlackNativeStreamAdapter,
  registerNativeAgentHandlers,
} from '../src/integrations/slack/native-agent';

describe('App Home view and interactions', () => {
  it('builds Block Kit view with disabled monitoring status and available agents', () => {
    const view = buildAppHomeView({
      authorized: true,
      teamId: 'T1',
      workspaceId: 'org_1',
      platformUserId: 'user_1',
      agents: [
        {
          id: 'a1',
          name: 'Research Assistant',
          slug: 'research',
          visibility: 'WORKSPACE',
          status: 'ACTIVE',
        },
      ],
    });

    const serialized = JSON.stringify(view);
    expect(view.type).toBe('home');
    expect(serialized).toContain('Disabled (available in Phase 5)');
    expect(serialized).toContain('Research Assistant');
    expect(serialized).toContain('org_1');
  });

  it('publishes App Home on app_home_opened and handles quick action modal', async () => {
    const handlers: Record<string, Function> = {};
    const mockApp = {
      event: vi.fn((name: string, fn: Function) => {
        handlers[`event:${name}`] = fn;
      }),
      action: vi.fn((id: string, fn: Function) => {
        handlers[`action:${id}`] = fn;
      }),
      view: vi.fn((id: string, fn: Function) => {
        handlers[`view:${id}`] = fn;
      }),
    } as any;

    const authService = {
      authorizeInteraction: vi.fn().mockResolvedValue({
        workspaceId: 'org_1',
        teamId: 'T1',
        platformUserId: 'user_1',
        platformOrgRole: 'org:member',
      }),
    } as any;

    const agentClient = {
      listAgents: vi.fn().mockResolvedValue([]),
    } as any;

    const assistantService = {
      handleUserMessage: vi.fn().mockResolvedValue({ text: 'Modal reply', chatId: 'c1', citations: [] }),
    } as any;

    registerAppHomeHandlers(mockApp, {
      authService,
      agentClient,
      assistantService,
      logger: createLogger('silent'),
    });

    const client = {
      views: {
        publish: vi.fn().mockResolvedValue({ ok: true }),
        open: vi.fn().mockResolvedValue({ ok: true }),
      },
      conversations: {
        open: vi.fn().mockResolvedValue({ channel: { id: 'D_USER' } }),
      },
      chat: {
        postMessage: vi.fn().mockResolvedValue({ ok: true }),
      },
    };

    await handlers['event:app_home_opened']({
      event: { user: 'U1' },
      context: { teamId: 'T1' },
      client,
    });
    expect(client.views.publish).toHaveBeenCalledWith(
      expect.objectContaining({ user_id: 'U1' })
    );

    const ack = vi.fn().mockResolvedValue(undefined);
    await handlers['action:app_home_open_ask_modal']({
      ack,
      body: { trigger_id: 'trig-1' },
      client,
    });
    expect(ack).toHaveBeenCalledTimes(1);
    expect(client.views.open).toHaveBeenCalledWith(
      expect.objectContaining({ trigger_id: 'trig-1' })
    );
  });
});

describe('Native Slack Agent adapter and fallback', () => {
  it('leaves Native Agent listeners unregistered when NATIVE_AGENT_ENABLED=false', () => {
    const mockApp = { event: vi.fn() } as any;
    registerNativeAgentHandlers(mockApp, {
      enabled: false,
      logger: createLogger('silent'),
    });
    expect(mockApp.event).not.toHaveBeenCalled();
  });

  it('aborts active stream when agent_session_stopped fires', async () => {
    const handlers: Record<string, Function> = {};
    const mockApp = {
      event: vi.fn((name: string, fn: Function) => {
        handlers[name] = fn;
      }),
    } as any;

    const controller = new AbortController();
    const activeStreams = new Map<string, AbortController>([['T1:D1:1700.1', controller]]);

    registerNativeAgentHandlers(mockApp, {
      enabled: true,
      logger: createLogger('silent'),
      activeStreams,
    });

    await handlers['agent_session_stopped']({
      event: { channel: 'D1', thread_ts: '1700.1' },
      context: { teamId: 'T1' },
    });

    expect(controller.signal.aborted).toBe(true);
  });

  it('calls chat.startStream, chat.appendStream, and chat.stopStream', async () => {
    const apiCall = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, ts: '1700.500' })
      .mockResolvedValue({ ok: true });

    const adapter = new SlackNativeStreamAdapter();
    const session = await adapter.startStream({ apiCall } as any, {
      channel: 'D1',
      threadTs: '1700.1',
    });

    await session.append('Hello ');
    await session.stop();

    expect(apiCall).toHaveBeenNthCalledWith(1, 'chat.startStream', {
      channel: 'D1',
      thread_ts: '1700.1',
    });
    expect(apiCall).toHaveBeenNthCalledWith(2, 'chat.appendStream', {
      channel: 'D1',
      ts: '1700.500',
      markdown_text: 'Hello ',
    });
    expect(apiCall).toHaveBeenNthCalledWith(3, 'chat.stopStream', {
      channel: 'D1',
      ts: '1700.500',
    });
  });
});
