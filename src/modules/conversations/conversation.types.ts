export interface NormalizedMessage {
  ts: string;
  threadTs?: string;
  userId?: string;
  isBot: boolean;
  text: string;
  permalink?: string;
}

export interface NormalizedConversation {
  workspaceId: string;
  teamId: string;
  channelId: string;
  channelType: 'im' | 'channel' | 'group';
  threadTs?: string;
  messages: NormalizedMessage[];
  truncated: boolean;
}

export interface FetchHistoryParams {
  channelId: string;
  threadTs?: string;
  limit?: number;
  maxMessages?: number;
}

export interface ConversationHistoryReader {
  checkBotMembership(channelId: string): Promise<boolean>;
  fetchMessages(params: FetchHistoryParams): Promise<{
    messages: NormalizedMessage[];
    truncated: boolean;
  }>;
}
