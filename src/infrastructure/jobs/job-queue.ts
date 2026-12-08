import type { Prisma, PrismaClient } from '@prisma/client';
import type { Logger } from 'pino';

export interface BackgroundJobRecord {
  id: string;
  workspaceId: string;
  jobType: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  status: 'PENDING' | 'PROCESSING' | 'COMPLETED' | 'FAILED' | 'SUPERSEDED' | 'CANCELLED';
  dueAt: Date;
  attempts: number;
  maxAttempts: number;
  lockedBy: string | null;
  lockedAt: Date | null;
  lastError: string | null;
}

export interface EnqueueJobInput {
  workspaceId: string;
  jobType: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  dueAt: Date;
  maxAttempts?: number;
}

export interface JobQueueRepository {
  enqueue(input: EnqueueJobInput): Promise<BackgroundJobRecord | null>;
  supersedePendingByPrefix(workspaceId: string, keyPrefix: string): Promise<number>;
  claimNextDueJob(workerId: string, now?: Date): Promise<BackgroundJobRecord | null>;
  markCompleted(jobId: string): Promise<void>;
  markFailedOrRetry(params: {
    jobId: string;
    attempts: number;
    maxAttempts: number;
    error: string;
    retryable: boolean;
    nextDueAt: Date;
  }): Promise<void>;
  recoverStaleLocks(staleBefore: Date): Promise<number>;
}

export class PrismaJobQueueRepository implements JobQueueRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async enqueue(input: EnqueueJobInput): Promise<BackgroundJobRecord | null> {
    try {
      const created = await this.prisma.backgroundJob.create({
        data: {
          workspaceId: input.workspaceId,
          jobType: input.jobType,
          idempotencyKey: input.idempotencyKey,
          payload: input.payload as Prisma.InputJsonValue,
          dueAt: input.dueAt,
          maxAttempts: input.maxAttempts ?? 3,
          status: 'PENDING',
        },
      });
      return created as unknown as BackgroundJobRecord;
    } catch (err: unknown) {
      // Unique constraint violation on idempotencyKey -> deduplicate silently
      if ((err as { code?: string })?.code === 'P2002') {
        return null;
      }
      throw err;
    }
  }

  async supersedePendingByPrefix(workspaceId: string, keyPrefix: string): Promise<number> {
    if (typeof workspaceId !== 'string' || !workspaceId || typeof keyPrefix !== 'string' || !keyPrefix) {
      throw new Error('workspaceId and keyPrefix must be non-empty strings');
    }

    const updated = await this.prisma.$executeRaw`
      UPDATE background_jobs
      SET status = 'SUPERSEDED',
          "updatedAt" = NOW()
      WHERE "workspaceId" = ${workspaceId}
        AND status = 'PENDING'
        AND starts_with("idempotencyKey", ${keyPrefix})
    `;
    return Number(updated);
  }

  async claimNextDueJob(workerId: string, now = new Date()): Promise<BackgroundJobRecord | null> {
    return this.prisma.$transaction(async (tx: Prisma.TransactionClient) => {
      const rows = await tx.$queryRaw<BackgroundJobRecord[]>`
        WITH next_job AS (
          SELECT id
          FROM background_jobs
          WHERE status = 'PENDING' AND "dueAt" <= ${now}
          ORDER BY "dueAt" ASC
          LIMIT 1
          FOR UPDATE SKIP LOCKED
        )
        UPDATE background_jobs
        SET status = 'PROCESSING',
            "lockedBy" = ${workerId},
            "lockedAt" = ${now},
            attempts = attempts + 1,
            "updatedAt" = ${now}
        FROM next_job
        WHERE background_jobs.id = next_job.id
        RETURNING background_jobs.*
      `;
      return rows[0] ?? null;
    });
  }

  async markCompleted(jobId: string): Promise<void> {
    await this.prisma.backgroundJob.update({
      where: { id: jobId },
      data: {
        status: 'COMPLETED',
        lockedBy: null,
        lockedAt: null,
        completedAt: new Date(),
      },
    });
  }

  async markFailedOrRetry(params: {
    jobId: string;
    attempts: number;
    maxAttempts: number;
    error: string;
    retryable: boolean;
    nextDueAt: Date;
  }): Promise<void> {
    const shouldRetry = params.retryable && params.attempts < params.maxAttempts;
    await this.prisma.backgroundJob.update({
      where: { id: params.jobId },
      data: {
        status: shouldRetry ? 'PENDING' : 'FAILED',
        dueAt: shouldRetry ? params.nextDueAt : undefined,
        lockedBy: null,
        lockedAt: null,
        lastError: params.error.slice(0, 1000),
      },
    });
  }

  async recoverStaleLocks(staleBefore: Date): Promise<number> {
    const res = await this.prisma.backgroundJob.updateMany({
      where: {
        status: 'PROCESSING',
        lockedAt: { lt: staleBefore },
      },
      data: {
        status: 'PENDING',
        lockedBy: null,
        lockedAt: null,
        lastError: 'Recovered from stale worker lease',
      },
    });
    return res.count;
  }
}

export type JobHandler = (job: BackgroundJobRecord) => Promise<void>;

export interface WorkerRunnerOptions {
  workerId: string;
  queue: JobQueueRepository;
  handlers: Record<string, JobHandler>;
  logger: Logger;
  leaseTimeoutMs?: number;
  baseBackoffMs?: number;
}

export class WorkerRunner {
  private readonly leaseTimeoutMs: number;
  private readonly baseBackoffMs: number;
  private inFlight: Promise<void> | null = null;
  private stopping = false;

  constructor(private readonly options: WorkerRunnerOptions) {
    this.leaseTimeoutMs = options.leaseTimeoutMs ?? 120_000;
    this.baseBackoffMs = options.baseBackoffMs ?? 5_000;
  }

  async processOnce(now = new Date()): Promise<boolean> {
    if (this.stopping) return false;

    const staleBefore = new Date(now.getTime() - this.leaseTimeoutMs);
    const recovered = await this.options.queue.recoverStaleLocks(staleBefore);
    if (recovered > 0) {
      this.options.logger.warn({ recovered }, 'Recovered stale processing job locks');
    }

    const job = await this.options.queue.claimNextDueJob(this.options.workerId, now);
    if (!job) return false;

    const task = this.executeJob(job);
    this.inFlight = task;
    try {
      await task;
    } finally {
      this.inFlight = null;
    }
    return true;
  }

  private async executeJob(job: BackgroundJobRecord): Promise<void> {
    const handler = this.options.handlers[job.jobType];
    if (!handler) {
      await this.options.queue.markFailedOrRetry({
        jobId: job.id,
        attempts: job.attempts,
        maxAttempts: job.maxAttempts,
        error: `No handler registered for jobType '${job.jobType}'`,
        retryable: false,
        nextDueAt: new Date(),
      });
      return;
    }

    try {
      await handler(job);
      await this.options.queue.markCompleted(job.id);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const retryable = (err as { retryable?: boolean; statusCode?: number })?.retryable ??
        ((err as { statusCode?: number })?.statusCode === 429 ||
          ((err as { statusCode?: number })?.statusCode ?? 500) >= 500);
      const backoffMs = this.baseBackoffMs * Math.pow(2, Math.max(0, job.attempts - 1));
      const nextDueAt = new Date(Date.now() + backoffMs);

      this.options.logger.error(
        { jobId: job.id, jobType: job.jobType, attempts: job.attempts, retryable, message },
        'Background job failed'
      );

      await this.options.queue.markFailedOrRetry({
        jobId: job.id,
        attempts: job.attempts,
        maxAttempts: job.maxAttempts,
        error: message,
        retryable,
        nextDueAt,
      });
    }
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.inFlight) {
      await this.inFlight;
    }
  }
}
