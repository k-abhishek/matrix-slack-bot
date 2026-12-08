import { z } from 'zod';
import type { Logger } from 'pino';
import { AppError } from '../../shared/errors/app-error';
import { createCorrelationId } from '../../infrastructure/logger/logger';
import type { PlatformAuthProvider } from './agent-auth';
import {
  type AgentPlatformClient,
  type AgentStreamEvent,
  type ExecuteAgentParams,
  type PlatformActorContext,
  type PlatformAgentSummary,
  type PlatformChatThread,
  type PlatformExecuteResult,
  type StreamChatParams,
  chatThreadResponseSchema,
  executeAgentResponseSchema,
  listAgentsResponseSchema,
  sseApprovalSchema,
  sseDoneSchema,
  sseErrorSchema,
  sseInitSchema,
  sseStatusSchema,
  sseTokenSchema,
} from './agent.types';

export class AgentPlatformError extends AppError {
  public readonly retryable: boolean;
  public readonly isSessionUnavailable: boolean;

  constructor(
    message: string,
    options: {
      statusCode?: number;
      code?: string;
      retryable?: boolean;
      isSessionUnavailable?: boolean;
    } = {}
  ) {
    super(message, options.statusCode ?? 502, options.code ?? 'AGENT_PLATFORM_ERROR');
    this.retryable = options.retryable ?? false;
    this.isSessionUnavailable = options.isSessionUnavailable ?? false;
  }
}

export interface HttpAgentPlatformClientOptions {
  baseUrl: string;
  timeoutMs?: number;
  maxRetries?: number;
  retryDelayMs?: number;
  authProvider: PlatformAuthProvider;
  logger: Logger;
  fetchFn?: typeof fetch;
}

export class HttpAgentPlatformClient implements AgentPlatformClient {
  private readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryDelayMs: number;
  private readonly authProvider: PlatformAuthProvider;
  private readonly logger: Logger;
  private readonly fetchFn: typeof fetch;

  constructor(options: HttpAgentPlatformClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.maxRetries = options.maxRetries ?? 2;
    this.retryDelayMs = options.retryDelayMs ?? 250;
    this.authProvider = options.authProvider;
    this.logger = options.logger;
    this.fetchFn = options.fetchFn ?? fetch;
  }

  async listAgents(
    actor: PlatformActorContext,
    filter?: { status?: 'ACTIVE' | 'ARCHIVED'; correlationId?: string }
  ): Promise<PlatformAgentSummary[]> {
    const params = new URLSearchParams();
    if (filter?.status) params.set('status', filter.status);
    const qs = params.toString() ? `?${params.toString()}` : '';

    const data = await this.requestJson(
      'GET',
      `/agents${qs}`,
      actor,
      undefined,
      listAgentsResponseSchema,
      { idempotent: true, correlationId: filter?.correlationId }
    );
    return data.data;
  }

  async getChatThread(
    actor: PlatformActorContext,
    chatId: string,
    correlationId?: string
  ): Promise<PlatformChatThread | null> {
    try {
      return await this.requestJson(
        'GET',
        `/chat/${encodeURIComponent(chatId)}`,
        actor,
        undefined,
        chatThreadResponseSchema,
        { idempotent: true, correlationId }
      );
    } catch (err) {
      if (err instanceof AgentPlatformError && err.statusCode === 404) {
        return null;
      }
      throw err;
    }
  }

  async executeAgent(params: ExecuteAgentParams): Promise<PlatformExecuteResult> {
    const body = {
      prompt: params.prompt,
      ...(params.chatId ? { chatId: params.chatId } : {}),
      ...(params.versionId ? { versionId: params.versionId } : {}),
    };

    const parsed = await this.requestJson(
      'POST',
      `/agents/${encodeURIComponent(params.agentId)}/execute`,
      params.actor,
      body,
      executeAgentResponseSchema,
      { idempotent: false, correlationId: params.correlationId, signal: params.signal }
    );

    return {
      runId: parsed.data.runId,
      chatId: parsed.data.chatId,
      agentId: parsed.data.agentId,
      agentVersionId: parsed.data.agentVersionId,
      message: parsed.data.message,
      toolCalls: parsed.data.toolCalls ?? [],
      citations: parsed.data.citations ?? [],
      steps: parsed.data.steps ?? [],
    };
  }

  async streamChat(params: StreamChatParams): Promise<PlatformExecuteResult> {
    const correlationId = params.correlationId || createCorrelationId();
    const authHeaders = await this.authProvider.getAuthHeaders(params.actor);

    const body = {
      prompt: params.prompt,
      ...(params.chatId ? { chatId: params.chatId } : {}),
      ...(params.agentId ? { agentId: params.agentId } : {}),
      ...(params.versionId ? { versionId: params.versionId } : {}),
      ...(params.timezone ? { timezone: params.timezone } : {}),
      ...(params.userTime ? { userTime: params.userTime } : {}),
    };

    let attempt = 0;
    while (true) {
      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => controller.abort(), this.timeoutMs);
      const onCallerAbort = () => controller.abort();
      params.signal?.addEventListener('abort', onCallerAbort, { once: true });

      try {
        const response = await this.fetchFn(`${this.baseUrl}/chat/stream`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'text/event-stream',
            'x-correlation-id': correlationId,
            ...authHeaders,
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });

        if (!response.ok) {
          const errText = await response.text().catch(() => '');
          const mapped = this.mapHttpError(response.status, errText);
          if (mapped.retryable && attempt < this.maxRetries) {
            attempt++;
            await this.sleep(this.retryDelayMs * attempt);
            continue;
          }
          throw mapped;
        }

        if (!response.body) {
          throw new AgentPlatformError('Agent platform returned empty stream body', {
            statusCode: 502,
            code: 'EMPTY_STREAM_BODY',
          });
        }

        return await this.consumeSseStream(response.body, params.onEvent);
      } catch (err) {
        if (err instanceof AgentPlatformError) {
          throw err;
        }
        const isAbort = (err as Error)?.name === 'AbortError';
        if (isAbort) {
          throw new AgentPlatformError('Agent platform request timed out or was aborted', {
            statusCode: 504,
            code: 'GATEWAY_TIMEOUT',
            retryable: false,
          });
        }
        if (attempt < this.maxRetries) {
          attempt++;
          this.logger.warn({ correlationId, attempt }, 'Retrying transient Agent Platform connection error');
          await this.sleep(this.retryDelayMs * attempt);
          continue;
        }
        throw new AgentPlatformError(
          err instanceof Error ? err.message : 'Agent platform network failure',
          { statusCode: 502, code: 'NETWORK_ERROR', retryable: true }
        );
      } finally {
        clearTimeout(timeoutHandle);
        params.signal?.removeEventListener('abort', onCallerAbort);
      }
    }
  }

  private async consumeSseStream(
    body: ReadableStream<Uint8Array>,
    onEvent?: (event: AgentStreamEvent) => void | Promise<void>
  ): Promise<PlatformExecuteResult> {
    const reader = body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let resolvedChatId = '';
    let accumulatedText = '';
    let finalResult: PlatformExecuteResult | null = null;

    const processBlock = async (block: string) => {
      const lines = block.split(/\r?\n/);
      let eventName = 'message';
      const dataLines: string[] = [];

      for (const line of lines) {
        if (line.startsWith('event:')) {
          eventName = line.slice(6).trim();
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trim());
        }
      }

      if (dataLines.length === 0) return;
      const rawData = JSON.parse(dataLines.join('\n'));

      if (eventName === 'init') {
        const data = sseInitSchema.parse(rawData);
        resolvedChatId = data.chatId;
        await onEvent?.({ event: 'init', data });
      } else if (eventName === 'status') {
        const data = sseStatusSchema.parse(rawData);
        await onEvent?.({ event: 'status', data });
      } else if (eventName === 'token') {
        const data = sseTokenSchema.parse(rawData);
        accumulatedText += data.chunk;
        await onEvent?.({ event: 'token', data });
      } else if (eventName === 'approval_required') {
        const data = sseApprovalSchema.parse(rawData);
        await onEvent?.({ event: 'approval_required', data });
        finalResult = {
          chatId: resolvedChatId,
          message: data.message,
          toolCalls: [],
          citations: [],
          steps: [],
          approvalRequired: {
            approvalId: data.approvalId,
            approvalToken: data.approvalToken,
            toolName: data.toolName,
            message: data.message,
          },
        };
      } else if (eventName === 'done') {
        const data = sseDoneSchema.parse(rawData);
        resolvedChatId = data.chatId;
        await onEvent?.({ event: 'done', data });
        finalResult = {
          chatId: data.chatId,
          message: data.message,
          toolCalls: data.toolCalls ?? [],
          citations: data.citations ?? [],
          steps: data.steps ?? [],
        };
      } else if (eventName === 'error') {
        const data = sseErrorSchema.parse(rawData);
        await onEvent?.({ event: 'error', data });
        throw new AgentPlatformError(data.error, {
          statusCode: data.code === 'RATE_LIMIT' ? 429 : 502,
          code: data.code || 'STREAM_ERROR',
          isSessionUnavailable: /not found|expired|revoked/i.test(data.error),
        });
      }
    };

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const parts = buffer.split(/\r?\n\r?\n/);
      buffer = parts.pop() || '';
      for (const part of parts) {
        if (part.trim()) {
          await processBlock(part);
        }
      }
    }

    if (buffer.trim()) {
      await processBlock(buffer);
    }

    if (finalResult) {
      return finalResult;
    }

    if (accumulatedText) {
      return {
        chatId: resolvedChatId,
        message: accumulatedText,
        toolCalls: [],
        citations: [],
        steps: [],
      };
    }

    throw new AgentPlatformError('Agent stream ended without a completion event', {
      statusCode: 502,
      code: 'INCOMPLETE_STREAM',
    });
  }

  private async requestJson<T>(
    method: 'GET' | 'POST',
    path: string,
    actor: PlatformActorContext,
    body: unknown,
    schema: z.ZodType<T>,
    options: { idempotent: boolean; correlationId?: string; signal?: AbortSignal }
  ): Promise<T> {
    const correlationId = options.correlationId || createCorrelationId();
    const authHeaders = await this.authProvider.getAuthHeaders(actor);
    let attempt = 0;

    while (true) {
      const controller = new AbortController();
      const timeoutHandle = setTimeout(() => controller.abort(), this.timeoutMs);
      const onCallerAbort = () => controller.abort();
      options.signal?.addEventListener('abort', onCallerAbort, { once: true });

      try {
        const res = await this.fetchFn(`${this.baseUrl}${path}`, {
          method,
          headers: {
            'Content-Type': 'application/json',
            'x-correlation-id': correlationId,
            ...authHeaders,
          },
          body: body !== undefined ? JSON.stringify(body) : undefined,
          signal: controller.signal,
        });

        const text = await res.text();
        if (!res.ok) {
          const mapped = this.mapHttpError(res.status, text);
          if (options.idempotent && mapped.retryable && attempt < this.maxRetries) {
            attempt++;
            await this.sleep(this.retryDelayMs * attempt);
            continue;
          }
          throw mapped;
        }

        const json = JSON.parse(text);
        return schema.parse(json);
      } catch (err) {
        if (err instanceof AgentPlatformError) {
          throw err;
        }
        if (err instanceof z.ZodError) {
          throw new AgentPlatformError('Invalid response schema from Agent Platform', {
            statusCode: 502,
            code: 'INVALID_BACKEND_RESPONSE',
          });
        }
        if ((err as Error)?.name === 'AbortError') {
          throw new AgentPlatformError('Agent platform request timed out', {
            statusCode: 504,
            code: 'GATEWAY_TIMEOUT',
          });
        }
        if (options.idempotent && attempt < this.maxRetries) {
          attempt++;
          await this.sleep(this.retryDelayMs * attempt);
          continue;
        }
        throw new AgentPlatformError(
          err instanceof Error ? err.message : 'Agent platform request failed',
          { statusCode: 502, code: 'NETWORK_ERROR', retryable: true }
        );
      } finally {
        clearTimeout(timeoutHandle);
        options.signal?.removeEventListener('abort', onCallerAbort);
      }
    }
  }

  private mapHttpError(status: number, bodyText: string): AgentPlatformError {
    let message = `Agent platform returned HTTP ${status}`;
    let code = 'AGENT_PLATFORM_HTTP_ERROR';
    try {
      const parsed = JSON.parse(bodyText);
      message = parsed.message || parsed.error || message;
      code = parsed.code || code;
    } catch {
      // Keep default message
    }

    const isSessionUnavailable =
      status === 404 || /chat thread not found|expired|revoked/i.test(message);

    return new AgentPlatformError(message, {
      statusCode: status,
      code,
      retryable: status === 429 || status >= 500,
      isSessionUnavailable,
    });
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
