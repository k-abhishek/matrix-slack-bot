-- CreateEnum
CREATE TYPE "InstallationStatus" AS ENUM ('ACTIVE', 'SUSPENDED', 'REVOKED');

-- CreateEnum
CREATE TYPE "UserMappingStatus" AS ENUM ('VERIFIED', 'PENDING', 'REVOKED');

-- CreateEnum
CREATE TYPE "SessionStatus" AS ENUM ('ACTIVE', 'EXPIRED', 'CLOSED');

-- CreateTable
CREATE TABLE "slack_installations" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "enterpriseId" TEXT,
    "workspaceId" TEXT NOT NULL,
    "teamName" TEXT,
    "botUserId" TEXT NOT NULL,
    "encryptedBotToken" TEXT NOT NULL,
    "tokenIv" TEXT NOT NULL,
    "tokenAuthTag" TEXT NOT NULL,
    "tokenKeyId" TEXT NOT NULL DEFAULT 'v1',
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "defaultAgentId" TEXT,
    "status" "InstallationStatus" NOT NULL DEFAULT 'ACTIVE',
    "installedByUserId" TEXT,
    "installedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "slack_installations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "slack_users" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "slackUserId" TEXT NOT NULL,
    "platformUserId" TEXT NOT NULL,
    "platformOrgRole" TEXT,
    "email" TEXT,
    "status" "UserMappingStatus" NOT NULL DEFAULT 'VERIFIED',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "slack_users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "slack_conversations" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "channelType" TEXT NOT NULL,
    "isBotMember" BOOLEAN NOT NULL DEFAULT false,
    "lastCheckedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "slack_conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "slack_agent_sessions" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "slackUserId" TEXT NOT NULL,
    "platformUserId" TEXT NOT NULL,
    "channelId" TEXT NOT NULL,
    "threadTs" TEXT NOT NULL,
    "agentId" TEXT,
    "chatId" TEXT NOT NULL,
    "status" "SessionStatus" NOT NULL DEFAULT 'ACTIVE',
    "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "slack_agent_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "slack_event_receipts" (
    "id" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "eventId" TEXT NOT NULL,
    "eventType" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "slack_event_receipts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" TEXT NOT NULL,
    "workspaceId" TEXT NOT NULL,
    "actorPlatformUserId" TEXT,
    "actorSlackUserId" TEXT,
    "operation" TEXT NOT NULL,
    "resource" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "details" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "slack_installations_teamId_key" ON "slack_installations"("teamId");

-- CreateIndex
CREATE INDEX "slack_installations_workspaceId_idx" ON "slack_installations"("workspaceId");

-- CreateIndex
CREATE INDEX "slack_installations_status_idx" ON "slack_installations"("status");

-- CreateIndex
CREATE INDEX "slack_users_workspaceId_platformUserId_idx" ON "slack_users"("workspaceId", "platformUserId");

-- CreateIndex
CREATE UNIQUE INDEX "slack_users_teamId_slackUserId_key" ON "slack_users"("teamId", "slackUserId");

-- CreateIndex
CREATE UNIQUE INDEX "slack_users_workspaceId_slackUserId_key" ON "slack_users"("workspaceId", "slackUserId");

-- CreateIndex
CREATE INDEX "slack_conversations_workspaceId_channelId_idx" ON "slack_conversations"("workspaceId", "channelId");

-- CreateIndex
CREATE UNIQUE INDEX "slack_conversations_teamId_channelId_key" ON "slack_conversations"("teamId", "channelId");

-- CreateIndex
CREATE INDEX "slack_agent_sessions_workspaceId_chatId_idx" ON "slack_agent_sessions"("workspaceId", "chatId");

-- CreateIndex
CREATE UNIQUE INDEX "slack_agent_sessions_teamId_channelId_threadTs_slackUserId_key" ON "slack_agent_sessions"("teamId", "channelId", "threadTs", "slackUserId");

-- CreateIndex
CREATE INDEX "slack_event_receipts_expiresAt_idx" ON "slack_event_receipts"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "slack_event_receipts_teamId_eventId_key" ON "slack_event_receipts"("teamId", "eventId");

-- CreateIndex
CREATE INDEX "audit_logs_workspaceId_createdAt_idx" ON "audit_logs"("workspaceId", "createdAt");
