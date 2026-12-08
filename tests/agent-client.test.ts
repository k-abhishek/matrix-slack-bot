import { describe, it, expect, vi } from 'vitest';
import { createLogger } from '../src/infrastructure/logger/logger';
import { ClerkTokenAuthProvider } from '../src/integrations/agent-platform/agent-auth';
import {
  AgentPlatformError,
  HttpAgentPlatformClient,
} from '../src/integrations/agent-platform/agent-client';

const actor = {
  workspaceId: 'org_123',
  userId: 'user_456',
  orgId: 'org_123',
  orgRole: 'org:member',
};

function createSseStream(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
}

describe('HttpAgentPlatformClient', () => {
  const logger = createLogger('silent');
  const authProvider = new ClerkTokenAuthProvider({ staticBearerToken: 'clerk_jwt_test' });

  it('streams SSE chat events and returns final result with Clerk auth header', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        createSseStream([
          'event: init\ndata: {"chatId":"chat-1"}\n\n',
          'event: status\ndata: {"status":"Thinking"}\n\n',
          'event: token\ndata: {"chunk":"Hello "}\n\n',
          'event: done\ndata: {"chatId":"chat-1","message":"Hello world","toolCalls":[],"citations":[{"index":1,"url":"https://example.com","title":"Example"}],"steps":[]}\n\n',
        ]),
        { status: 200, headers: { 'Content-Type': 'text/event-stream' } }
      )
    );

    const client = new HttpAgentPlatformClient({
      baseUrl: 'http://localhost:4000/api',
      authProvider,
      logger,
      fetchFn: fetchMock,
    });

    const events: string[] = [];
    const result = await client.streamChat({
      actor,
      prompt: 'Hi',
      correlationId: 'corr-1',
      onEvent: (ev) => {
        events.push(ev.event);
      },
    });

    expect(result.chatId).toBe('chat-1');
    expect(result.message).toBe('Hello world');
    expect(result.citations).toHaveLength(1);
    expect(events).toEqual(['init', 'status', 'token', 'done']);

    const [, init] = fetchMock.mock.calls[0];
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer clerk_jwt_test');
    expect((init?.headers as Record<string, string>)['x-correlation-id']).toBe('corr-1');
  });

  it('retries idempotent listAgents on 503 and validates schema', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('Service Unavailable', { status: 503 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            data: [
              {
                id: 'agent-1',
                name: 'Default',
                slug: 'default-assistant',
                visibility: 'WORKSPACE',
                status: 'ACTIVE',
              },
            ],
          }),
          { status: 200 }
        )
      );

    const client = new HttpAgentPlatformClient({
      baseUrl: 'http://localhost:4000/api',
      authProvider,
      logger,
      retryDelayMs: 1,
      fetchFn: fetchMock,
    });

    const agents = await client.listAgents(actor, { status: 'ACTIVE' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(agents).toHaveLength(1);
    expect(agents[0].slug).toBe('default-assistant');
  });

  it('returns null from getChatThread on 404', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ error: 'Chat thread not found' }), { status: 404 })
    );

    const client = new HttpAgentPlatformClient({
      baseUrl: 'http://localhost:4000/api',
      authProvider,
      logger,
      fetchFn: fetchMock,
    });

    const thread = await client.getChatThread(actor, 'missing-chat');
    expect(thread).toBeNull();
  });

  it('maps SSE session-not-found error to isSessionUnavailable', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(
        createSseStream([
          'event: error\ndata: {"error":"Chat thread not found","code":"NOT_FOUND"}\n\n',
        ]),
        { status: 200 }
      )
    );

    const client = new HttpAgentPlatformClient({
      baseUrl: 'http://localhost:4000/api',
      authProvider,
      logger,
      fetchFn: fetchMock,
    });

    await expect(
      client.streamChat({ actor, prompt: 'continue', chatId: 'old-chat' })
    ).rejects.toMatchObject({
      isSessionUnavailable: true,
    });
  });

  it('throws AgentPlatformError on invalid backend JSON schema', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(JSON.stringify({ unexpected: true }), { status: 200 })
    );

    const client = new HttpAgentPlatformClient({
      baseUrl: 'http://localhost:4000/api',
      authProvider,
      logger,
      fetchFn: fetchMock,
    });

    await expect(client.listAgents(actor)).rejects.toBeInstanceOf(AgentPlatformError);
  });
});
