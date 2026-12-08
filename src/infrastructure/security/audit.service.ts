import type { Prisma, PrismaClient } from '@prisma/client';

export interface AuditLogInput {
  workspaceId: string;
  actorPlatformUserId?: string;
  actorSlackUserId?: string;
  operation: string;
  resource: string;
  outcome: 'SUCCESS' | 'DENIED' | 'ERROR';
  details?: Record<string, unknown>;
}

const SENSITIVE_KEYS = new Set([
  'token',
  'botToken',
  'appToken',
  'signingSecret',
  'secret',
  'password',
  'apiKey',
  'encryptedBotToken',
  'authorization',
]);

export function sanitizeAuditDetails(
  details?: Record<string, unknown>
): Record<string, unknown> | undefined {
  if (!details) return undefined;
  const clean: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(details)) {
    clean[k] = SENSITIVE_KEYS.has(k) ? '[REDACTED]' : v;
  }
  return clean;
}

export class AuditService {
  constructor(private readonly prisma: PrismaClient) {}

  async record(input: AuditLogInput): Promise<void> {
    const sanitized = sanitizeAuditDetails(input.details);
    await this.prisma.slackAuditLog.create({
      data: {
        workspaceId: input.workspaceId,
        actorPlatformUserId: input.actorPlatformUserId,
        actorSlackUserId: input.actorSlackUserId,
        operation: input.operation,
        resource: input.resource,
        outcome: input.outcome,
        details: sanitized as Prisma.InputJsonValue | undefined,
      },
    });
  }
}
