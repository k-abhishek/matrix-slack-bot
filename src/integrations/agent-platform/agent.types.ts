import { z } from 'zod';

export interface PlatformActorContext {
  workspaceId: string;
  userId: string;
  orgId?: string;
  orgRole?: string;
}

export const platformAgentSummarySchema = z.object({
  id: z.string(),
  name: z.string(),
  description: z.string().nullable().optional(),
  slug: z.string(),
  visibility: z.enum(['PERSONAL', 'WORKSPACE']),
  status: z.enum(['ACTIVE', 'ARCHIVED']),
  activeVersionId: z.string().nullable().optional(),
});

export type PlatformAgentSummary = z.infer<typeof platformAgentSummarySchema>;

export const listAgentsResponseSchema = z.object({
  success: z.literal(true),
  data: z.array(platformAgentSummarySchema),
});

export const citationSchema = z.object({
  index: z.number().optional(),
  pageId: z.string().optional(),
  crawlerId: z.string().optional(),
  url: z.string(),
  title: z.string().optional(),
  score: z.number().optional(),
  snippet: z.string().optional(),
});

export type PlatformCitation = z.infer<typeof citationSchema>;

export const toolCallSchema = z.object({
  name: z.string(),
  taskName: z.string().optional(),
  args: z.record(z.unknown()).optional(),
  output: z.unknown().optional(),
  toolCallId: z.string().optional(),
});

export type PlatformToolCall = z.infer<typeof toolCallSchema>;

export const executeAgentResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({
    runId: z.string(),
    chatId: z.string(),
    agentId: z.string(),
    agentVersionId: z.string(),
    message: z.string(),
    toolCalls: z.array(toolCallSchema).default([]),
    citations: z.array(citationSchema).default([]),
    steps: z.array(z.record(z.unknown())).default([]),
    connectionErrors: z.array(z.unknown()).default([]),
  }),
});

export interface PlatformExecuteResult {
  runId?: string;
  chatId: string;
  agentId?: string;
  agentVersionId?: string;
  message: string;
  toolCalls: PlatformToolCall[];
  citations: PlatformCitation[];
  steps: Record<string, unknown>[];
  approvalRequired?: {
    approvalId: string;
    approvalToken: string;
    toolName: string;
    message: string;
  };
}

export const chatThreadResponseSchema = z.object({
  chatId: z.string(),
  agentId: z.string().nullable().optional(),
  agentVersionId: z.string().nullable().optional(),
  title: z.string().optional(),
  messages: z.array(
    z.object({
      role: z.enum(['user', 'assistant', 'tool', 'system']),
      content: z.string(),
    })
  ),
});

export type PlatformChatThread = z.infer<typeof chatThreadResponseSchema>;

export const sseInitSchema = z.object({ chatId: z.string() });
export const sseStatusSchema = z.object({
  status: z.string(),
  taskName: z.string().optional(),
  tool: z.string().optional(),
});
export const sseTokenSchema = z.object({ chunk: z.string() });
export const sseApprovalSchema = z.object({
  approvalId: z.string(),
  approvalToken: z.string(),
  toolName: z.string(),
  parameters: z.record(z.unknown()).optional(),
  message: z.string(),
});
export const sseDoneSchema = z.object({
  chatId: z.string(),
  message: z.string(),
  toolCalls: z.array(toolCallSchema).default([]),
  citations: z.array(citationSchema).default([]),
  steps: z.array(z.record(z.unknown())).default([]),
});
export const sseErrorSchema = z.object({
  error: z.string(),
  code: z.string().optional(),
});

export type AgentStreamEvent =
  | { event: 'init'; data: z.infer<typeof sseInitSchema> }
  | { event: 'status'; data: z.infer<typeof sseStatusSchema> }
  | { event: 'token'; data: z.infer<typeof sseTokenSchema> }
  | { event: 'approval_required'; data: z.infer<typeof sseApprovalSchema> }
  | { event: 'done'; data: z.infer<typeof sseDoneSchema> }
  | { event: 'error'; data: z.infer<typeof sseErrorSchema> };

export interface StreamChatParams {
  actor: PlatformActorContext;
  prompt: string;
  chatId?: string;
  agentId?: string;
  versionId?: string;
  timezone?: string;
  userTime?: string;
  correlationId?: string;
  signal?: AbortSignal;
  onEvent?: (event: AgentStreamEvent) => void | Promise<void>;
}

export interface ExecuteAgentParams {
  actor: PlatformActorContext;
  agentId: string;
  prompt: string;
  chatId?: string;
  versionId?: string;
  correlationId?: string;
  signal?: AbortSignal;
}

export interface AgentPlatformClient {
  listAgents(
    actor: PlatformActorContext,
    filter?: { status?: 'ACTIVE' | 'ARCHIVED'; correlationId?: string }
  ): Promise<PlatformAgentSummary[]>;

  executeAgent(params: ExecuteAgentParams): Promise<PlatformExecuteResult>;

  streamChat(params: StreamChatParams): Promise<PlatformExecuteResult>;

  getChatThread(
    actor: PlatformActorContext,
    chatId: string,
    correlationId?: string
  ): Promise<PlatformChatThread | null>;
}
