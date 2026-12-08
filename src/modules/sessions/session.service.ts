import type { PrismaClient } from '@prisma/client';

export interface AgentSessionRecord {
  id: string;
  workspaceId: string;
  teamId: string;
  slackUserId: string;
  platformUserId: string;
  channelId: string;
  threadTs: string;
  agentId: string | null;
  chatId: string;
  status: 'ACTIVE' | 'EXPIRED' | 'CLOSED';
}

export interface SessionKey {
  workspaceId: string;
  teamId: string;
  slackUserId: string;
  channelId: string;
  threadTs: string;
}

export interface SessionRepository {
  findActiveSession(key: SessionKey): Promise<AgentSessionRecord | null>;
  upsertSession(
    key: SessionKey & {
      platformUserId: string;
      agentId: string | null;
      chatId: string;
    }
  ): Promise<AgentSessionRecord>;
  markExpired(workspaceId: string, sessionId: string): Promise<void>;
}

export class PrismaSessionRepository implements SessionRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findActiveSession(key: SessionKey): Promise<AgentSessionRecord | null> {
    const row = await this.prisma.slackAgentSession.findFirst({
      where: {
        workspaceId: key.workspaceId,
        teamId: key.teamId,
        slackUserId: key.slackUserId,
        channelId: key.channelId,
        threadTs: key.threadTs,
        status: 'ACTIVE',
      },
    });
    return row;
  }

  async upsertSession(
    input: SessionKey & {
      platformUserId: string;
      agentId: string | null;
      chatId: string;
    }
  ): Promise<AgentSessionRecord> {
    const row = await this.prisma.slackAgentSession.upsert({
      where: {
        teamId_channelId_threadTs_slackUserId: {
          teamId: input.teamId,
          channelId: input.channelId,
          threadTs: input.threadTs,
          slackUserId: input.slackUserId,
        },
      },
      create: {
        workspaceId: input.workspaceId,
        teamId: input.teamId,
        slackUserId: input.slackUserId,
        platformUserId: input.platformUserId,
        channelId: input.channelId,
        threadTs: input.threadTs,
        agentId: input.agentId,
        chatId: input.chatId,
        status: 'ACTIVE',
        lastUsedAt: new Date(),
      },
      update: {
        workspaceId: input.workspaceId,
        platformUserId: input.platformUserId,
        agentId: input.agentId,
        chatId: input.chatId,
        status: 'ACTIVE',
        lastUsedAt: new Date(),
      },
    });
    return row;
  }

  async markExpired(workspaceId: string, sessionId: string): Promise<void> {
    await this.prisma.slackAgentSession.updateMany({
      where: {
        id: sessionId,
        workspaceId,
      },
      data: {
        status: 'EXPIRED',
      },
    });
  }
}

export class SessionService {
  constructor(private readonly repo: SessionRepository) {}

  async getActiveSession(key: SessionKey): Promise<AgentSessionRecord | null> {
    return this.repo.findActiveSession(key);
  }

  async saveSession(
    input: SessionKey & {
      platformUserId: string;
      agentId: string | null;
      chatId: string;
    }
  ): Promise<AgentSessionRecord> {
    return this.repo.upsertSession(input);
  }

  async markSessionExpired(workspaceId: string, sessionId: string): Promise<void> {
    await this.repo.markExpired(workspaceId, sessionId);
  }
}
