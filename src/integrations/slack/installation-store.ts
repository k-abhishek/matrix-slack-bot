import type {
  Installation,
  InstallationQuery,
  InstallationStore,
} from '@slack/bolt';
import type { PrismaClient } from '@prisma/client';
import type { AuditService } from '../../infrastructure/security/audit.service';
import type { TokenVaultService } from '../../infrastructure/security/token-vault';

export interface PrismaInstallationStoreOptions {
  prisma: PrismaClient;
  vault: TokenVaultService;
  audit?: AuditService;
}

export class PrismaInstallationStore implements InstallationStore {
  constructor(private readonly opts: PrismaInstallationStoreOptions) {}

  async storeInstallation<AuthVersion extends 'v1' | 'v2'>(
    installation: Installation<AuthVersion, boolean>
  ): Promise<void> {
    const teamId = installation.team?.id;
    const botToken = installation.bot?.token;
    const botUserId = installation.bot?.userId;

    if (!teamId || !botToken || !botUserId) {
      throw new Error('Slack installation missing required team.id, bot.token, or bot.userId');
    }

    const encrypted = this.opts.vault.encrypt(botToken);
    const workspaceId =
      (installation.metadata ? this.extractWorkspaceId(installation.metadata) : undefined) ||
      teamId;

    await this.opts.prisma.slackInstallation.upsert({
      where: { teamId },
      create: {
        teamId,
        enterpriseId: installation.enterprise?.id ?? null,
        workspaceId,
        teamName: installation.team?.name ?? null,
        botUserId,
        encryptedBotToken: encrypted.encryptedData,
        tokenIv: encrypted.iv,
        tokenAuthTag: encrypted.authTag,
        tokenKeyId: encrypted.keyId,
        scopes: installation.bot?.scopes ?? [],
        status: 'ACTIVE',
        installedByUserId: installation.user?.id ?? null,
        installedAt: new Date(),
      },
      update: {
        enterpriseId: installation.enterprise?.id ?? null,
        teamName: installation.team?.name ?? null,
        botUserId,
        encryptedBotToken: encrypted.encryptedData,
        tokenIv: encrypted.iv,
        tokenAuthTag: encrypted.authTag,
        tokenKeyId: encrypted.keyId,
        scopes: installation.bot?.scopes ?? [],
        status: 'ACTIVE',
        revokedAt: null,
      },
    });

    await this.opts.audit?.record({
      workspaceId,
      actorSlackUserId: installation.user?.id,
      operation: 'slack.installation.store',
      resource: `team:${teamId}`,
      outcome: 'SUCCESS',
    });
  }

  async fetchInstallation(
    query: InstallationQuery<boolean>
  ): Promise<Installation<'v2', boolean>> {
    const teamId = query.teamId;
    if (!teamId) {
      throw new Error('Cannot fetch installation without teamId');
    }

    const record = await this.opts.prisma.slackInstallation.findUnique({
      where: { teamId },
    });

    if (!record || record.status !== 'ACTIVE') {
      throw new Error(`No active Slack installation found for team ${teamId}`);
    }

    const botToken = this.opts.vault.decrypt({
      encryptedData: record.encryptedBotToken,
      iv: record.tokenIv,
      authTag: record.tokenAuthTag,
      keyId: record.tokenKeyId,
    });

    return {
      team: { id: record.teamId, name: record.teamName ?? undefined },
      enterprise: record.enterpriseId ? { id: record.enterpriseId } : undefined,
      bot: {
        token: botToken,
        userId: record.botUserId,
        id: record.botUserId,
        scopes: record.scopes,
      },
      user: {
        id: record.installedByUserId ?? '',
        token: undefined,
        scopes: undefined,
      },
    };
  }

  async deleteInstallation(query: InstallationQuery<boolean>): Promise<void> {
    const teamId = query.teamId;
    if (typeof teamId !== 'string' || !teamId) return;

    const existing = await this.opts.prisma.slackInstallation.findUnique({
      where: { teamId },
      select: { workspaceId: true },
    });

    if (!existing) return;

    await this.opts.prisma.slackInstallation.update({
      where: { teamId },
      data: {
        status: 'REVOKED',
        revokedAt: new Date(),
        encryptedBotToken: '',
        tokenIv: '',
        tokenAuthTag: '',
      },
    });

    await this.opts.audit?.record({
      workspaceId: existing.workspaceId,
      operation: 'slack.installation.revoke',
      resource: `team:${teamId}`,
      outcome: 'SUCCESS',
    });
  }

  private extractWorkspaceId(metadata: string): string | undefined {
    try {
      const parsed = JSON.parse(metadata) as { workspaceId?: string };
      return parsed.workspaceId;
    } catch {
      return undefined;
    }
  }
}
