import crypto from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { Logger } from 'pino';
import type { JobQueueRepository } from '../../infrastructure/jobs/job-queue';
import type { AnalysisService } from '../analysis/analysis.service';
import type { ConversationAnalysis } from '../analysis/analysis.types';
import {
  ForbiddenError,
  type AuthorizationRepository,
  type AuthorizationService,
} from '../authorization/authorization.service';

export interface MonitoringConfigRecord {
  id: string;
  workspaceId: string;
  teamId: string;
  channelId: string;
  threadTs: string;
  enabled: boolean;
  paused: boolean;
  inactivitySeconds: number;
  analysisTypes: string[];
  recipientSlackUserIds: string[];
  configuredByUserId: string;
}

export interface ActivityRecord {
  workspaceId: string;
  teamId: string;
  channelId: string;
  threadTs: string;
  version: number;
  lastActivityAt: Date;
  dueAt: Date;
}

export interface StoredAnalysisRecord {
  id: string;
  workspaceId: string;
  conversationKey: string;
  analysisVersion: number;
  analysisType: string;
  gapFingerprint: string | null;
}

export interface MonitoringRepository {
  getConfig(
    workspaceId: string,
    teamId: string,
    channelId: string,
    threadTs: string
  ): Promise<MonitoringConfigRecord | null>;
  upsertConfig(
    input: Omit<MonitoringConfigRecord, 'id'>
  ): Promise<MonitoringConfigRecord>;
  updateStatus(
    workspaceId: string,
    teamId: string,
    channelId: string,
    threadTs: string,
    patch: { enabled?: boolean; paused?: boolean }
  ): Promise<void>;
  incrementActivity(
    workspaceId: string,
    teamId: string,
    channelId: string,
    threadTs: string,
    dueAt: Date
  ): Promise<ActivityRecord>;
  getActivity(
    workspaceId: string,
    teamId: string,
    channelId: string,
    threadTs: string
  ): Promise<ActivityRecord | null>;
  findLatestAnalysis(
    workspaceId: string,
    conversationKey: string,
    analysisType: string
  ): Promise<StoredAnalysisRecord | null>;
  saveAnalysis(input: {
    workspaceId: string;
    conversationKey: string;
    analysisVersion: number;
    analysisType: string;
    resultJson: ConversationAnalysis;
    gapFingerprint: string | null;
  }): Promise<StoredAnalysisRecord>;
  recordNotification(input: {
    workspaceId: string;
    analysisId: string;
    recipientSlackUserId: string;
    status: 'PENDING' | 'SENT' | 'SUPPRESSED' | 'FAILED';
    error?: string;
  }): Promise<void>;
  purgeOlderThan(cutoff: Date): Promise<{ analysesDeleted: number; receiptsDeleted: number }>;
}

export class PrismaMonitoringRepository implements MonitoringRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async getConfig(
    workspaceId: string,
    teamId: string,
    channelId: string,
    threadTs: string
  ): Promise<MonitoringConfigRecord | null> {
    return this.prisma.conversationMonitoring.findFirst({
      where: { workspaceId, teamId, channelId, threadTs },
    });
  }

  async upsertConfig(
    input: Omit<MonitoringConfigRecord, 'id'>
  ): Promise<MonitoringConfigRecord> {
    return this.prisma.conversationMonitoring.upsert({
      where: {
        teamId_channelId_threadTs: {
          teamId: input.teamId,
          channelId: input.channelId,
          threadTs: input.threadTs,
        },
      },
      create: input,
      update: {
        workspaceId: input.workspaceId,
        enabled: input.enabled,
        paused: input.paused,
        inactivitySeconds: input.inactivitySeconds,
        analysisTypes: input.analysisTypes,
        recipientSlackUserIds: input.recipientSlackUserIds,
        configuredByUserId: input.configuredByUserId,
      },
    });
  }

  async updateStatus(
    workspaceId: string,
    teamId: string,
    channelId: string,
    threadTs: string,
    patch: { enabled?: boolean; paused?: boolean }
  ): Promise<void> {
    await this.prisma.conversationMonitoring.updateMany({
      where: { workspaceId, teamId, channelId, threadTs },
      data: patch,
    });
  }

  async incrementActivity(
    workspaceId: string,
    teamId: string,
    channelId: string,
    threadTs: string,
    dueAt: Date
  ): Promise<ActivityRecord> {
    const now = new Date();
    return this.prisma.conversationActivity.upsert({
      where: {
        teamId_channelId_threadTs: { teamId, channelId, threadTs },
      },
      create: {
        workspaceId,
        teamId,
        channelId,
        threadTs,
        version: 1,
        lastActivityAt: now,
        dueAt,
      },
      update: {
        workspaceId,
        version: { increment: 1 },
        lastActivityAt: now,
        dueAt,
      },
    });
  }

  async getActivity(
    workspaceId: string,
    teamId: string,
    channelId: string,
    threadTs: string
  ): Promise<ActivityRecord | null> {
    return this.prisma.conversationActivity.findFirst({
      where: { workspaceId, teamId, channelId, threadTs },
    });
  }

  async findLatestAnalysis(
    workspaceId: string,
    conversationKey: string,
    analysisType: string
  ): Promise<StoredAnalysisRecord | null> {
    return this.prisma.conversationAnalysis.findFirst({
      where: { workspaceId, conversationKey, analysisType },
      orderBy: { analysisVersion: 'desc' },
      select: {
        id: true,
        workspaceId: true,
        conversationKey: true,
        analysisVersion: true,
        analysisType: true,
        gapFingerprint: true,
      },
    });
  }

  async saveAnalysis(input: {
    workspaceId: string;
    conversationKey: string;
    analysisVersion: number;
    analysisType: string;
    resultJson: ConversationAnalysis;
    gapFingerprint: string | null;
  }): Promise<StoredAnalysisRecord> {
    return this.prisma.conversationAnalysis.upsert({
      where: {
        conversationKey_analysisVersion_analysisType: {
          conversationKey: input.conversationKey,
          analysisVersion: input.analysisVersion,
          analysisType: input.analysisType,
        },
      },
      create: {
        workspaceId: input.workspaceId,
        conversationKey: input.conversationKey,
        analysisVersion: input.analysisVersion,
        analysisType: input.analysisType,
        resultJson: input.resultJson as unknown as Prisma.InputJsonValue,
        gapFingerprint: input.gapFingerprint,
      },
      update: {
        resultJson: input.resultJson as unknown as Prisma.InputJsonValue,
        gapFingerprint: input.gapFingerprint,
      },
      select: {
        id: true,
        workspaceId: true,
        conversationKey: true,
        analysisVersion: true,
        analysisType: true,
        gapFingerprint: true,
      },
    });
  }

  async recordNotification(input: {
    workspaceId: string;
    analysisId: string;
    recipientSlackUserId: string;
    status: 'PENDING' | 'SENT' | 'SUPPRESSED' | 'FAILED';
    error?: string;
  }): Promise<void> {
    await this.prisma.conversationNotification.create({
      data: {
        workspaceId: input.workspaceId,
        analysisId: input.analysisId,
        recipientSlackUserId: input.recipientSlackUserId,
        status: input.status,
        sentAt: input.status === 'SENT' ? new Date() : null,
        error: input.error,
      },
    });
  }

  async purgeOlderThan(cutoff: Date): Promise<{ analysesDeleted: number; receiptsDeleted: number }> {
    const [analyses, receipts] = await this.prisma.$transaction([
      this.prisma.conversationAnalysis.deleteMany({
        where: { createdAt: { lt: cutoff } },
      }),
      this.prisma.slackEventReceipt.deleteMany({
        where: { expiresAt: { lt: cutoff } },
      }),
    ]);
    return {
      analysesDeleted: analyses.count,
      receiptsDeleted: receipts.count,
    };
  }
}

export interface MonitoringNotificationSender {
  sendPrivateNotification(params: {
    teamId: string;
    recipientSlackUserId: string;
    channelId: string;
    text: string;
  }): Promise<void>;
}

export interface MonitoringJobPayload {
  workspaceId: string;
  teamId: string;
  channelId: string;
  channelType: 'im' | 'channel' | 'group';
  threadTs: string;
  version: number;
  triggeredBySlackUserId: string;
}

export const MONITOR_ANALYZE_JOB_TYPE = 'conversation.monitor.analyze';

export function computeGapFingerprint(analysis: ConversationAnalysis): string | null {
  if (!analysis.gaps.length) return null;
  const normalized = analysis.gaps
    .map((g) => `${g.severity}:${g.question.trim().toLowerCase()}`)
    .sort()
    .join('|');
  return crypto.createHash('sha256').update(normalized).digest('hex');
}

export interface MonitoringServiceOptions {
  globalEnabled: boolean;
  defaultDebounceSeconds: number;
  monitoringRepo: MonitoringRepository;
  authRepo: AuthorizationRepository;
  authService: AuthorizationService;
  jobQueue: JobQueueRepository;
  analysisService: AnalysisService;
  notificationSender: MonitoringNotificationSender;
  logger: Logger;
}

const ALLOWED_CONFIGURE_ROLES = new Set(['org:admin', 'org:editor']);

export class MonitoringService {
  constructor(private readonly opts: MonitoringServiceOptions) {}

  async enable(input: {
    teamId: string;
    slackUserId: string;
    channelId: string;
    channelType: 'im' | 'channel' | 'group';
    threadTs?: string;
    inactivitySeconds?: number;
    recipientSlackUserIds?: string[];
    checkBotMembershipLive?: (channelId: string) => Promise<boolean>;
  }): Promise<MonitoringConfigRecord> {
    const actor = await this.opts.authService.authorizeInteraction({
      teamId: input.teamId,
      slackUserId: input.slackUserId,
      channelId: input.channelId,
      channelType: input.channelType,
      checkBotMembershipLive: input.checkBotMembershipLive,
    });

    if (actor.platformOrgRole && !ALLOWED_CONFIGURE_ROLES.has(actor.platformOrgRole)) {
      throw new ForbiddenError('Admin or editor role is required to configure monitoring');
    }

    const threadTs = input.threadTs || 'root';
    const recipients =
      input.recipientSlackUserIds && input.recipientSlackUserIds.length > 0
        ? input.recipientSlackUserIds
        : [input.slackUserId];

    return this.opts.monitoringRepo.upsertConfig({
      workspaceId: actor.workspaceId,
      teamId: input.teamId,
      channelId: input.channelId,
      threadTs,
      enabled: true,
      paused: false,
      inactivitySeconds: input.inactivitySeconds ?? this.opts.defaultDebounceSeconds,
      analysisTypes: ['gaps'],
      recipientSlackUserIds: recipients,
      configuredByUserId: actor.platformUserId,
    });
  }

  async pause(input: {
    teamId: string;
    slackUserId: string;
    channelId: string;
    channelType: 'im' | 'channel' | 'group';
    threadTs?: string;
  }): Promise<void> {
    const actor = await this.opts.authService.authorizeInteraction({
      teamId: input.teamId,
      slackUserId: input.slackUserId,
      channelId: input.channelId,
      channelType: input.channelType,
    });
    if (actor.platformOrgRole && !ALLOWED_CONFIGURE_ROLES.has(actor.platformOrgRole)) {
      throw new ForbiddenError('Admin or editor role is required to pause monitoring');
    }
    await this.opts.monitoringRepo.updateStatus(
      actor.workspaceId,
      input.teamId,
      input.channelId,
      input.threadTs || 'root',
      { paused: true }
    );
  }

  async disable(input: {
    teamId: string;
    slackUserId: string;
    channelId: string;
    channelType: 'im' | 'channel' | 'group';
    threadTs?: string;
  }): Promise<void> {
    const actor = await this.opts.authService.authorizeInteraction({
      teamId: input.teamId,
      slackUserId: input.slackUserId,
      channelId: input.channelId,
      channelType: input.channelType,
    });
    if (actor.platformOrgRole && !ALLOWED_CONFIGURE_ROLES.has(actor.platformOrgRole)) {
      throw new ForbiddenError('Admin or editor role is required to disable monitoring');
    }
    await this.opts.monitoringRepo.updateStatus(
      actor.workspaceId,
      input.teamId,
      input.channelId,
      input.threadTs || 'root',
      { enabled: false }
    );
  }

  async processMessageEvent(input: {
    teamId: string;
    channelId: string;
    channelType: 'im' | 'channel' | 'group';
    threadTs?: string;
    slackUserId: string;
  }): Promise<{ scheduled: boolean; version?: number }> {
    if (!this.opts.globalEnabled) {
      return { scheduled: false };
    }

    const installation = await this.opts.authRepo.findInstallationByTeamId(input.teamId);
    if (!installation || installation.status !== 'ACTIVE') {
      return { scheduled: false };
    }

    const scopeThreadTs = input.threadTs || 'root';
    const config =
      (await this.opts.monitoringRepo.getConfig(
        installation.workspaceId,
        input.teamId,
        input.channelId,
        scopeThreadTs
      )) ||
      (scopeThreadTs !== 'root'
        ? await this.opts.monitoringRepo.getConfig(
            installation.workspaceId,
            input.teamId,
            input.channelId,
            'root'
          )
        : null);

    if (!config || !config.enabled || config.paused) {
      return { scheduled: false };
    }

    const conversation = await this.opts.authRepo.findConversation(
      installation.workspaceId,
      input.teamId,
      input.channelId
    );
    if (input.channelType !== 'im' && !conversation?.isBotMember) {
      return { scheduled: false };
    }

    const dueAt = new Date(Date.now() + config.inactivitySeconds * 1000);
    const activity = await this.opts.monitoringRepo.incrementActivity(
      installation.workspaceId,
      input.teamId,
      input.channelId,
      scopeThreadTs,
      dueAt
    );

    const keyPrefix = `monitor:${input.teamId}:${input.channelId}:${scopeThreadTs}:`;
    await this.opts.jobQueue.supersedePendingByPrefix(installation.workspaceId, keyPrefix);

    await this.opts.jobQueue.enqueue({
      workspaceId: installation.workspaceId,
      jobType: MONITOR_ANALYZE_JOB_TYPE,
      idempotencyKey: `${keyPrefix}v${activity.version}`,
      dueAt,
      payload: {
        workspaceId: installation.workspaceId,
        teamId: input.teamId,
        channelId: input.channelId,
        channelType: input.channelType,
        threadTs: scopeThreadTs,
        version: activity.version,
        triggeredBySlackUserId: input.slackUserId,
      } satisfies MonitoringJobPayload,
    });

    return { scheduled: true, version: activity.version };
  }

  async executeMonitoringJob(payload: MonitoringJobPayload): Promise<void> {
    if (!this.opts.globalEnabled) {
      this.opts.logger.info('Monitoring globally disabled; skipping job');
      return;
    }

    const config =
      (await this.opts.monitoringRepo.getConfig(
        payload.workspaceId,
        payload.teamId,
        payload.channelId,
        payload.threadTs
      )) ||
      (await this.opts.monitoringRepo.getConfig(
        payload.workspaceId,
        payload.teamId,
        payload.channelId,
        'root'
      ));

    if (!config || !config.enabled || config.paused) {
      this.opts.logger.info({ channelId: payload.channelId }, 'Monitoring disabled or paused; skipping');
      return;
    }

    const activity = await this.opts.monitoringRepo.getActivity(
      payload.workspaceId,
      payload.teamId,
      payload.channelId,
      payload.threadTs
    );
    if (!activity || activity.version !== payload.version) {
      this.opts.logger.info(
        { jobVersion: payload.version, currentVersion: activity?.version },
        'Superseding stale monitoring job'
      );
      return;
    }

    const conversationKey = `${payload.teamId}:${payload.channelId}:${payload.threadTs}`;
    const outcome = await this.opts.analysisService.analyzeConversation({
      teamId: payload.teamId,
      slackUserId: payload.triggeredBySlackUserId,
      channelId: payload.channelId,
      channelType: payload.channelType,
      threadTs: payload.threadTs === 'root' ? undefined : payload.threadTs,
      operation: 'gaps',
    });

    const gapFingerprint = computeGapFingerprint(outcome.analysis);
    const previous = await this.opts.monitoringRepo.findLatestAnalysis(
      payload.workspaceId,
      conversationKey,
      'gaps'
    );

    const saved = await this.opts.monitoringRepo.saveAnalysis({
      workspaceId: payload.workspaceId,
      conversationKey,
      analysisVersion: payload.version,
      analysisType: 'gaps',
      resultJson: outcome.analysis,
      gapFingerprint,
    });

    // Suppress low-value or unchanged gap notifications
    if (!gapFingerprint || previous?.gapFingerprint === gapFingerprint) {
      for (const recipient of config.recipientSlackUserIds) {
        await this.opts.monitoringRepo.recordNotification({
          workspaceId: payload.workspaceId,
          analysisId: saved.id,
          recipientSlackUserId: recipient,
          status: 'SUPPRESSED',
        });
      }
      return;
    }

    const gapLines = outcome.analysis.gaps
      .slice(0, 5)
      .map((g) => `• *[${g.severity}]* ${g.question} — _${g.reason}_`)
      .join('\n');
    const notificationText = `*Unresolved gaps detected in <#${payload.channelId}>:*\n${gapLines}`;

    // Re-check recipient authorization before delivery
    for (const recipientSlackUserId of config.recipientSlackUserIds) {
      const mapping = await this.opts.authRepo.findUserMapping(
        payload.workspaceId,
        payload.teamId,
        recipientSlackUserId
      );
      if (!mapping || mapping.status !== 'VERIFIED') {
        await this.opts.monitoringRepo.recordNotification({
          workspaceId: payload.workspaceId,
          analysisId: saved.id,
          recipientSlackUserId,
          status: 'SUPPRESSED',
          error: 'Recipient user mapping is missing or revoked',
        });
        continue;
      }

      try {
        await this.opts.notificationSender.sendPrivateNotification({
          teamId: payload.teamId,
          recipientSlackUserId,
          channelId: payload.channelId,
          text: notificationText,
        });
        await this.opts.monitoringRepo.recordNotification({
          workspaceId: payload.workspaceId,
          analysisId: saved.id,
          recipientSlackUserId,
          status: 'SENT',
        });
      } catch (err) {
        await this.opts.monitoringRepo.recordNotification({
          workspaceId: payload.workspaceId,
          analysisId: saved.id,
          recipientSlackUserId,
          status: 'FAILED',
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  async purgeExpiredData(retentionDays: number): Promise<{ analysesDeleted: number; receiptsDeleted: number }> {
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
    return this.opts.monitoringRepo.purgeOlderThan(cutoff);
  }
}
