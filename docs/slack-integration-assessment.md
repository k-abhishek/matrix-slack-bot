# Slack AI Assistant — Phase 0: Repository Discovery & Integration Assessment

**Date:** 2026-12-08  
**Target Workspace:** `e:\personal_projects\AI-learning\matrix-slack-bot`  
**Inspected Platform Repositories:**
- Backend: `e:\personal_projects\AI-learning\AI-Matrix-backend` (`Matrix-backend`)
- Frontend: `e:\personal_projects\AI-learning\AI-Matrix` (`Matrix-App`)

---

## 1. Existing Architecture Map

The existing platform is organized as two separate npm projects (not a monorepo workspace) alongside sibling client projects (`ai-matrix-chrome-extension`, `matrix-cli`, and now `matrix-slack-bot`):

| Layer | Technology | Actual File Paths |
|---|---|---|
| **HTTP Server & Bootstrap** | Fastify v5 + `@fastify/cors` + `@fastify/swagger` | `AI-Matrix-backend/src/server.ts`, `AI-Matrix-backend/src/app.ts` |
| **API Routing** | Fastify plugins mounted under `/api` | `AI-Matrix-backend/src/routes/index.ts`, `agentRoutes.ts`, `chatRoutes.ts`, `healthRoutes.ts`, `oauthRoutes.ts` |
| **Environment & Config** | Zod-validated `env` + constants | `AI-Matrix-backend/src/config/env.ts`, `AI-Matrix-backend/src/config/constants.ts` |
| **Auth & RBAC** | `@clerk/fastify` (`requireAuth`, `requireOrg`, `requireWorkspaceRole`, `getWorkspaceContext`) | `AI-Matrix-backend/src/middleware/auth.ts` |
| **Relational Persistence** | PostgreSQL + Prisma (`@prisma/client` v6.4.1) | `AI-Matrix-backend/prisma/schema.prisma`, `AI-Matrix-backend/src/lib/prisma.ts` |
| **Document & Checkpoint Persistence** | MongoDB + Mongoose v9 | `AI-Matrix-backend/src/lib/mongoose.ts`, `src/models/ChatThread.ts`, `src/models/AgentRun.ts`, `src/models/LangGraphCheckpoint.ts` |
| **Vector Store & RAG** | Qdrant (`@langchain/qdrant`) | `AI-Matrix-backend/src/services/qdrant.service.ts`, `src/services/embedding.service.ts` |
| **Agent Orchestration** | LangGraph + LangChain (`createAgent`, `StateGraph`, `MongoCheckpointSaver`) | `AI-Matrix-backend/src/modules/runtime/agent-runtime.service.ts`, `graph-builder.service.ts`, `mongo-checkpointer.service.ts`, `sanitizing-checkpointer.service.ts` |
| **Context Window & Summarization** | Token estimation, tool output compaction, epoch summarization | `AI-Matrix-backend/src/services/contextWindow.service.ts` |
| **Credential Vault** | AES-256-GCM encryption (`ENCRYPTION_MASTER_KEY`) | `AI-Matrix-backend/src/lib/vault/credential-vault.service.ts` |
| **Logging & Errors** | Custom structured console logger + `AppError` hierarchy | `AI-Matrix-backend/src/lib/logger.ts`, `AI-Matrix-backend/src/lib/errors.ts` |
| **Testing** | Vitest (`vitest run`) | `AI-Matrix-backend/tests/unit`, `AI-Matrix-backend/tests/integration` |
| **Frontend** | Vite + React 18 + `@clerk/react` + `@microsoft/fetch-event-source` | `AI-Matrix/src/pages/` (`AgentsPage.tsx`, `AgentBuilderPage.tsx`, `ChatPage.tsx`, `ConnectorPage.tsx`, `OrgPage.tsx`) |

---

## 2. Reusable Services and Models

### Backend Services (via HTTP API or shared patterns)
- **`AgentRuntimeService`** (`AI-Matrix-backend/src/modules/runtime/agent-runtime.service.ts`): Executes configured agents synchronously (`execute`) or via SSE (`streamExecution`), manages LangGraph checkpointing via `MongoCheckpointSaver` / `SanitizingCheckpointSaver`, and handles HITL tool approvals (`resolveApproval`, `resumeApprovalStream`).
- **`AgentService`** (`AI-Matrix-backend/src/modules/agents/agent.service.ts`): Manages agent CRUD, versioning, publishing, and workspace/personal visibility RBAC.
- **`ChatService`** & **`ChatRepository`** (`AI-Matrix-backend/src/modules/chat/chat.service.ts`, `chat.repository.ts`): Initializes `ChatThread` records in MongoDB, enforces `workspaceId` + `userId` scoping, and manages thread history.
- **`ContextWindowService`** (`AI-Matrix-backend/src/services/contextWindow.service.ts`): Summarizes older message epochs and compacts bulky tool outputs.
- **`CredentialVaultService`** (`AI-Matrix-backend/src/lib/vault/credential-vault.service.ts`): Proven AES-256-GCM encrypt/decrypt pattern using `ENCRYPTION_MASTER_KEY` (can be mirrored in `matrix-slack-bot` for Slack bot token encryption at rest).

### Existing Models
- **PostgreSQL (Prisma)**: `Agent`, `AgentVersion`, `KnowledgeBase`, `Skill`, `AgentToolGrant`, `AgentApproval`, `ConnectorDefinition` (already includes a `slack` seed with UUID `a1000000-0000-4000-8000-000000000005` in `src/modules/connectors/connector.registry.ts` for outbound Slack tool use), `ConnectorConnection`, `ConnectorCredential`, `ConnectorAuditLog`.
- **MongoDB (Mongoose)**: `ChatThread` (`chatId`, `workspaceId`, `userId`, `agentId`, `agentVersionId`, `messages`, `summary`), `AgentRun` (`runId`, `status`, `inputTokens`, `outputTokens`), `AgentExecutionEvent`, `LangGraphCheckpoint` / `LangGraphCheckpointWrite`.

---

## 3. Actual Agent Execution and Session API Contracts

All endpoints are mounted under `/api` in `AI-Matrix-backend/src/routes/index.ts` and protected by `requireAuth` (`src/middleware/auth.ts`).

### 3.1 List Accessible Agents
- **Endpoint:** `GET /api/agents` (`src/routes/agentRoutes.ts`)
- **Query Params:** `status?: 'ACTIVE' | 'ARCHIVED'`, `visibility?: 'PERSONAL' | 'WORKSPACE'`
- **Response (`200`):** `{ success: true, data: Agent[] }`

### 3.2 Synchronous Agent Execution
- **Endpoint:** `POST /api/agents/:agentId/execute` (`src/routes/agentRoutes.ts` -> `RuntimeController.execute` in `src/modules/runtime/runtime.controller.ts`)
- **Request Body (`executeSchema`):**
  ```ts
  {
    prompt: string;          // min(1), required
    chatId?: string;         // optional existing thread ID; generates UUID if omitted
    versionId?: string;      // optional UUID; defaults to thread.agentVersionId or agent.activeVersionId
  }
  ```
- **Response (`200`):**
  ```ts
  {
    success: true,
    data: {
      runId: string;
      chatId: string;
      agentId: string;
      agentVersionId: string;
      message: string;
      toolCalls: IToolCall[];
      citations: IChatCitation[];
      steps: IChatStep[];
      connectionErrors: any[];
    }
  }
  ```
- **Session/Memory Behavior:** Passing the same `chatId` reuses the existing MongoDB `ChatThread` and LangGraph `configurable.thread_id = chatId` checkpoint in `LangGraphCheckpoint`, preserving multi-turn conversation state automatically.

### 3.3 Streaming Chat / Agent Execution (SSE)
- **Endpoint:** `POST /api/chat/stream` (`src/routes/chatRoutes.ts` -> `agentRuntimeService.streamExecution`)
- **Request Body (`StreamChatBody`):**
  ```ts
  {
    prompt?: string;
    chatId?: string;
    agentId?: string;        // optional; falls back to workspace/platform 'default-assistant'
    versionId?: string;
    timezone?: string;
    userTime?: string;
  }
  ```
- **Response:** `text/event-stream; charset=utf-8` emitting SSE events:
  - `init`: `{ chatId }`
  - `status`: `{ status, taskName?, tool? }`
  - `token`: `{ chunk }`
  - `tool_start`: `{ tool, taskName?, input }`
  - `tool_end`: `{ tool, taskName?, citations? }`
  - `approval_required`: `{ approvalId, approvalToken, toolName, parameters, message }` (terminates stream; resume via `POST /api/chat/approve`)
  - `done`: `{ chatId, message, toolCalls, citations, steps }`
  - `error`: `{ error, code }`

### 3.4 Thread & Run Inspection
- `POST /api/chat` — Non-blocking thread initialization (`{ prompt, agentId? }` -> `201 { success: true, data: { chatId, agentId, agentVersionId, title } }`).
- `GET /api/chat/:chatId` — Fetch thread messages (scoped to `workspaceId` + `userId`).
- `DELETE /api/chat/:chatId` — Delete thread.
- `GET /api/agents/runs/:runId` — Inspect `AgentRun`, `AgentExecutionEvent`, and `ConnectorExecutionLog`.
- `POST /api/agents/approvals/:approvalId/resolve` — Resolve HITL tool approval (`{ action: 'APPROVE' | 'EDIT_APPROVE' | 'REJECT', editedParameters? }`).

---

## 4. Authentication and Service-to-Service Authorization Design

### Current State in `AI-Matrix-backend`
- `requireAuth` (`src/middleware/auth.ts`) **only** accepts Clerk session JWTs via `getAuth(request)` from `@clerk/fastify` (plus a `NODE_ENV === 'test'` header bypass `x-test-bypass: true` with `x-test-user-id`, `x-test-org-id`, `x-test-org-role`).
- **Gap:** There is **no** existing service-to-service API key, HMAC, or internal JWT mechanism in `AI-Matrix-backend` for a standalone Slack service to act on behalf of a Clerk user/org.

### Recommended Service-to-Service Design
To avoid duplicating Clerk JWT verification or weakening `requireAuth`:
1. **Option A (Recommended — Minimal Backend Addition in Phase 2):** Add an authenticated internal service-token verification path in `AI-Matrix-backend/src/middleware/auth.ts` (e.g., `Authorization: Bearer <INTERNAL_SERVICE_TOKEN>` or `x-service-signature` HMAC with timestamp + shared secret `SLACK_SERVICE_SHARED_SECRET`), paired with explicit identity-assertion headers (`x-actor-user-id`, `x-actor-org-id`, `x-actor-org-role`) that are **only** trusted when the service signature/token is valid.
2. **Option B (Clerk M2M / Actor Token):** Use Clerk Backend SDK to mint short-lived actor/session tokens for mapped `clerkUserId` + `clerkOrgId`. Higher latency and requires Clerk secret key in the Slack service.
3. **Rule:** Regardless of option, `matrix-slack-bot` must NEVER trust raw Slack `team_id` / `user_id` without first resolving a verified `SlackInstallation` + `SlackUserMapping` in PostgreSQL.

---

## 5. Slack-User-to-Platform-User Mapping Proposal

In `AI-Matrix-backend`, `WorkspaceContext` (`src/middleware/auth.ts`) is:
- `workspaceId`: `orgId || userId` (Clerk Organization ID for team workspaces, or Clerk User ID for personal)
- `userId`: Clerk `userId`
- `orgId?`, `orgRole?` (`org:admin`, `org:editor`, `org:member`)

### Mapping Model
1. **Workspace Level (`SlackInstallation`):** Maps Slack `teamId` (and optional `enterpriseId`) -> platform `workspaceId` (`clerkOrgId`), `botUserId`, encrypted `botToken`, `status` (`ACTIVE` | `REVOKED` | `SUSPENDED`), and default `defaultAgentId`.
2. **User Level (`SlackUserMapping`):** Maps `(workspaceId, slackUserId)` -> `platformUserId` (`clerkUserId`), `platformOrgRole` (cached/synced role, e.g., `org:member`), and `verificationStatus` (`VERIFIED` | `PENDING` | `REVOKED`).
3. **Onboarding / Linking Flow:**
   - **Self-service / OAuth link:** Unmapped Slack user receives an ephemeral link to `AI-Matrix` frontend (or Clerk-authenticated link endpoint) to bind their Slack ID to their Clerk account, or automatic email-domain matching if verified via Slack `users.info` (`email`) + Clerk Backend API (opt-in policy).
   - **Fallback / Policy:** Unmapped users are **blocked** from executing workspace agents or reading private channel analyses until mapped (fail-closed per Security Rule 12.2).

---

## 6. Existing Prisma Models vs. New Persistence Needs

### Reusable Existing Models
- `AI-Matrix-backend/prisma/schema.prisma` already owns `Agent`, `AgentVersion`, `KnowledgeBase`, `Skill`, `AgentApproval`, and `ConnectorConnection`. `matrix-slack-bot` should **not** duplicate these tables.
- Note: `ConnectorDefinition` (`slack`) in `AI-Matrix-backend` is for outbound Slack tools used *by* Matrix agents, which is distinct from the inbound Slack AI Assistant bot installation.

### New Persistence Needs (in `matrix-slack-bot` Prisma schema, PostgreSQL)
Following `architecture.md` §9.1 and Prisma conventions:
- `SlackInstallation` (`slack_installations`): `id`, `teamId` (unique), `enterpriseId?`, `workspaceId` (platform Clerk org/user ID), `teamName`, `botUserId`, `encryptedBotToken`, `tokenIv`, `tokenAuthTag`, `tokenKeyId`, `scopes[]`, `status`, `defaultAgentId?`, `installedByUserId`, `installedAt`, `revokedAt?`.
- `SlackUserMapping` (`slack_users`): `id`, `workspaceId`, `teamId`, `slackUserId`, `platformUserId`, `platformOrgRole?`, `email?`, `status`, unique `(teamId, slackUserId)` and `(workspaceId, slackUserId)`.
- `SlackConversation` (`slack_conversations`): `id`, `workspaceId`, `teamId`, `channelId`, `channelType` (`im`, `channel`, `group`), `isBotMember`, `lastCheckedAt`, unique `(teamId, channelId)`.
- `SlackAgentSession` (`slack_agent_sessions`): `id`, `workspaceId`, `teamId`, `slackUserId`, `platformUserId`, `channelId`, `threadTs`, `agentId`, `chatId` (maps 1:1 to `AI-Matrix-backend` `ChatThread.chatId` / LangGraph `thread_id`), `status`, unique `(teamId, channelId, threadTs, slackUserId)`.
- `SlackEventReceipt` (`slack_event_receipts`): `id`, `teamId`, `eventId`, `eventType`, `receivedAt`, `expiresAt`, unique `(teamId, eventId)`.
- `SlackInteraction` (`slack_interactions`): `id`, `workspaceId`, `teamId`, `slackUserId`, `operation`, `requestId`, `status`, `metadata`, `createdAt`.
- `SlackAuditLog` (`audit_logs`): `id`, `workspaceId`, `actorPlatformUserId?`, `actorSlackUserId?`, `operation`, `resource`, `outcome`, `details`, `createdAt`.
- **Deferred to Phase 5 (schema-ready or added in Phase 5):** `ConversationMonitoring`, `ConversationActivity`, `ConversationAnalysis`, `ConversationNotification`, `BackgroundJob` (PostgreSQL `FOR UPDATE SKIP LOCKED`).

---

## 7. Slack Service Boundary and Deployment Recommendation

- **Location:** `e:\personal_projects\AI-learning\matrix-slack-bot` as a standalone Node.js + TypeScript service using `npm` (matching `AI-Matrix-backend` and `AI-Matrix`), `@slack/bolt`, `@prisma/client`, `zod`, `pino`, and `vitest`.
- **Process Boundary:**
  - `src/server.ts` — API process (Bolt HTTP Receiver in production with Slack signature verification + `/health` & `/ready`; Bolt Socket Mode in local development).
  - `src/worker.ts` — Background worker process entry point (same codebase; no monitoring jobs active until Phase 5).
- **Database Boundary:** Connects to PostgreSQL via Prisma (`DATABASE_URL`). If sharing the same Postgres instance as `AI-Matrix-backend`, use a dedicated PostgreSQL schema (e.g., `?schema=slack`) or dedicated database so `matrix-slack-bot` migrations never collide with `AI-Matrix-backend/prisma/migrations`.
- **Communication:** `matrix-slack-bot` calls `AI-Matrix-backend` over HTTP/HTTPS (`AGENT_PLATFORM_BASE_URL`, e.g., `http://localhost:4000/api`) exclusively through `AgentPlatformClient`.

---

## 8. Proposed Typed `AgentPlatformClient` Interface

Mapped directly to verified endpoints in `AI-Matrix-backend`:

```ts
export interface PlatformActorContext {
  workspaceId: string;
  userId: string;
  orgId?: string;
  orgRole?: string;
}

export interface ExecuteAgentParams {
  actor: PlatformActorContext;
  agentId: string;
  prompt: string;
  chatId?: string;
  versionId?: string;
  correlationId?: string;
}

export interface StreamAgentParams extends ExecuteAgentParams {
  timezone?: string;
  userTime?: string;
  signal?: AbortSignal;
  onEvent: (event: AgentStreamEvent) => void | Promise<void>;
}

export interface AgentPlatformClient {
  // GET /api/agents
  listAgents(actor: PlatformActorContext, filter?: { status?: 'ACTIVE' | 'ARCHIVED' }): Promise<PlatformAgentSummary[]>;

  // POST /api/agents/:agentId/execute
  executeAgent(params: ExecuteAgentParams): Promise<PlatformExecuteResult>;

  // POST /api/chat/stream (SSE)
  streamChat(params: StreamAgentParams): Promise<PlatformExecuteResult>;

  // GET /api/chat/:chatId
  getChatThread(actor: PlatformActorContext, chatId: string): Promise<PlatformChatThread | null>;

  // POST /api/agents/approvals/:approvalId/resolve
  resolveApproval(
    actor: PlatformActorContext,
    approvalId: string,
    decision: { action: 'APPROVE' | 'EDIT_APPROVE' | 'REJECT'; editedParameters?: Record<string, any> }
  ): Promise<void>;
}
```

> **Note on Conversation Analysis (Phase 4):** `AI-Matrix-backend` does **not** currently expose dedicated `/api/analysis/*` endpoints for Slack thread summarization, gap analysis, decision extraction, or action-item extraction. In Phase 4, these can either be executed via a dedicated structured-output prompt/skill through `POST /api/agents/:agentId/execute` (with Zod validation on the returned JSON) or by adding an approved analysis endpoint to `AI-Matrix-backend`.

---

## 9. Streaming Capability and Limitations

- **Backend SSE Support:** `AI-Matrix-backend` natively supports real-time SSE streaming via `POST /api/chat/stream` (`src/routes/chatRoutes.ts`), emitting `init`, `status`, `token`, `tool_start`, `tool_end`, `approval_required`, `done`, and `error` events.
- **Slack Streaming Support (`chat.startStream` / `chat.appendStream` / `chat.stopStream`):**
  - **Verified from Slack Docs:** Slack provides `chat.startStream`, `chat.appendStream`, and `chat.stopStream` for streaming LLM output and task progress (`task_display_mode`), with a ~10-minute maximum stream duration per session.
  - **Limitation / Fallback:** Streaming to Slack requires rate-limit-aware chunk batching (do not call `chat.appendStream` on every single LLM token) and graceful fallback to `chat.postMessage` + `chat.update` when streaming APIs are unavailable or when the response is from a non-streaming `execute` call.
  - **HITL Approvals:** If `AI-Matrix-backend` emits `approval_required`, the LangGraph run pauses at an `interrupt()`. In Slack, this requires posting an interactive Block Kit approval card or rejecting/informing the user, then calling `POST /api/chat/approve` or `POST /api/agents/approvals/:approvalId/resolve`.

---

## 10. Slack Native Agent Eligibility & API Verification

| Item | Status | Details |
|---|---|---|
| `agent_view` manifest feature | **Verified (Docs)** | Succeeds legacy `assistant_view`; cannot coexist with conflicting legacy assistant views in the same manifest. |
| `assistant:write` scope | **Verified (Docs)** | Required for Native Agent thread/status management alongside `chat:write`, `im:history`, `im:read`. |
| `chat.startStream` / `appendStream` / `stopStream` | **Verified (Docs)** | Supported for streaming responses; ~10-minute stream cap. |
| Guest user restriction | **Verified (Docs)** | Guest users cannot use Slack Native Agent surfaces. |
| Target workspace plan & admin approval | **Requires Workspace Testing** | Must be verified against the target Slack workspace's plan tier, app-approval settings, and `agent_session_stopped` / `app_context_changed` event delivery in Phase 3. |

---

## 11. Risks, Unknowns, and Phase-by-Phase Plan

### Key Risks & Unknowns
1. **Service-to-Service Auth Gap:** `AI-Matrix-backend` currently only accepts Clerk session JWTs. A small, approved backend PR to accept a signed service token + actor headers (or Clerk M2M) is needed in Phase 2.
2. **PostgreSQL Schema Isolation:** Sharing `DATABASE_URL` with `AI-Matrix-backend` without `?schema=slack` would cause Prisma migration conflicts.
3. **Default Agent Selection:** `POST /api/agents/:agentId/execute` requires an `agentId`, whereas `POST /api/chat/stream` falls back to `default-assistant` or the built-in Matrix prompt. We need a configured default agent ID per Slack installation or fallback to `/api/chat/stream`.
4. **Native Agent Workspace Eligibility:** Must be tested on the actual target Slack workspace; traditional bot surfaces (DMs, `@mentions`, `/org-ai`, shortcuts, App Home) must remain fully functional regardless.

### Adjusted Phase-by-Phase Plan
- **Phase 1 (Foundation):** Initialize `matrix-slack-bot` (`package.json`, `tsconfig.json`, Zod env, Pino logger, Bolt HTTP + Socket Mode, `/health` & `/ready`, minimal `manifest.json`, `.env.example`, Prisma schema for installations/receipts, `src/server.ts` & `src/worker.ts` stubs, Vitest suite).
- **Phase 2 (Agent Integration):** Implement `AgentPlatformClient` (mapping to `/api/agents`, `/api/agents/:agentId/execute`, `/api/chat/stream`), service-to-service auth, `SlackInstallation` + `SlackUserMapping` + `SlackAgentSession` persistence, DM & `@mention` handlers, async execution, and processing indicators.
- **Phase 3 (Commands, Shortcuts, App Home, Native Agent):** `/org-ai` command router, message shortcuts, App Home Block Kit view (with monitoring shown as disabled), and Native Agent (`agent_view`) with fallback.
- **Phase 4 (On-Demand Conversation Intelligence):** Thread pagination, domain message normalization, structured Zod-validated `ConversationAnalysis` (summary, gaps, decisions, action items) via `AgentPlatformClient`, private Block Kit delivery with source permalinks.
- **Phase 5 (Opt-In Monitoring & Postgres Worker):** `ConversationMonitoring`, `ConversationActivity`, `BackgroundJob` (`FOR UPDATE SKIP LOCKED`), configurable debounce (default 5 min), idempotency keys, duplicate suppression, private notifications.
- **Phase 6 (Production Readiness):** OAuth install/uninstall lifecycle, AES-256-GCM token encryption + key rotation, audit logging, rate-limit/retry hardening, Dockerfiles, runbooks, and full E2E/security/reliability tests.

---

## Decisions Needed Before Phase 1

1. **PostgreSQL Isolation:** Confirm whether `matrix-slack-bot` should use a dedicated Postgres schema (`?schema=slack`) on the existing Postgres server or a separate database.
2. **Service-to-Service Auth (for Phase 2):** Approve adding a signed internal service-token check (`SLACK_SERVICE_SHARED_SECRET`) to `AI-Matrix-backend/src/middleware/auth.ts` vs. using Clerk Backend SDK actor tokens.
3. **Development Slack Mode:** Confirm whether Phase 1 local development should default to **Socket Mode** (`SLACK_APP_TOKEN`) with HTTP Receiver for production.
4. **Default Agent Behavior:** Confirm whether unconfigured Slack workspaces should route to `POST /api/chat/stream` (default Matrix assistant) or require a published `Agent` UUID in `SlackInstallation.defaultAgentId`.
