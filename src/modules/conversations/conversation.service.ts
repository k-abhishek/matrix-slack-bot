import type { AuthorizationService } from '../authorization/authorization.service';
import type {
  ConversationHistoryReader,
  NormalizedConversation,
} from './conversation.types';

export interface GetConversationContextInput {
  teamId: string;
  slackUserId: string;
  channelId: string;
  channelType: 'im' | 'channel' | 'group';
  threadTs?: string;
  maxMessages?: number;
}

export class ConversationService {
  constructor(
    private readonly authService: AuthorizationService,
    private readonly historyReader: ConversationHistoryReader
  ) {}

  async getConversationContext(
    input: GetConversationContextInput
  ): Promise<NormalizedConversation> {
    const actor = await this.authService.authorizeInteraction({
      teamId: input.teamId,
      slackUserId: input.slackUserId,
      channelId: input.channelId,
      channelType: input.channelType,
      checkBotMembershipLive: (cid) => this.historyReader.checkBotMembership(cid),
    });

    const { messages, truncated } = await this.historyReader.fetchMessages({
      channelId: input.channelId,
      threadTs: input.threadTs,
      maxMessages: input.maxMessages ?? 100,
    });

    return {
      workspaceId: actor.workspaceId,
      teamId: actor.teamId,
      channelId: input.channelId,
      channelType: input.channelType,
      threadTs: input.threadTs,
      messages,
      truncated,
    };
  }
}
