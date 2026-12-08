import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createLogger } from '../src/infrastructure/logger/logger';
import {
  type BackgroundJobRecord,
  type EnqueueJobInput,
  type JobQueueRepository,
  WorkerRunner,
} from '../src/infrastructure/jobs/job-queue';
import {
  type ActivityRecord,
  type MonitoringConfigRecord,
  type MonitoringRepository,
  MonitoringService,
  type StoredAnalysisRecord,
} from '../src/modules/monitoring/monitoring.service';
import type {
  AuthorizationRepository,
  ConversationMembershipRecord,
  InstallationRecord,
  UserMappingRecord,
} from '../src/modules/authorization/authorization.service';
import { AuthorizationService } from '../src/modules/authorization/authorization.service';

class InMemoryJobQueue implements JobQueueRepository {
  jobs: BackgroundJobRecord[] = [];

  async enqueue(input: EnqueueJobInput): Promise<BackgroundJobRecord | null> {
    if (this.jobs.some((j) => j.idempotencyKey === input.idempotencyKey)) {
      return null;
    }
    const rec: BackgroundJobRecord = {
      id: `job-${this.jobs.length + 1}`,
      workspaceId: input.workspaceId,
      jobType: input.jobType,
      idempotencyKey: input.idempotencyKey,
      payload: input.payload,
      status: 'PENDING',
      dueAt: input.dueAt,
      attempts: 0,
      maxAttempts: input.maxAttempts ?? 3,
      lockedBy: null,
      lockedAt: null,
      lastError: null,
    };
    this.jobs.push(rec);
    return rec;
  }

  async supersedePendingByPrefix(workspaceId: string, keyPrefix: string): Promise<number> {
    let count = 0;
    for (const j of this.jobs) {
      if (
        j.workspaceId === workspaceId &&
        j.status === 'PENDING' &&
        j.idempotencyKey.startsWith(keyPrefix)
      ) {
        j.status = 'SUPERSEDED';
        count++;
      }
    }
    return count;
  }

  async claimNextDueJob(workerId: string, now = new Date()): Promise<BackgroundJobRecord | null> {
    const job = this.jobs
      .filter((j) => j.status === 'PENDING' && j.dueAt <= now)
      .sort((a, b) => a.dueAt.getTime() - b.dueAt.getTime())[0];
    if (!job) return null;
    job.status = 'PROCESSING';
    job.lockedBy = workerId;
    job.lockedAt = now;
    job.attempts += 1;
    return { ...job };
  }

  async markCompleted(jobId: string): Promise<void> {
    const job = this.jobs.find((j) => j.id === jobId);
    if (job) {
      job.status = 'COMPLETED';
      job.lockedBy = null;
      job.lockedAt = null;
    }
  }

  async markFailedOrRetry(params: {
    jobId: string;
    attempts: number;
    maxAttempts: number;
    error: string;
    retryable: boolean;
    nextDueAt: Date;
  }): Promise<void> {
    const job = this.jobs.find((j) => j.id === params.jobId);
    if (!job) return;
    const retry = params.retryable && params.attempts < params.maxAttempts;
    job.status = retry ? 'PENDING' : 'FAILED';
    if (retry) job.dueAt = params.nextDueAt;
    job.lockedBy = null;
    job.lockedAt = null;
    job.lastError = params.error;
  }

  async recoverStaleLocks(staleBefore: Date): Promise<number> {
    let count = 0;
    for (const j of this.jobs) {
      if (j.status === 'PROCESSING' && j.lockedAt && j.lockedAt < staleBefore) {
        j.status = 'PENDING';
        j.lockedBy = null;
        j.lockedAt = null;
        count++;
      }
    }
    return count;
  }
}

class InMemoryMonitoringRepo implements MonitoringRepository {
  configs = new Map<string, MonitoringConfigRecord>();
  activities = new Map<string, ActivityRecord>();
  analyses: StoredAnalysisRecord[] = [];
  notifications: Array<{ recipientSlackUserId: string; status: string }> = [];

  private key(w: string, t: string, c: string, th: string) {
    return `${w}:${t}:${c}:${th}`;
  }

  async getConfig(w: string, t: string, c: string, th: string) {
    return this.configs.get(this.key(w, t, c, th)) ?? null;
  }

  async upsertConfig(input: Omit<MonitoringConfigRecord, 'id'>) {
    const rec: MonitoringConfigRecord = { id: 'cfg-1', ...input };
    this.configs.set(
      this.key(input.workspaceId, input.teamId, input.channelId, input.threadTs),
      rec
    );
    return rec;
  }

  async updateStatus(w: string, t: string, c: string, th: string, patch: { enabled?: boolean; paused?: boolean }) {
    const k = this.key(w, t, c, th);
    const existing = this.configs.get(k);
    if (existing) {
      this.configs.set(k, { ...existing, ...patch });
    }
  }

  async incrementActivity(w: string, t: string, c: string, th: string, dueAt: Date) {
    const k = this.key(w, t, c, th);
    const existing = this.activities.get(k);
    const rec: ActivityRecord = {
      workspaceId: w,
      teamId: t,
      channelId: c,
      threadTs: th,
      version: (existing?.version ?? 0) + 1,
      lastActivityAt: new Date(),
      dueAt,
    };
    this.activities.set(k, rec);
    return rec;
  }

  async getActivity(w: string, t: string, c: string, th: string) {
    return this.activities.get(this.key(w, t, c, th)) ?? null;
  }

  async findLatestAnalysis(w: string, ck: string, at: string) {
    return (
      [...this.analyses]
        .filter((a) => a.workspaceId === w && a.conversationKey === ck && a.analysisType === at)
        .sort((a, b) => b.analysisVersion - a.analysisVersion)[0] ?? null
    );
  }

  async saveAnalysis(input: {
    workspaceId: string;
    conversationKey: string;
    analysisVersion: number;
    analysisType: string;
    gapFingerprint: string | null;
  }) {
    const rec: StoredAnalysisRecord = {
      id: `an-${this.analyses.length + 1}`,
      workspaceId: input.workspaceId,
      conversationKey: input.conversationKey,
      analysisVersion: input.analysisVersion,
      analysisType: input.analysisType,
      gapFingerprint: input.gapFingerprint,
    };
    this.analyses.push(rec);
    return rec;
  }

  async recordNotification(input: { recipientSlackUserId: string; status: string }) {
    this.notifications.push({
      recipientSlackUserId: input.recipientSlackUserId,
      status: input.status,
    });
  }

  async purgeOlderThan() {
    return { analysesDeleted: 0, receiptsDeleted: 0 };
  }
}

describe('Phase 5: Opt-in Monitoring and PostgreSQL Worker', () => {
  const logger = createLogger('silent');
  let queue: InMemoryJobQueue;
  let monitoringRepo: InMemoryMonitoringRepo;
  let authRepo: AuthorizationRepository;
  let userStatus: 'VERIFIED' | 'REVOKED';
  let analysisService: any;
  let notificationSender: any;
  let monitoringService: MonitoringService;

  beforeEach(() => {
    queue = new InMemoryJobQueue();
    monitoringRepo = new InMemoryMonitoringRepo();
    userStatus = 'VERIFIED';

    authRepo = {
      findInstallationByTeamId: async (): Promise<InstallationRecord> => ({
        id: 'i1',
        teamId: 'T1',
        workspaceId: 'org_1',
        botUserId: 'U_BOT',
        defaultAgentId: null,
        status: 'ACTIVE',
      }),
      findUserMapping: async (_w, _t, slackUserId): Promise<UserMappingRecord> => ({
        id: 'u1',
        workspaceId: 'org_1',
        teamId: 'T1',
        slackUserId,
        platformUserId: 'clerk_1',
        platformOrgRole: 'org:admin',
        status: userStatus,
      }),
      findConversation: async (): Promise<ConversationMembershipRecord> => ({
        workspaceId: 'org_1',
        teamId: 'T1',
        channelId: 'C1',
        channelType: 'channel',
        isBotMember: true,
      }),
      upsertConversation: async () => undefined,
    };

    analysisService = {
      analyzeConversation: vi.fn().mockResolvedValue({
        operation: 'gaps',
        channelId: 'C1',
        messageCount: 5,
        truncated: false,
        empty: false,
        permalinksByTs: {},
        analysis: {
          summary: 'Summary',
          keyPoints: [],
          decisions: [],
          gaps: [
            {
              question: 'Who owns the rollout?',
              reason: 'No owner assigned',
              severity: 'high',
              evidenceType: 'explicit',
              sourceMessageTs: ['1700.1'],
            },
          ],
          actionItems: [],
        },
      }),
    };

    notificationSender = {
      sendPrivateNotification: vi.fn().mockResolvedValue(undefined),
    };

    monitoringService = new MonitoringService({
      globalEnabled: true,
      defaultDebounceSeconds: 300,
      monitoringRepo,
      authRepo,
      authService: new AuthorizationService(authRepo),
      jobQueue: queue,
      analysisService,
      notificationSender,
      logger,
    });
  });

  it('debounces messages, increments version, and supersedes stale pending jobs', async () => {
    await monitoringService.enable({
      teamId: 'T1',
      slackUserId: 'U1',
      channelId: 'C1',
      channelType: 'channel',
    });

    const first = await monitoringService.processMessageEvent({
      teamId: 'T1',
      channelId: 'C1',
      channelType: 'channel',
      slackUserId: 'U1',
    });
    expect(first).toEqual({ scheduled: true, version: 1 });

    const second = await monitoringService.processMessageEvent({
      teamId: 'T1',
      channelId: 'C1',
      channelType: 'channel',
      slackUserId: 'U1',
    });
    expect(second).toEqual({ scheduled: true, version: 2 });

    expect(queue.jobs).toHaveLength(2);
    expect(queue.jobs[0].status).toBe('SUPERSEDED');
    expect(queue.jobs[1].status).toBe('PENDING');
  });

  it('deduplicates idempotency keys and supports concurrent worker claims without overlap', async () => {
    const dueAt = new Date(Date.now() - 1000);
    const j1 = await queue.enqueue({
      workspaceId: 'org_1',
      jobType: 'test.job',
      idempotencyKey: 'dup-key-1',
      payload: { n: 1 },
      dueAt,
    });
    const dup = await queue.enqueue({
      workspaceId: 'org_1',
      jobType: 'test.job',
      idempotencyKey: 'dup-key-1',
      payload: { n: 1 },
      dueAt,
    });
    expect(j1).not.toBeNull();
    expect(dup).toBeNull();

    await queue.enqueue({
      workspaceId: 'org_1',
      jobType: 'test.job',
      idempotencyKey: 'key-2',
      payload: { n: 2 },
      dueAt,
    });

    const handled: number[] = [];
    const runnerA = new WorkerRunner({
      workerId: 'wA',
      queue,
      logger,
      handlers: {
        'test.job': async (job) => {
          handled.push(job.payload.n as number);
        },
      },
    });
    const runnerB = new WorkerRunner({
      workerId: 'wB',
      queue,
      logger,
      handlers: {
        'test.job': async (job) => {
          handled.push(job.payload.n as number);
        },
      },
    });

    await Promise.all([runnerA.processOnce(), runnerB.processOnce()]);
    expect(handled.sort()).toEqual([1, 2]);
  });

  it('recovers stale locks after worker crash', async () => {
    const staleTime = new Date(Date.now() - 300_000);
    queue.jobs.push({
      id: 'crashed-1',
      workspaceId: 'org_1',
      jobType: 'test.job',
      idempotencyKey: 'crash-key',
      payload: { recovered: true },
      status: 'PROCESSING',
      dueAt: staleTime,
      attempts: 1,
      maxAttempts: 3,
      lockedBy: 'dead-worker',
      lockedAt: staleTime,
      lastError: null,
    });

    const fn = vi.fn().mockResolvedValue(undefined);
    const runner = new WorkerRunner({
      workerId: 'w-new',
      queue,
      leaseTimeoutMs: 60_000,
      logger,
      handlers: { 'test.job': fn },
    });

    const processed = await runner.processOnce();
    expect(processed).toBe(true);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(queue.jobs[0].status).toBe('COMPLETED');
  });

  it('suppresses duplicate unchanged gaps and skips disabled monitoring or revoked users', async () => {
    await monitoringService.enable({
      teamId: 'T1',
      slackUserId: 'U1',
      channelId: 'C1',
      channelType: 'channel',
    });
    await monitoringService.processMessageEvent({
      teamId: 'T1',
      channelId: 'C1',
      channelType: 'channel',
      slackUserId: 'U1',
    });

    const payload = queue.jobs[0].payload as any;
    // First execution sends private notification
    await monitoringService.executeMonitoringJob(payload);
    expect(notificationSender.sendPrivateNotification).toHaveBeenCalledTimes(1);

    // Second message with identical gap -> suppressed
    await monitoringService.processMessageEvent({
      teamId: 'T1',
      channelId: 'C1',
      channelType: 'channel',
      slackUserId: 'U1',
    });
    await monitoringService.executeMonitoringJob(queue.jobs[1].payload as any);
    expect(notificationSender.sendPrivateNotification).toHaveBeenCalledTimes(1);
    expect(monitoringRepo.notifications.at(-1)?.status).toBe('SUPPRESSED');

    // Revoked user before delivery -> suppressed
    userStatus = 'REVOKED';
    analysisService.analyzeConversation.mockResolvedValueOnce({
      operation: 'gaps',
      channelId: 'C1',
      messageCount: 6,
      truncated: false,
      empty: false,
      permalinksByTs: {},
      analysis: {
        summary: 'New',
        keyPoints: [],
        decisions: [],
        gaps: [
          {
            question: 'Brand new gap?',
            reason: 'Unanswered',
            severity: 'medium',
            evidenceType: 'explicit',
            sourceMessageTs: ['1700.9'],
          },
        ],
        actionItems: [],
      },
    });
    monitoringRepo.activities.get('org_1:T1:C1:root')!.version = 3;
    await monitoringService.executeMonitoringJob({ ...payload, version: 3 });
    expect(notificationSender.sendPrivateNotification).toHaveBeenCalledTimes(1);

    // Disabled while job pending -> skipped completely
    userStatus = 'VERIFIED';
    await monitoringService.disable({
      teamId: 'T1',
      slackUserId: 'U1',
      channelId: 'C1',
      channelType: 'channel',
    });
    await monitoringService.executeMonitoringJob({ ...payload, version: 3 });
    expect(analysisService.analyzeConversation).toHaveBeenCalledTimes(3);
  });
});
