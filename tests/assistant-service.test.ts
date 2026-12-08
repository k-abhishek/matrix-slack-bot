import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createLogger } from '../src/infrastructure/logger/logger';
import { AgentPlatformError } from '../src/integrations/agent-platform/agent-client';
import type { AgentPlatformClient } from '../src/integrations/agent-platform/agent.types';
import {
  AuthorizationService,
  type AuthorizationRepository,
  type ConversationMembershipRecord,
  type InstallationRecord,
  type UserMappingRecord,
} from '../src/modules/authorization/authorization.service';
import {
  SessionService,
  type AgentSessionRecord,
  type SessionRepository,
} from '../src/modules/sessions/session.service';
import { AssistantService } from '../src/modules/assistant/assistant.service';

class InMemoryAuthRepo implements AuthorizationRepository {
  installations = new Map<string, InstallationRecord>();
  users = new Map<string, UserMappingRecord>();
  conversations = new Map<string, ConversationMembershipRecord>();

  async findInstallationByTeamId(teamId: string) {
    return this.installations.get(teamId) ?? null;
  }

  async findUserMapping(workspaceId: string, teamId: string, slackUserId: string) {
    return this.users.get(`${workspaceId}:${teamId}:${slackUserId}`) ?? null;
  }

  async findConversation(workspaceId: string, teamId: string, channelId: string) {
    return this.conversations.get(`${workspaceId}:${teamId}:${channelId}`) ?? null;
  }

  async upsertConversation(record: ConversationMembershipRecord) {
    this.conversations.set(`${record.workspaceId}:${record.teamId}:${record.channelId}`, record);
  }
}

class InMemorySessionRepo implements SessionRepository {
  sessions = new Map<string, AgentSessionRecord>();

  private keyOf(k: { workspaceId: string; teamId: string; slackUserId: string; channelId: string; threadTs: string }) {
    return `${k.workspaceId}:${k.teamId}:${k.channelId}:${k.threadTs}:${k.slackUserId}`;
  }

  async findActiveSession(key: { workspaceId: string; teamId: string; slackUserId: string; channelId: string; threadTs: string }) {
    const rec = this.sessions.get(this.keyOf(key));
    return rec && rec.status === 'ACTIVE' ? rec : null;
  }

  async upsertSession(input: {
    workspaceId: string;
    teamId: string;
    slackUserId: string;
    platformUserId: string;
    channelId: string;
    threadTs: string;
    agentId: string | null;
    chatId: string;
  }) {
    const rec: AgentSessionRecord = {
      id: `sess-${this.sessions.size + 1}`,
      ...input,
      status: 'ACTIVE',
    };
    this.sessions.set(this.keyOf(input), rec);
    return rec;
  }

  async markExpired(workspaceId: string, sessionId: string) {
    for (const [k, v] of this.sessions.entries()) {
      if (v.workspaceId === workspaceId && v.id === sessionId) {
        this.sessions.set(k, { ...v, status: 'EXPIRED' });
      }
    }
  }
}

describe('AssistantService, AuthorizationService, and SessionService', () => {
  let authRepo: InMemoryAuthRepo;
  let sessionRepo: InMemorySessionRepo;
  let agentClient: AgentPlatformClient;
  let assistant: AssistantService;

  beforeEach(() => {
    authRepo = new InMemoryAuthRepo();
    sessionRepo = new InMemorySessionRepo();
    authRepo.installations.set('T1', {
      id: 'inst-1',
      teamId: 'T1',
      workspaceId: 'org_1',
      botUserId: 'U_BOT',
      defaultAgentId: null,
      status: 'ACTIVE',
    });
    authRepo.users.set('org_1:T1:U1', {
      id: 'usr-1',
      workspaceId: 'org_1',
      teamId: 'T1',
      slackUserId: 'U1',
      platformUserId: 'clerk_user_1',
      platformOrgRole: 'org:member',
      status: 'VERIFIED',
    });

    agentClient = {
      listAgents: vi.fn(),
      executeAgent: vi.fn(),
      getChatThread: vi.fn(),
      streamChat: vi.fn().mockResolvedValue({
        chatId: 'chat-100',
        message: 'Answer from Matrix',
        toolCalls: [],
        citations: [],
        steps: [],
      }),
    };

    assistant = new AssistantService(
      new AuthorizationService(authRepo),
      new SessionService(sessionRepo),
      agentClient,
      createLogger('silent')
    );
  });

  it('creates a session on first DM and continues the same chatId on follow-up', async () => {
    const first = await assistant.handleUserMessage({
      teamId: 'T1',
      slackUserId: 'U1',
      channelId: 'D1',
      channelType: 'im',
      threadTs: '1700.1',
      prompt: 'Hello Matrix',
    });

    expect(first.chatId).toBe('chat-100');
    expect(first.text).toBe('Answer from Matrix');

    await assistant.handleUserMessage({
      teamId: 'T1',
      slackUserId: 'U1',
      channelId: 'D1',
      channelType: 'im',
      threadTs: '1700.1',
      prompt: 'Follow up question',
    });

    expect(agentClient.streamChat).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ chatId: 'chat-100' })
    );
  });

  it('rejects unmapped or revoked Slack users', async () => {
    await expect(
      assistant.handleUserMessage({
        teamId: 'T1',
        slackUserId: 'U_UNKNOWN',
        channelId: 'D1',
        channelType: 'im',
        threadTs: '1700.1',
        prompt: 'Hello',
      })
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('rejects inactive or missing workspace installations', async () => {
    await expect(
      assistant.handleUserMessage({
        teamId: 'T_OTHER',
        slackUserId: 'U1',
        channelId: 'D1',
        channelType: 'im',
        threadTs: '1700.1',
        prompt: 'Hello',
      })
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  it('enforces bot membership in channels and prevents unauthorized channel access', async () => {
    await expect(
      assistant.handleUserMessage({
        teamId: 'T1',
        slackUserId: 'U1',
        channelId: 'C_PRIVATE',
        channelType: 'channel',
        threadTs: '1700.2',
        prompt: 'Summarize',
        checkBotMembershipLive: async () => false,
      })
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('recovers gracefully when existing backend session is expired/unavailable', async () => {
    await sessionRepo.upsertSession({
      workspaceId: 'org_1',
      teamId: 'T1',
      slackUserId: 'U1',
      platformUserId: 'clerk_user_1',
      channelId: 'D1',
      threadTs: '1700.3',
      agentId: null,
      chatId: 'stale-chat',
    });

    vi.mocked(agentClient.streamChat)
      .mockRejectedValueOnce(
        new AgentPlatformError('Chat thread not found', {
          statusCode: 404,
          isSessionUnavailable: true,
        })
      )
      .mockResolvedValueOnce({
        chatId: 'fresh-chat',
        message: 'Recovered response',
        toolCalls: [],
        citations: [],
        steps: [],
      });

    const reply = await assistant.handleUserMessage({
      teamId: 'T1',
      slackUserId: 'U1',
      channelId: 'D1',
      channelType: 'im',
      threadTs: '1700.3',
      prompt: 'Hello again',
    });

    expect(reply.chatId).toBe('fresh-chat');
    expect(reply.text).toBe('Recovered response');
  });
});
