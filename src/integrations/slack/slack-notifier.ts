import { WebClient } from '@slack/web-api';
import type { MonitoringNotificationSender } from '../../modules/monitoring/monitoring.service';

export class SlackWebNotificationSender implements MonitoringNotificationSender {
  constructor(
    private readonly resolveBotToken: (teamId: string) => Promise<string | null>
  ) {}

  async sendPrivateNotification(params: {
    teamId: string;
    recipientSlackUserId: string;
    channelId: string;
    text: string;
  }): Promise<void> {
    const token = await this.resolveBotToken(params.teamId);
    if (!token) {
      throw new Error(`No active bot token found for team ${params.teamId}`);
    }

    const client = new WebClient(token);
    const dm = await client.conversations.open({
      users: params.recipientSlackUserId,
    });
    const dmChannelId = dm.channel?.id;
    if (!dmChannelId) {
      throw new Error(`Failed to open DM with user ${params.recipientSlackUserId}`);
    }

    await client.chat.postMessage({
      channel: dmChannelId,
      text: params.text,
    });
  }
}
