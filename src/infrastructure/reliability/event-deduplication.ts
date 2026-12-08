import type { PrismaClient } from '@prisma/client';

export interface EventReceiptStore {
  tryRecord(teamId: string, eventId: string, eventType: string, expiresAt: Date): Promise<boolean>;
}

export class PrismaEventReceiptStore implements EventReceiptStore {
  constructor(private readonly prisma: PrismaClient) {}

  async tryRecord(
    teamId: string,
    eventId: string,
    eventType: string,
    expiresAt: Date
  ): Promise<boolean> {
    try {
      await this.prisma.slackEventReceipt.create({
        data: { teamId, eventId, eventType, expiresAt },
      });
      return true;
    } catch (err: unknown) {
      if ((err as { code?: string })?.code === 'P2002') {
        return false;
      }
      throw err;
    }
  }
}

export class EventDeduplicationService {
  constructor(
    private readonly store: EventReceiptStore,
    private readonly ttlHours = 24
  ) {}

  /**
   * Returns true if this event is new and should be processed;
   * returns false if it is a duplicate replay.
   */
  async claimEvent(teamId: string, eventId: string, eventType: string): Promise<boolean> {
    const expiresAt = new Date(Date.now() + this.ttlHours * 60 * 60 * 1000);
    return this.store.tryRecord(teamId, eventId, eventType, expiresAt);
  }
}
