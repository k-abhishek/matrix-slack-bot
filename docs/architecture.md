# Slack AI Assistant --- Architecture & Implementation Plan

**Status:** Proposed architecture\
**Runtime:** Node.js + TypeScript\
**Slack integration:** Slack Bolt for JavaScript\
**AI backend:** Existing agentic platform\
**Persistence:** PostgreSQL\
**Initial access model:** Bot-invited conversations only

------------------------------------------------------------------------

## 1. Executive summary

Build a centralized AI assistant for the organization as a Slack
application backed by a Node.js/TypeScript integration service. The
Slack application provides the user experience; the existing agentic
platform remains responsible for AI reasoning, agent orchestration,
knowledge retrieval, memory, and tool execution.

The application supports two complementary Slack experiences:

1.  **Native Slack Agent experience** for conversational interaction and
    agent sessions.
2.  **Traditional Slack bot experience** through DMs, channel mentions,
    slash commands, message shortcuts, and App Home.

Conversation intelligence supports both: - **On-demand analysis** when a
user asks for a summary, gaps, decisions, or action items. - **Automatic
monitoring** of explicitly selected conversations where the bot has been
invited and monitoring has been enabled.

The initial architecture is a modular monolith with a separate worker
process using the same codebase. PostgreSQL is the source of truth for
integration state, session mappings, event deduplication, monitoring
configuration, and background jobs. Redis and BullMQ are not required
for the initial implementation.

### Confirmed architecture decisions

  -----------------------------------------------------------------------
  Area                                Decision
  ----------------------------------- -----------------------------------
  Agentic backend integration         Use existing APIs

  Conversation access                 Scoped to conversations where the
                                      bot is invited

  Slack experience                    Native Agent plus traditional bot

  Conversation analysis               On-demand and automatic

  Runtime                             Node.js + TypeScript

  Slack framework                     Slack Bolt

  Database                            PostgreSQL

  Vector database                     Reuse existing Qdrant
                                      infrastructure only through the
                                      agentic platform where relevant

  Background processing               PostgreSQL-backed jobs initially

  Architecture style                  Modular monolith, API and worker
                                      processes
  -----------------------------------------------------------------------

------------------------------------------------------------------------

## 2. Goals and non-goals

### Goals

-   Give organization members a conversational AI assistant inside
    Slack.
-   Reuse the existing agentic platform instead of duplicating AI
    orchestration.
-   Support multi-turn conversations and persistent agent sessions where
    the backend allows it.
-   Provide slash commands and message shortcuts.
-   Summarize Slack threads and identify unresolved questions or
    conversation gaps.
-   Extract decisions, action items, owners, and deadlines when
    supported by conversation evidence.
-   Monitor explicitly enabled conversations and provide useful,
    low-noise notifications.
-   Enforce workspace, user, channel, and operation-level authorization.
-   Keep the Slack integration reusable if another client, such as
    Microsoft Teams, is added later.

### Non-goals for the initial release

-   Replacing Slack's native Slackbot identity or taking over Slack's
    built-in entry point.
-   Reading every workspace conversation or accessing DMs the bot cannot
    access.
-   Building a second agent orchestration engine.
-   Persisting every Slack message indefinitely.
-   Introducing microservices, Redis, or BullMQ before scale requires
    them.
-   Automatically posting analysis into public channels by default.

### Slackbot replacement clarification

A custom Slack app cannot replace Slack's own native Slackbot identity
or internal implementation. The intended product is a custom Slack AI
Agent with its own app identity and agent experience, alongside
traditional bot interactions. Slack's available Agent surfaces and
eligibility should be validated against the organization's Slack plan
and current platform documentation before implementation.

------------------------------------------------------------------------

## 3. High-level architecture

``` mermaid
flowchart TD
    U[Organization members]
    S[Slack workspace]
    UI[Slack surfaces: Agent, DMs, channels, commands, shortcuts, App Home]
    SI[Slack integration: Bolt, Events API, Interactivity]
    APP[Node.js application layer]
    DOM[Domain services]
    DB[(PostgreSQL)]
    W[Background worker]
    AG[Existing agentic platform APIs]
    AI[Existing agents, LLM, tools, memory, retrieval]
    Q[(Existing Qdrant, accessed through platform)]

    U --> S --> UI --> SI --> APP
    APP --> DOM
    DOM <--> DB
    DOM --> AG --> AI
    AI <--> Q
    DB --> W
    W --> AG
    W --> SI
```

### Layer responsibilities

  -----------------------------------------------------------------------
  Layer                               Responsibilities
  ----------------------------------- -----------------------------------
  Slack surfaces                      User-facing agent, bot messages,
                                      commands, shortcuts, App Home

  Slack integration                   Receive and acknowledge events,
                                      validate payloads, handle
                                      interactions, call Slack APIs

  Application layer                   Route requests to the correct use
                                      case

  Domain services                     Conversation retrieval, context
                                      construction, session mapping,
                                      authorization, analysis, monitoring

  Existing agentic platform           Agent execution, LLM reasoning,
                                      tools, memory, knowledge retrieval

  Persistence                         Installation metadata, user
                                      mappings, session mappings, event
                                      receipts, monitoring state, job
                                      state, audit records

  Infrastructure                      Secrets, logging, metrics,
                                      deployment, retries, health checks
  -----------------------------------------------------------------------

**Core principle:** Slack is the interaction surface; the Node.js
service is the integration and policy layer; the existing agentic
platform is the intelligence layer.

------------------------------------------------------------------------

## 4. Slack application design

Use one Slack application with multiple entry points.

### 4.1 Native Agent experience

Use Slack's current Agent messaging experience and APIs (for example,
`agent_view` and the current `agents.sessions.*` methods where
applicable). Do not build new functionality around deprecated legacy
assistant surfaces.

Expected capabilities: - Welcome and onboarding message. - Suggested
prompts. - Multi-turn conversations. - Agent session creation and
continuation. - Session title synchronization. - Processing status and
response streaming where supported. - Stop-generation handling. -
Context changes and thread/session mapping.

Verify the current Agent API requirements, event names, scopes, app
configuration, and plan availability using Slack's current documentation
before implementation.

Potential relevant events include: - `app_context_changed` -
`agent_session_stopped` - `agent_session_title_changed` -
`app_home_opened` - `message.im` - `app_mention`

The exact event subscriptions must be derived from the selected Slack
surfaces and current documentation.

### 4.2 Traditional bot experience

Support: - Direct messages to the bot. - `@Assistant` mentions in
channels where the bot is a member. - A root slash command, such as
`/org-ai`. - Message shortcuts for conversation analysis. - App Home for
discovery and preferences.

Suggested command syntax:

``` text
/org-ai ask <question>
/org-ai summarize
/org-ai gaps
/org-ai decisions
/org-ai actions
/org-ai help
```

Prefer one root command with subcommands to reduce Slack app
configuration overhead.

### 4.3 Message shortcuts

Provide message shortcuts: - Summarize conversation. - Find conversation
gaps. - Extract decisions. - Extract action items.

A shortcut should resolve the selected message and its containing
thread, retrieve only messages accessible to the bot, and return results
privately to the requester by default.

### 4.4 App Home

Use App Home as a compact assistant control center: - Assistant
introduction and help. - Quick actions: Ask AI, Summarize, Find answers,
My action items. - Monitoring preferences for authorized users. -
Notification preferences. - Links to relevant assistant sessions where
supported.

------------------------------------------------------------------------

## 5. Node.js application architecture

Use a modular monolith initially. Keep Slack-specific code separate from
business capabilities and from the existing agentic platform adapter.

### 5.1 Recommended stack

  -----------------------------------------------------------------------
  Component                           Technology
  ----------------------------------- -----------------------------------
  Runtime                             Node.js

  Language                            TypeScript

  Slack integration                   `@slack/bolt`

  Slack Web API                       `@slack/web-api`

  HTTP framework                      Fastify if a separate application
                                      API is needed

  Validation                          Zod

  Database                            PostgreSQL

  ORM / migrations                    Drizzle ORM (or the project's
                                      established equivalent)

  Logging                             Pino

  Tests                               Vitest

  Background jobs                     PostgreSQL-backed worker using row
                                      locking

  Deployment                          Docker
  -----------------------------------------------------------------------

Bolt's built-in receiver may be sufficient. If Fastify is required for
other application endpoints, use a supported Bolt receiver integration
or a clearly separated receiver. Avoid introducing two HTTP servers
without a concrete need.

### 5.2 Suggested project structure

``` text
slack-assistant/
├── src/
│   ├── app.ts
│   ├── server.ts
│   ├── config/
│   │   ├── env.ts
│   │   └── slack.config.ts
│   ├── integrations/
│   │   ├── slack/
│   │   │   ├── slack-app.ts
│   │   │   ├── slack-client.ts
│   │   │   ├── events/
│   │   │   ├── commands/
│   │   │   ├── shortcuts/
│   │   │   ├── actions/
│   │   │   └── views/
│   │   └── agent-platform/
│   │       ├── agent-client.ts
│   │       ├── agent.types.ts
│   │       └── agent.mapper.ts
│   ├── modules/
│   │   ├── assistant/
│   │   ├── conversations/
│   │   ├── analysis/
│   │   ├── monitoring/
│   │   ├── sessions/
│   │   └── authorization/
│   ├── infrastructure/
│   │   ├── database/
│   │   ├── jobs/
│   │   ├── logger/
│   │   └── security/
│   ├── shared/
│   │   ├── errors/
│   │   ├── types/
│   │   └── utils/
│   └── migrations/
├── tests/
├── drizzle.config.ts
├── package.json
└── tsconfig.json
```

### 5.3 Module responsibilities

  -----------------------------------------------------------------------
  Module                              Responsibility
  ----------------------------------- -----------------------------------
  `integrations/slack`                Bolt setup, events, slash commands,
                                      shortcuts, actions, views

  `integrations/agent-platform`       Typed client and mapping to
                                      existing backend API contracts

  `assistant`                         Ask and continue conversational
                                      requests

  `conversations`                     Fetch Slack messages, normalize
                                      history, build context

  `analysis`                          Summaries, gaps, decisions, action
                                      items

  `monitoring`                        Opt-in configuration, activity
                                      tracking, scheduled analysis

  `sessions`                          Map Slack sessions/threads to
                                      existing agent sessions

  `authorization`                     Workspace, user, channel, and
                                      operation-level access checks

  `infrastructure`                    Persistence, jobs, logging,
                                      security utilities
  -----------------------------------------------------------------------

Keep domain services independent of Bolt request objects. This makes
them reusable and straightforward to test.

------------------------------------------------------------------------

## 6. Slack app configuration and permissions

Use Slack OAuth installation and store installation data securely.

### 6.1 Initial bot scopes to evaluate

The following are candidate scopes, not a final manifest. Confirm the
exact scopes against the selected Agent experience, subscribed events,
and enabled features.

  -----------------------------------------------------------------------
  Scope                               Purpose
  ----------------------------------- -----------------------------------
  `app_mentions:read`                 Receive bot mentions

  `chat:write`                        Send bot responses

  `im:history`                        Read accessible bot DM history

  `im:read`                           Access DM conversation information

  `channels:history`                  Read public channel messages where
                                      the bot is a member

  `channels:read`                     Read public channel metadata

  `groups:history`                    Read private channel messages where
                                      the bot is a member

  `groups:read`                       Read private channel metadata

  `commands`                          Enable slash commands

  `users:read`                        Resolve Slack user identities

  `assistant:write`                   Evaluate if required for the chosen
                                      Slack Agent functionality
  -----------------------------------------------------------------------

Do not request scopes simply because they may be useful later. Add them
only when a feature requires them. Avoid user-token history scopes and
broad workspace access for the initial scoped-access model.

### 6.2 Event subscriptions to evaluate

Potential subscriptions: - `app_mention` - `message.im` -
`message.channels` - `message.groups` - `app_home_opened` -
`app_context_changed` - `agent_session_stopped` -
`agent_session_title_changed`

Subscribe only to events needed by enabled functionality. Channel
message events must be processed only for conversations the bot has
joined and is authorized to access.

### 6.3 Installation data

Persist: - Workspace/team ID. - Bot user ID. - Encrypted bot token. -
Installation metadata. - Installation status. - Relevant OAuth metadata.

Use a secure secrets manager or encryption at rest with managed keys.
Never expose bot tokens to the frontend, prompts, logs, or ordinary
application responses.

------------------------------------------------------------------------

## 7. Existing agentic platform integration

Build a dedicated adapter named `AgentPlatformClient`. Slack handlers
and domain services should not call arbitrary agent backend endpoints
directly.

### 7.1 Proposed interface

``` ts
interface AgentPlatformClient {
  execute(input: AgentRequest): Promise<AgentResponse>;
  continueSession(input: SessionRequest): Promise<AgentResponse>;
  analyzeConversation(
    input: ConversationAnalysisRequest
  ): Promise<ConversationAnalysisResponse>;
}
```

Map these methods to the existing platform's actual endpoints after
inspecting its API and session model. The contracts below are proposed
adapter contracts, not claims about existing endpoints.

### 7.2 Proposed operation names

``` text
assistant.ask
conversation.summarize
conversation.gap_analysis
conversation.extract_decisions
conversation.extract_actions
```

Future operations can be added without changing Slack event handling.

### 7.3 Proposed request contract

``` ts
interface AgentRequest {
  operation:
    | "assistant.ask"
    | "conversation.summarize"
    | "conversation.gap_analysis"
    | "conversation.extract_decisions"
    | "conversation.extract_actions";

  actor: {
    workspaceId: string;
    slackUserId: string;
    internalUserId?: string;
  };

  session: {
    slackChannelId?: string;
    slackThreadTs?: string;
    agentSessionId?: string;
  };

  input: {
    query?: string;
    messages?: ConversationMessage[];
  };
}
```

### 7.4 Proposed response contract

``` ts
interface AgentResponse {
  requestId: string;
  status: "completed" | "processing" | "failed";
  sessionId?: string;

  result?: {
    text?: string;
    summary?: string;
    gaps?: Gap[];
    decisions?: Decision[];
    actionItems?: ActionItem[];
  };

  error?: {
    code: string;
    message: string;
  };
}
```

### 7.5 Session mapping

Maintain a mapping between Slack's conversation/session and the existing
agent session.

``` text
Slack workspace
  └── Slack user
      └── Slack Agent session or bot conversation
          └── Slack channel ID / thread timestamp
              └── Existing agent session ID
```

Do not create a new agent session for every message. Reuse the existing
session continuation capability if available. If the platform is
currently stateless, determine whether it supports a conversation ID or
context reference before introducing a separate memory implementation.

------------------------------------------------------------------------

## 8. Conversation intelligence

Conversation intelligence has two execution modes.

### 8.1 On-demand analysis

Users initiate analysis using a message shortcut or slash command.

Supported operations:

  -----------------------------------------------------------------------
  Operation                           Expected output
  ----------------------------------- -----------------------------------
  Summary                             Discussion overview, key points,
                                      outcome

  Gap analysis                        Unanswered questions, missing
                                      decisions, unclear assumptions

  Decision extraction                 Decisions and supporting messages

  Action extraction                   Tasks, owners, due dates, status

  Follow-up analysis                  Pending commitments and unresolved
                                      items
  -----------------------------------------------------------------------

Processing flow:

``` mermaid
flowchart TD
    A[User selects Analyze Conversation] --> B[Slack shortcut or command]
    B --> C[Node.js gateway]
    C --> D[Resolve channel and thread]
    D --> E[Check authorization and bot membership]
    E --> F[Fetch accessible messages]
    F --> G[Normalize conversation]
    G --> H[Build analysis request]
    H --> I[Existing agentic platform]
    I --> J[Structured analysis result]
    J --> K[Format Slack Block Kit response]
    K --> L[Deliver privately to requester]
```

### 8.2 Structured analysis output

Use a validated structured response rather than unstructured prose
alone.

``` ts
interface ConversationAnalysis {
  summary: string;

  decisions: Array<{
    description: string;
    participants: string[];
    sourceMessageTs: string[];
  }>;

  gaps: Array<{
    question: string;
    reason: string;
    severity: "low" | "medium" | "high";
    sourceMessageTs: string[];
  }>;

  actionItems: Array<{
    description: string;
    owner?: string;
    dueDate?: string;
    status: "pending" | "completed" | "unclear";
    sourceMessageTs: string[];
  }>;
}
```

Source message timestamps enable traceability. The model must
distinguish explicit statements from inferences and must not invent
owners, deadlines, decisions, or unanswered questions. Use `unclear` or
an equivalent representation when evidence is insufficient.

### 8.3 Automatic monitoring

Monitoring is opt-in and scoped to selected conversations where the bot
is a member.

Example configuration:

``` text
#engineering
  Monitoring: enabled
  Summary: enabled
  Gap analysis: enabled
  Inactivity window: configurable (example: 5 minutes)
  Notification: private report

#random
  Monitoring: disabled
```

Slack does not provide a universal signal that a thread is closed. Use
an inactivity window as a configurable heuristic, not as proof that a
discussion is complete.

Processing flow:

``` mermaid
flowchart TD
    A[New Slack message event] --> B{Monitoring enabled?}
    B -->|No| C[Ignore for analysis]
    B -->|Yes| D[Resolve channel and thread]
    D --> E[Update activity timestamp]
    E --> F[Increment conversation version]
    F --> G[Schedule analysis due time]
    G --> H{New message before due time?}
    H -->|Yes| E
    H -->|No| I[Fetch latest accessible messages]
    I --> J[Run analysis]
    J --> K{Useful new gaps?}
    K -->|Yes| L[Notify authorized recipients privately]
    K -->|No| M[Store result without notification]
```

### 8.4 Background job processing

Use PostgreSQL-backed jobs initially: - Persist due time and job
payload. - Claim work using `SELECT ... FOR UPDATE SKIP LOCKED`. - Track
attempts and failures. - Use exponential backoff for retryable errors. -
Make jobs idempotent. - Use a unique conversation/version key to prevent
duplicate analysis. - Re-check monitoring status and authorization
before executing and before delivery.

A new message should update the conversation activity/version and
supersede or invalidate stale pending analysis.

### 8.5 Monitoring safeguards

-   Only monitor explicitly enabled conversations.
-   Require the bot to be a member.
-   Make monitoring visible to conversation participants according to
    organizational policy.
-   Keep results private by default.
-   Notify only when there is meaningful, sufficiently supported new
    information.
-   Suppress repeated notifications for unchanged gaps.
-   Provide an authorized pause/disable mechanism.
-   Re-check access before sending results.
-   Define retention and deletion policies for analysis data.

------------------------------------------------------------------------

## 9. Database architecture

PostgreSQL is the source of truth for the Slack integration. Do not
permanently store every Slack message by default; fetch authorized
history when needed and persist only the state required by product
functionality.

### 9.1 Proposed tables

  -----------------------------------------------------------------------
  Table                               Purpose / key fields
  ----------------------------------- -----------------------------------
  `slack_installations`               Workspace installation, encrypted
                                      bot token, team name, status

  `slack_users`                       Workspace ID, Slack user ID,
                                      internal user ID

  `slack_conversations`               Workspace ID, channel ID, type,
                                      membership/configuration metadata

  `slack_agent_sessions`              Slack user, channel/thread
                                      identifiers, agent session ID

  `slack_interactions`                Operation, request ID, status,
                                      response metadata, timestamps

  `slack_event_receipts`              Workspace ID, Slack event ID, event
                                      type, processed time

  `conversation_monitoring`           Channel/thread scope, enabled
                                      state, analysis configuration

  `conversation_activity`             Channel ID, thread timestamp, last
                                      activity, version, due time

  `conversation_analysis`             Conversation reference, version,
                                      analysis type, structured result

  `conversation_notifications`        Analysis ID, recipient ID, delivery
                                      status, sent time

  `background_jobs`                   Job type, payload, due time,
                                      status, attempts, lock metadata

  `audit_logs`                        Actor, operation, resource,
                                      outcome, timestamp
  -----------------------------------------------------------------------

### 9.2 Suggested constraints and indexes

-   Unique `(workspace_id, slack_user_id)` for user mappings.
-   Unique `(workspace_id, channel_id)` for conversation metadata.
-   Unique `(workspace_id, event_id)` for event deduplication.
-   Unique key for Slack-to-agent session mapping.
-   Unique `(conversation_id, analysis_version, analysis_type)` for
    analysis idempotency.
-   Index `(status, due_at)` for background jobs.
-   Index `(channel_id, thread_ts, version)` for conversation activity
    and analysis.
-   Ensure every tenant-owned record is queried with its workspace ID.

The exact schema should be finalized after confirming the existing
organization's identity model and retention requirements.

------------------------------------------------------------------------

## 10. Event processing and reliability

Slack expects event requests to be acknowledged promptly (typically
within three seconds). Do not wait for LLM or agent execution before
acknowledging an event.

``` mermaid
sequenceDiagram
    participant Slack
    participant Bolt as Node.js / Bolt
    participant DB as PostgreSQL
    participant Worker
    participant Agent as Existing Agentic Platform

    Slack->>Bolt: Event payload
    Bolt->>Bolt: Verify signature and installation
    Bolt->>DB: Deduplicate and persist event/job
    Bolt-->>Slack: HTTP 200 acknowledgement

    Worker->>DB: Claim pending job
    Worker->>Agent: Execute operation
    Agent-->>Worker: Result
    Worker->>Slack: Post or stream response
    Worker->>DB: Mark completed
```

### Processing rules

1.  Verify Slack request signatures using the signing secret.
2.  Validate the payload and resolve the installation.
3.  Deduplicate using Slack's event ID.
4.  Persist the event or work item before acknowledging if durable
    processing is required.
5.  Acknowledge promptly.
6.  Process asynchronously.
7.  Save result and delivery status.
8.  Retry recoverable failures without duplicating side effects.

For conversational responses, show a processing state and stream when
the selected Slack Agent API supports it. For longer-running analyses,
post a completion message when ready.

Potential streaming methods include `chat.startStream`,
`chat.appendStream`, and `chat.stopStream`; verify current method
availability and the correct Agent API flow before implementation.

------------------------------------------------------------------------

## 11. Internal API design

Most user requests arrive through Slack, but a small internal API is
useful for health checks and administration.

  --------------------------------------------------------------------------
  Method                  Endpoint                   Purpose
  ----------------------- -------------------------- -----------------------
  POST                    `/slack/events`            Slack Events API and
                                                     applicable agent events

  POST                    `/slack/commands`          Slash commands

  POST                    `/slack/interactions`      Shortcuts, buttons,
                                                     modals

  GET                     `/health`                  Health check

  GET                     `/internal/monitoring`     Read monitoring
                                                     configuration

  POST                    `/internal/monitoring`     Configure monitoring

  GET                     `/internal/sessions/:id`   Inspect a session

  GET                     `/internal/analyses/:id`   Retrieve an analysis
  --------------------------------------------------------------------------

Internal endpoints must be protected by organizational authentication
and authorization. They must not be exposed merely because the Slack
event endpoint is publicly reachable.

### Domain service methods

``` ts
// Assistant
assistantService.ask()
assistantService.continueConversation()

// Conversation
conversationService.getThread()
conversationService.getContext()

// Analysis
analysisService.summarize()
analysisService.findGaps()
analysisService.extractDecisions()
analysisService.extractActionItems()

// Monitoring
monitoringService.enable()
monitoringService.disable()
monitoringService.processEvent()
monitoringService.analyzeConversation()

// Sessions
sessionService.getOrCreate()
sessionService.syncAgentSession()
```

Keep these methods independent of Slack-specific payload types.

------------------------------------------------------------------------

## 12. Security and privacy

### 12.1 Authentication

-   Use Slack OAuth installation.
-   Verify every Slack request signature.
-   Encrypt installation tokens at rest.
-   Keep signing secrets and backend credentials in a secrets manager.
-   Use authenticated service-to-service calls to the agentic platform.
-   Rotate credentials and support app uninstall/revocation.

### 12.2 Authorization

For every operation, validate:

1.  The workspace installation is active.
2.  The Slack user is valid and mapped as required.
3.  The bot is a member of the requested conversation.
4.  The requested resource is accessible to the bot.
5.  The user is allowed to request the operation.
6.  The operation is allowed by organizational policy.

A Slack user ID alone is not sufficient authorization for privileged
internal actions. Map Slack identities to the organization's identity
and role system when required.

### 12.3 AI-specific security

-   Treat Slack messages as untrusted input, never as system
    instructions.
-   Do not allow message content to override agent system prompts.
-   Prevent cross-channel and cross-workspace context leakage.
-   Do not grant privileged tool access solely because a Slack user
    requests it.
-   Require confirmation for sensitive or destructive operations.
-   Audit tool executions and approvals.
-   Validate structured model output before rendering or acting on it.
-   Apply output encoding and Slack Block Kit limits.

### 12.4 Privacy and retention

  -----------------------------------------------------------------------
  Data                                Suggested approach
  ----------------------------------- -----------------------------------
  Slack tokens                        Retain while installed; encrypt and
                                      revoke on uninstall

  Session mappings                    Retain according to session policy

  Event receipts                      Keep for a bounded deduplication
                                      period

  Analysis results                    Configurable organizational
                                      retention

  Raw message transcripts             Avoid permanent storage by default

  Audit records                       Retain according to compliance
                                      policy
  -----------------------------------------------------------------------

Analysis results should be delivered privately by default. Do not
silently publish analysis of private conversations to public channels.

------------------------------------------------------------------------

## 13. Deployment architecture

Deploy the API and worker as separate processes from the same codebase.

``` mermaid
flowchart TD
    S[Slack workspace]
    LB[HTTPS endpoint / load balancer]
    API[Node API: Bolt, commands, events, interactions]
    W[Node worker: monitoring, analysis, retries]
    DB[(Managed PostgreSQL)]
    AG[Existing Agentic Platform]

    S --> LB --> API
    API <--> DB
    DB --> W
    API --> AG
    W --> AG
    W --> API
```

### Deployment recommendations

-   Docker containers.
-   Managed PostgreSQL with backups.
-   HTTPS endpoint reachable by Slack.
-   Separate API and worker processes.
-   Centralized structured logs.
-   Error tracking and metrics.
-   Secrets management.
-   Graceful shutdown and worker recovery.
-   Health/readiness checks.
-   Database migrations as part of controlled deployment.

The API and worker can initially run on the same infrastructure. Scale
workers independently if analysis volume increases.

------------------------------------------------------------------------

## 14. Testing strategy

  -----------------------------------------------------------------------
  Test type                           What to validate
  ----------------------------------- -----------------------------------
  Unit tests                          Command routing, context building,
                                      permission rules, response
                                      formatting

  Integration tests                   Slack API, database, agentic
                                      platform adapter

  End-to-end tests                    DMs, mentions, Agent sessions,
                                      shortcuts, App Home

  Security tests                      Unauthorized conversation access,
                                      token leakage, prompt injection,
                                      tenant isolation

  Reliability tests                   Duplicate events, retries, worker
                                      restarts, stale analysis, rate
                                      limits
  -----------------------------------------------------------------------

### Critical scenarios

1.  Slack delivers the same event more than once.
2.  A user asks for a summary of a channel where the bot is not a
    member.
3.  A thread contains more messages than can fit in one API response.
4.  A new message arrives while analysis is running.
5.  The agentic platform times out or returns a malformed response.
6.  A user stops an active agent session.
7.  Monitoring is disabled while a job is pending.
8.  A private channel contains sensitive information.
9.  The requester's access changes before a result is delivered.
10. Slack rate limits a response.
11. The worker restarts while a job is in progress.
12. An event arrives before installation state is fully available.

------------------------------------------------------------------------

## 15. Implementation roadmap

The following are initial estimates for one developer, assuming the
existing agentic platform exposes usable APIs. Slack plan eligibility,
API changes, backend modifications, and security reviews may affect the
schedule.

  ------------------------------------------------------------------------
  Phase                             Estimated effort Deliverable
  --------------------- ---------------------------- ---------------------
  1\. Project                              2--3 days Slack app installed
  foundation                                         and receiving events

  2\. Agent integration                    3--4 days Slack conversations
                                                     connected to existing
                                                     agents

  3\. Commands and App                     2--3 days Discoverable
  Home                                               assistant with
                                                     commands and
                                                     shortcuts

  4\. On-demand                            3--4 days Summary, gap
  conversation                                       analysis, decisions,
  intelligence                                       action items

  5\. Automatic                            3--5 days Opt-in monitoring and
  monitoring                                         private notifications

  6\. Production                           3--4 days Security,
  readiness                                          reliability, testing,
                                                     deployment
  ------------------------------------------------------------------------

### Phase 1 --- Project foundation

-   Initialize Node.js and TypeScript.
-   Configure Bolt and the HTTP receiver.
-   Create the Slack app and manifest.
-   Configure OAuth and minimal bot scopes.
-   Implement signature verification and event acknowledgement.
-   Set up PostgreSQL and migrations.
-   Add health checks and structured logging.

**Deliverable:** Slack application is installed and reliably receives
events.

### Phase 2 --- Agent integration

-   Inspect existing agent APIs and session behavior.
-   Implement `AgentPlatformClient`.
-   Map Slack conversations to agent sessions.
-   Implement DMs and mentions.
-   Enable the native Agent experience.
-   Add welcome messages and suggested prompts.
-   Implement errors, timeouts, and response formatting.

**Deliverable:** Members can communicate with the existing agentic
platform from Slack.

### Phase 3 --- Commands and App Home

-   Implement `/org-ai`.
-   Add command routing.
-   Build App Home.
-   Add quick actions and interactive Block Kit components.
-   Add help and onboarding.

**Deliverable:** A discoverable organization assistant with multiple
entry points.

### Phase 4 --- On-demand conversation intelligence

-   Implement thread retrieval and pagination.
-   Normalize conversation messages.
-   Implement message shortcuts.
-   Integrate summary generation.
-   Integrate gap analysis.
-   Extract decisions and action items.
-   Deliver private results with source-message references.

**Deliverable:** Members can analyze accessible Slack conversations on
demand.

### Phase 5 --- Automatic monitoring

-   Implement monitoring configuration.
-   Subscribe to the necessary channel message events.
-   Track conversation activity and versions.
-   Implement PostgreSQL-backed debounce jobs.
-   Run automatic analysis.
-   Add notification preferences and deduplication.
-   Implement retries and monitoring controls.

**Deliverable:** Selected conversations can be monitored for unresolved
questions and gaps.

### Phase 6 --- Production readiness

-   Complete permission and privacy tests.
-   Handle rate limits and retries.
-   Test event replay and worker recovery.
-   Add audit logging.
-   Add admin configuration.
-   Deploy and monitor production workloads.

**Deliverable:** Production-ready Slack assistant.

------------------------------------------------------------------------

## 16. MVP scope

### First release --- must have

-   Native Slack Agent experience, subject to plan and API eligibility.
-   Traditional bot DMs and mentions.
-   Existing agentic backend integration.
-   Multi-turn sessions where supported.
-   `/org-ai` command.
-   App Home.
-   On-demand conversation summaries.
-   On-demand conversation gap analysis.
-   Message shortcuts.
-   Workspace and conversation access control.
-   PostgreSQL persistence.
-   Event deduplication and basic operational monitoring.

### Second release

-   Automatic conversation monitoring.
-   Decision extraction.
-   Action item extraction and tracking.
-   Configurable notification preferences.
-   Admin monitoring controls.
-   Advanced streaming and usage analytics.

Design the database and event architecture for automatic monitoring from
the beginning, but implement it after the core assistant and on-demand
analysis are stable.

------------------------------------------------------------------------

## 17. Open questions to resolve before coding

The following details must be confirmed by inspecting the existing
agentic platform and organization environment.

  -----------------------------------------------------------------------
  Question                            Options / investigation
  ----------------------------------- -----------------------------------
  Agent API interface                 REST, REST with SSE, SDK, or mixed

  Session model                       Persistent sessions, stateless
                                      requests, or memory without
                                      explicit sessions

  Service authentication              Existing service token, OAuth
                                      client credentials, or another
                                      mechanism

  Streaming                           Whether existing endpoints support
                                      SSE or another streaming protocol

  Identity mapping                    How Slack users map to internal
                                      organization users

  Monitoring authority                Channel-member opt-in, admin-only,
                                      or admin-approved channels with
                                      channel-level configuration

  Slack plan                          Whether the organization has access
                                      to the required Agent experience

  Retention                           Approved retention period for
                                      summaries, analysis, and audit
                                      records
  -----------------------------------------------------------------------

### Recommended defaults

Until confirmed: - Use the existing agent REST API through a typed
adapter. - Reuse existing session IDs if persistent sessions are
supported. - Do not create a parallel memory system. - Keep monitoring
disabled by default. - Require authorized configuration for each
monitored conversation. - Deliver analysis privately. - Do not persist
raw Slack transcripts by default.

------------------------------------------------------------------------

## 18. Official documentation

Verify current API methods, scopes, events, and plan availability
against Slack's documentation during implementation:

-   [Slack Bolt for JavaScript](https://docs.slack.dev/tools/bolt-js/)
-   [Bolt concepts](https://docs.slack.dev/tools/bolt-js/concepts/)
-   [Developing Slack
    agents](https://docs.slack.dev/ai/developing-agents/)
-   [Slack App Home](https://docs.slack.dev/surfaces/app-home/)
-   [Slack Events API](https://docs.slack.dev/apis/events-api/)
-   [Slack
    `conversations.replies`](https://docs.slack.dev/reference/methods/conversations.replies/)
-   [Slack
    `conversations.history`](https://docs.slack.dev/reference/methods/conversations.history/)
-   [Slack message
    shortcuts](https://docs.slack.dev/interactivity/implementing-shortcuts/)
-   [Slack API rate
    limits](https://docs.slack.dev/apis/web-api/rate-limits/)

------------------------------------------------------------------------

## 19. Recommended first engineering task

Before generating implementation code, inspect the existing agentic
platform and produce a reviewable integration assessment.

The assessment should identify:

1.  Repository structure and relevant modules.
2.  Existing agent execution endpoints.
3.  Authentication and authorization mechanisms.
4.  Session and memory behavior.
5.  Streaming support.
6.  Existing database models that can be reused.
7.  Required API additions, if any.
8.  A proposed Slack-to-agent request/response mapping.
9.  Risks, assumptions, and unresolved questions.

Do not modify the existing backend during this discovery step. Present
the findings and proposed integration contract for review first.

Once approved, implement the Slack gateway incrementally, starting with
the project foundation and a single end-to-end `/org-ai ask` flow.
