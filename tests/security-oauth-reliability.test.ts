import { describe, it, expect, vi } from 'vitest';
import { TokenVaultService } from '../src/infrastructure/security/token-vault';
import { sanitizeAuditDetails } from '../src/infrastructure/security/audit.service';
import { PrismaInstallationStore } from '../src/integrations/slack/installation-store';
import { EventDeduplicationService } from '../src/infrastructure/reliability/event-deduplication';
import { MetricsRegistry } from '../src/infrastructure/observability/metrics';

describe('TokenVaultService encryption and key rotation', () => {
  it('encrypts and decrypts bot tokens using AES-256-GCM', () => {
    const vault = new TokenVaultService({
      masterKey: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      keyId: 'v1',
      nodeEnv: 'production',
    });

    const encrypted = vault.encrypt('xoxb-secret-bot-token');
    expect(encrypted.encryptedData).not.toContain('xoxb-secret-bot-token');
    expect(encrypted.keyId).toBe('v1');
    expect(vault.decrypt(encrypted)).toBe('xoxb-secret-bot-token');
  });

  it('supports zero-downtime key rotation via previousKey', () => {
    const oldKey = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
    const newKey = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

    const oldVault = new TokenVaultService({ masterKey: oldKey, keyId: 'v1', nodeEnv: 'production' });
    const encryptedWithOld = oldVault.encrypt('xoxb-rotated-token');

    const newVault = new TokenVaultService({
      masterKey: newKey,
      previousKey: oldKey,
      keyId: 'v2',
      nodeEnv: 'production',
    });

    expect(newVault.decrypt(encryptedWithOld)).toBe('xoxb-rotated-token');
  });

  it('throws in production when ENCRYPTION_MASTER_KEY is missing', () => {
    expect(() => new TokenVaultService({ nodeEnv: 'production' })).toThrow(
      /ENCRYPTION_MASTER_KEY/
    );
  });
});

describe('PrismaInstallationStore OAuth lifecycle and token protection', () => {
  it('stores encrypted token, fetches decrypted installation, and revokes on delete', async () => {
    const db = new Map<string, any>();
    const mockPrisma = {
      slackInstallation: {
        upsert: vi.fn(async ({ where, create }: any) => {
          db.set(where.teamId, { ...create, status: 'ACTIVE' });
          return db.get(where.teamId);
        }),
        findUnique: vi.fn(async ({ where }: any) => db.get(where.teamId) ?? null),
        updateMany: vi.fn(async ({ where, data }: any) => {
          const existing = db.get(where.teamId);
          if (existing) {
            db.set(where.teamId, { ...existing, ...data });
          }
          return { count: existing ? 1 : 0 };
        }),
      },
    } as any;

    const audit = { record: vi.fn().mockResolvedValue(undefined) } as any;
    const vault = new TokenVaultService({
      masterKey: 'cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc',
      nodeEnv: 'production',
    });
    const store = new PrismaInstallationStore({ prisma: mockPrisma, vault, audit });

    await store.storeInstallation({
      team: { id: 'T_OAUTH', name: 'Acme' },
      bot: { token: 'xoxb-live-token', userId: 'U_BOT', id: 'B1', scopes: ['chat:write'] },
      user: { id: 'U_ADMIN', token: undefined, scopes: undefined },
    } as any);

    const storedRow = db.get('T_OAUTH');
    expect(storedRow.encryptedBotToken).not.toBe('xoxb-live-token');

    const fetched = await store.fetchInstallation({ teamId: 'T_OAUTH', isEnterpriseInstall: false });
    expect(fetched.bot?.token).toBe('xoxb-live-token');

    await store.deleteInstallation({ teamId: 'T_OAUTH', isEnterpriseInstall: false });
    expect(db.get('T_OAUTH').status).toBe('REVOKED');
    expect(db.get('T_OAUTH').encryptedBotToken).toBe('');
    await expect(
      store.fetchInstallation({ teamId: 'T_OAUTH', isEnterpriseInstall: false })
    ).rejects.toThrow(/No active Slack installation/);
  });
});

describe('Secret redaction, event deduplication, and metrics', () => {
  it('redacts sensitive keys in audit details', () => {
    const clean = sanitizeAuditDetails({
      botToken: 'xoxb-123',
      signingSecret: 'sec-456',
      channelId: 'C1',
    });
    expect(clean).toEqual({
      botToken: '[REDACTED]',
      signingSecret: '[REDACTED]',
      channelId: 'C1',
    });
  });

  it('deduplicates replayed Slack events', async () => {
    const seen = new Set<string>();
    const dedup = new EventDeduplicationService({
      tryRecord: async (teamId, eventId) => {
        const key = `${teamId}:${eventId}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      },
    });

    expect(await dedup.claimEvent('T1', 'Ev100', 'app_mention')).toBe(true);
    expect(await dedup.claimEvent('T1', 'Ev100', 'app_mention')).toBe(false);
  });

  it('tracks operational counters in MetricsRegistry', () => {
    const reg = new MetricsRegistry();
    reg.inc('events_received');
    reg.inc('events_received', 2);
    expect(reg.snapshot()).toEqual({ events_received: 3 });
  });
});
