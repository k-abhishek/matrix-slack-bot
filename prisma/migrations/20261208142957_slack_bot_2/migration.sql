-- CreateEnum
CREATE TYPE "JobStatus" AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'SUPERSEDED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "NotificationDeliveryStatus" AS ENUM ('PENDING', 'SENT', 'SUPPRESSED', 'FAILED');

-- CreateTable
CREATE TABLE "conversation_monitoring" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "threadTs" TEXT NOT NULL DEFAULT 'root',
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "paused" BOOLEAN NOT NULL DEFAULT false,
    "inactivitySeconds" INTEGER NOT NULL DEFAULT 300,
    "analysisTypes" TEXT[] DEFAULT ARRAY['gaps']::TEXT[],
    "recipientSlackUserIds" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "configuredByUserId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "conversation_monitoring_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversation_activity" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "threadTs" TEXT NOT NULL DEFAULT 'root',
    "version" INTEGER NOT NULL DEFAULT 0,
    "lastActivityAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "dueAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "conversation_activity_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversation_analysis" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "conversationKey" TEXT NOT NULL,
    "analysisVersion" INTEGER NOT NULL,
    "analysisType" TEXT NOT NULL,
    "resultJson" JSONB NOT NULL,
    "gapFingerprint" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "conversation_analysis_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "conversation_notifications" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "analysisId" TEXT NOT NULL,
    "recipientSlackUserId" TEXT NOT NULL,
    "status" "NotificationDeliveryStatus" NOT NULL DEFAULT 'PENDING',
    "sentAt" TIMESTAMP(3),
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "conversation_notifications_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "background_jobs" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "jobType" TEXT NOT NULL,
    "idempotencyKey" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" "JobStatus" NOT NULL DEFAULT 'PENDING',
    "dueAt" TIMESTAMP(3) NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "maxAttempts" INTEGER NOT NULL DEFAULT 3,
    "lockedBy" TEXT,
    "lockedAt" TIMESTAMP(3),
    "lastError" TEXT,
    "completedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "background_jobs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "conversation_monitoring_workspaceId_enabled_idx" ON "conversation_monitoring"("workspaceId", "enabled");

-- CreateIndex
CREATE UNIQUE INDEX "conversation_monitoring_teamId_channelId_threadTs_key" ON "conversation_monitoring"("teamId", "channelId", "threadTs");

-- CreateIndex
CREATE INDEX "conversation_activity_workspaceId_channelId_threadTs_versio_idx" ON "conversation_activity"("workspaceId", "channelId", "threadTs", "version");

-- CreateIndex
CREATE UNIQUE INDEX "conversation_activity_teamId_channelId_threadTs_key" ON "conversation_activity"("teamId", "channelId", "threadTs");

-- CreateIndex
CREATE INDEX "conversation_analysis_workspaceId_conversationKey_idx" ON "conversation_analysis"("workspaceId", "conversationKey");

-- CreateIndex
CREATE UNIQUE INDEX "conversation_analysis_conversationKey_analysisVersion_analy_key" ON "conversation_analysis"("conversationKey", "analysisVersion", "analysisType");

-- CreateIndex
CREATE INDEX "conversation_notifications_workspaceId_analysisId_idx" ON "conversation_notifications"("workspaceId", "analysisId");

-- CreateIndex
CREATE UNIQUE INDEX "background_jobs_idempotencyKey_key" ON "background_jobs"("idempotencyKey");

-- CreateIndex
CREATE INDEX "background_jobs_status_dueAt_idx" ON "background_jobs"("status", "dueAt");

-- CreateIndex
CREATE INDEX "background_jobs_workspaceId_status_idx" ON "background_jobs"("workspaceId", "status");

-- AddForeignKey
ALTER TABLE "conversation_notifications" ADD CONSTRAINT "conversation_notifications_analysisId_fkey" FOREIGN KEY ("analysisId") REFERENCES "conversation_analysis"("id") ON DELETE CASCADE ON UPDATE CASCADE;
