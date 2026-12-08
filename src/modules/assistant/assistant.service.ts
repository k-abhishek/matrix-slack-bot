import type { Logger } from 'pino';
import {
  AgentPlatformError,
} from '../../integrations/agent-platform/agent-client';
import type {
  AgentPlatformClient,
  PlatformCitation,
  PlatformExecuteResult,
} from '../../integrations/agent-platform/agent.types';
import type { AuthorizationService } from '../authorization/authorization.service';
import type { SessionService } from '../sessions/session.service';

export interface HandleAssistantMessageInput {
  teamId: string;
  slackUserId: string;
  channelId: string;
  channelType: 'im' | 'channel' | 'group';
  threadTs: string;
  prompt: string;
  correlationId?: string;
  checkBotMembershipLive?: (channelId: string) => Promise<boolean>;
}

export interface AssistantReply {
  text: string;
  chatId: string;
  citations: PlatformCitation[];
  approvalRequired?: PlatformExecuteResult['approvalRequired'];
}

export class AssistantService {
  constructor(
    private readonly authService: AuthorizationService,
    private readonly sessionService: SessionService,
    private readonly agentClient: AgentPlatformClient,
    private readonly logger: Logger
  ) {}

  async handleUserMessage(input: HandleAssistantMessageInput): Promise<AssistantReply> {
    const cleanedPrompt = input.prompt.trim();
    if (!cleanedPrompt) {
      return {
        text: 'Please provide a question or message for Matrix AI.',
        chatId: '',
        citations: [],
      };
    }

    const authorized = await this.authService.authorizeInteraction({
      teamId: input.teamId,
      slackUserId: input.slackUserId,
      channelId: input.channelId,
      channelType: input.channelType,
      checkBotMembershipLive: input.checkBotMembershipLive,
    });

    const sessionKey = {
      workspaceId: authorized.workspaceId,
      teamId: authorized.teamId,
      slackUserId: authorized.slackUserId,
      channelId: input.channelId,
      threadTs: input.threadTs,
    };

    const existingSession = await this.sessionService.getActiveSession(sessionKey);
    const actor = {
      workspaceId: authorized.workspaceId,
      userId: authorized.platformUserId,
      orgId: authorized.workspaceId !== authorized.platformUserId ? authorized.workspaceId : undefined,
      orgRole: authorized.platformOrgRole,
    };

    let result: PlatformExecuteResult;
    try {
      result = await this.agentClient.streamChat({
        actor,
        prompt: cleanedPrompt,
        chatId: existingSession?.chatId,
        agentId: authorized.defaultAgentId ?? undefined,
        correlationId: input.correlationId,
      });
    } catch (err) {
      if (
        existingSession &&
        err instanceof AgentPlatformError &&
        err.isSessionUnavailable
      ) {
        this.logger.warn(
          {
            correlationId: input.correlationId,
            oldChatId: existingSession.chatId,
          },
          'Existing agent session unavailable; starting a fresh session'
        );
        await this.sessionService.markSessionExpired(
          authorized.workspaceId,
          existingSession.id
        );

        result = await this.agentClient.streamChat({
          actor,
          prompt: cleanedPrompt,
          agentId: authorized.defaultAgentId ?? undefined,
          correlationId: input.correlationId,
        });
      } else {
        throw err;
      }
    }

    if (result.chatId) {
      await this.sessionService.saveSession({
        ...sessionKey,
        platformUserId: authorized.platformUserId,
        agentId: authorized.defaultAgentId,
        chatId: result.chatId,
      });
    }

    return {
      text: result.message || 'No response generated.',
      chatId: result.chatId,
      citations: result.citations,
      approvalRequired: result.approvalRequired,
    };
  }
}
