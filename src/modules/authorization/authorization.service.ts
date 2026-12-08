import type { PrismaClient } from '@prisma/client';
import { AppError, UnauthorizedError } from '../../shared/errors/app-error';

export class ForbiddenError extends AppError {
  constructor(message = 'Forbidden') {
    super(message, 403, 'FORBIDDEN');
  }
}

export interface InstallationRecord {
  id: string;
  teamId: string;
  workspaceId: string;
  botUserId: string;
  defaultAgentId: string | null;
  status: 'ACTIVE' | 'SUSPENDED' | 'REVOKED';
}

export interface UserMappingRecord {
  id: string;
  workspaceId: string;
  teamId: string;
  slackUserId: string;
  platformUserId: string;
  platformOrgRole: string | null;
  status: 'VERIFIED' | 'PENDING' | 'REVOKED';
}

export interface ConversationMembershipRecord {
  workspaceId: string;
  teamId: string;
  channelId: string;
  channelType: string;
  isBotMember: boolean;
}

export interface AuthorizationRepository {
  findInstallationByTeamId(teamId: string): Promise<InstallationRecord | null>;
  findUserMapping(
    workspaceId: string,
    teamId: string,
    slackUserId: string
  ): Promise<UserMappingRecord | null>;
  findConversation(
    workspaceId: string,
    teamId: string,
    channelId: string
  ): Promise<ConversationMembershipRecord | null>;
  upsertConversation(record: ConversationMembershipRecord): Promise<void>;
}

export class PrismaAuthorizationRepository implements AuthorizationRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findInstallationByTeamId(teamId: string): Promise<InstallationRecord | null> {
    const row = await this.prisma.slackInstallation.findUnique({
      where: { teamId },
      select: {
        id: true,
        teamId: true,
        workspaceId: true,
        botUserId: true,
        defaultAgentId: true,
        status: true,
      },
    });
    return row;
  }

  async findUserMapping(
    workspaceId: string,
    teamId: string,
    slackUserId: string
  ): Promise<UserMappingRecord | null> {
    const row = await this.prisma.slackUserMapping.findFirst({
      where: { workspaceId, teamId, slackUserId },
      select: {
        id: true,
        workspaceId: true,
        teamId: true,
        slackUserId: true,
        platformUserId: true,
        platformOrgRole: true,
        status: true,
      },
    });
    return row;
  }

  async findConversation(
    workspaceId: string,
    teamId: string,
    channelId: string
  ): Promise<ConversationMembershipRecord | null> {
    const row = await this.prisma.slackConversation.findFirst({
      where: { workspaceId, teamId, channelId },
      select: {
        workspaceId: true,
        teamId: true,
        channelId: true,
        channelType: true,
        isBotMember: true,
      },
    });
    return row;
  }

  async upsertConversation(record: ConversationMembershipRecord): Promise<void> {
    await this.prisma.slackConversation.upsert({
      where: {
        teamId_channelId: {
          teamId: record.teamId,
          channelId: record.channelId,
        },
      },
      create: {
        workspaceId: record.workspaceId,
        teamId: record.teamId,
        channelId: record.channelId,
        channelType: record.channelType,
        isBotMember: record.isBotMember,
        lastCheckedAt: new Date(),
      },
      update: {
        workspaceId: record.workspaceId,
        channelType: record.channelType,
        isBotMember: record.isBotMember,
        lastCheckedAt: new Date(),
      },
    });
  }
}

export interface AuthorizeRequestInput {
  teamId: string;
  slackUserId: string;
  channelId: string;
  channelType: 'im' | 'channel' | 'group';
  checkBotMembershipLive?: (channelId: string) => Promise<boolean>;
}

export interface AuthorizedActorContext {
  workspaceId: string;
  teamId: string;
  botUserId: string;
  defaultAgentId: string | null;
  slackUserId: string;
  platformUserId: string;
  platformOrgRole?: string;
}

export class AuthorizationService {
  constructor(private readonly repo: AuthorizationRepository) {}

  async authorizeInteraction(input: AuthorizeRequestInput): Promise<AuthorizedActorContext> {
    const installation = await this.repo.findInstallationByTeamId(input.teamId);
    if (!installation || installation.status !== 'ACTIVE') {
      throw new UnauthorizedError('Slack workspace installation is missing or inactive');
    }

    const userMapping = await this.repo.findUserMapping(
      installation.workspaceId,
      input.teamId,
      input.slackUserId
    );
    if (!userMapping || userMapping.status !== 'VERIFIED') {
      throw new ForbiddenError(
        'Your Slack account is not linked to an authorized Matrix workspace user'
      );
    }

    // DMs ('im') are direct to the bot; channels/groups require verified bot membership
    if (input.channelType !== 'im') {
      const existing = await this.repo.findConversation(
        installation.workspaceId,
        input.teamId,
        input.channelId
      );

      let isMember = existing?.isBotMember ?? false;
      if (!isMember && input.checkBotMembershipLive) {
        isMember = await input.checkBotMembershipLive(input.channelId);
        await this.repo.upsertConversation({
          workspaceId: installation.workspaceId,
          teamId: input.teamId,
          channelId: input.channelId,
          channelType: input.channelType,
          isBotMember: isMember,
        });
      }

      if (!isMember) {
        throw new ForbiddenError('The Matrix bot is not a member of this conversation');
      }
    }

    return {
      workspaceId: installation.workspaceId,
      teamId: installation.teamId,
      botUserId: installation.botUserId,
      defaultAgentId: installation.defaultAgentId,
      slackUserId: input.slackUserId,
      platformUserId: userMapping.platformUserId,
      platformOrgRole: userMapping.platformOrgRole ?? undefined,
    };
  }
}
