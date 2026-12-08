# Slack AI Assistant — Phase-by-Phase Coding Prompts

Use these prompts sequentially in Antigravity, Claude Code, Cursor, or another repository-aware coding agent. Run each phase in the same project context. Do not ask the coding agent to implement all phases in one pass.

## Global instructions — include in every phase

Act as a Principal Engineer working in my existing repository.

The approved architecture is in `architecture.md`. Read it before making changes and treat it as the implementation baseline.

Existing platform:
- Fastify backend
- Vite + React frontend
- PostgreSQL + Prisma
- MongoDB + LangGraph checkpointing
- Qdrant
- Existing agent, skill, knowledge-base, authentication, workspace and RBAC systems

Non-negotiable constraints:
1. Reuse existing platform APIs and infrastructure.
2. Do not duplicate LangGraph, agent orchestration, memory, RAG, Qdrant access, workspace management, user management, or RBAC.
3. Reuse Prisma conventions. Do not introduce Drizzle or another ORM.
4. Do not introduce Redis or BullMQ.
5. Use PostgreSQL-backed jobs with safe row locking when jobs are implemented.
6. Keep monitoring disabled by default and defer it to Phase 5.
7. Restrict conversation access to bot-invited conversations and enforce user/organization authorization.
8. Treat Slack content as untrusted input.
9. Do not guess existing API contracts, database models, Slack scopes, event names, or Agent API methods. Inspect and verify them.
10. Keep domain services independent of Bolt payload types.
11. Follow existing repository conventions for package management, formatting, testing, logging and deployment.
12. Avoid unrelated refactors and breaking changes.

At the end of the phase:
- List all created and modified files.
- Explain architectural decisions.
- Run relevant type checks, linting and tests.
- Report test results honestly.
- List unresolved issues and assumptions.
- Update implementation documentation.
- Stop and wait for review; do not silently start the next phase.

---

# Phase 0 — Repository discovery and integration contract

Read `architecture.md` and inspect the existing repository thoroughly.

Do not modify application code, schemas, migrations, dependencies, or configuration in this phase.

Inspect:
- Root structure and package manager/workspaces.
- Fastify bootstrap, plugins, routes and service conventions.
- Prisma schema, generated client setup, migrations and tenant relations.
- Clerk organization context, authentication, user identity and RBAC.
- Agent creation and execution APIs.
- LangGraph graphs, invocation contracts, session/thread IDs and MongoDB checkpointing.
- Context-window or summarization services.
- Existing streaming support (SSE, WebSocket, or other).
- Existing logging, tracing, error handling, validation and test setup.
- Existing frontend integration/settings pages.
- Deployment and environment configuration.

Produce `docs/slack-integration-assessment.md` containing:
1. Existing architecture map with actual file paths.
2. Reusable services and models.
3. Actual agent execution and session API contracts.
4. Authentication and service-to-service authorization design.
5. Slack-user-to-platform-user mapping proposal.
6. Existing Prisma models that can be reused and new persistence needs.
7. Actual Slack service boundary and deployment recommendation.
8. Proposed typed AgentPlatformClient interface mapped to real endpoints.
9. Streaming capability and limitations.
10. Risks, unknowns and decisions requiring approval.
11. A phase-by-phase implementation plan adjusted to repository findings.

Verify current Slack documentation for Native Agent eligibility and API requirements. Clearly distinguish verified facts from items that require workspace testing.

Acceptance:
- No application code or database changes.
- Assessment cites actual repository paths and symbols.
- No invented API endpoints or model fields.
- End with a concise list of decisions needed before Phase 1.

Stop after presenting the assessment.

---

# Phase 1 — Slack service foundation

Prerequisite: Phase 0 assessment reviewed and approved.

Implement only the Slack integration foundation.

Tasks:
1. Create the Slack service/package at the approved repository location.
2. Use Node.js, TypeScript and `@slack/bolt`.
3. Follow the existing package manager and TypeScript conventions.
4. Add separate API and worker process entry points, but do not implement monitoring jobs yet.
5. Configure environment parsing and validation.
6. Add a development Socket Mode setup if supported by the selected app configuration.
7. Add the production HTTP receiver path with Slack signature verification.
8. Use Bolt's supported receiver; do not add a second HTTP server without a documented need.
9. Add `/health` and readiness behavior appropriate to the deployment.
10. Add structured logging, correlation IDs, graceful shutdown and safe error handling.
11. Create a minimal Slack app manifest using only verified minimum scopes/events for the foundation.
12. Add `.env.example` with names and descriptions, never real credentials.
13. Add startup/configuration documentation.

Do not implement agent calls, channel history analysis, monitoring, or broad permissions yet.

Tests:
- Environment validation.
- Startup and shutdown.
- Signature verification.
- Invalid payload handling.
- Health/readiness.
- Basic Bolt listener acknowledgement.

Acceptance:
- Development app can connect and receive a test event.
- HTTP receiver verifies Slack signatures.
- Acknowledgements are prompt.
- No secrets are committed or logged.
- Existing backend remains unchanged unless a specific approved integration requirement exists.

Stop and report.

---

# Phase 2 — Agent platform integration and first end-to-end flow

Prerequisite: Phase 1 accepted and actual backend contracts documented in Phase 0.

Implement the typed adapter to the existing Fastify backend.

Tasks:
1. Implement `AgentPlatformClient` using actual existing endpoint contracts.
2. Implement service-to-service authentication using the existing approved mechanism.
3. Add request/response schemas and runtime validation.
4. Add timeouts, safe retry rules, correlation IDs and structured errors.
5. Implement Slack installation/workspace resolution.
6. Implement Slack user mapping to platform identity, respecting the existing Clerk organization and RBAC model.
7. Implement Slack-to-existing-agent-session mapping using Prisma conventions and approved persistence ownership.
8. Reuse existing LangGraph session/checkpoint behavior; do not add a second memory implementation.
9. Implement bot DMs.
10. Implement channel mentions in channels where the bot is a member.
11. Ignore bot-generated messages and prevent loops.
12. Acknowledge Slack events immediately, then execute agent work asynchronously where necessary.
13. Send a processing indicator/message and update or reply in the appropriate Slack thread.
14. Handle backend failures and expired/unavailable sessions gracefully.

Security:
- Verify active installation.
- Resolve the platform workspace.
- Enforce user and operation authorization.
- Never trust a Slack workspace/user ID without mapping and validation.
- Do not allow cross-tenant session lookup.

Tests:
- Adapter contract tests.
- Identity and workspace mapping.
- Session create/continue behavior.
- DM and mention routing.
- Bot self-message filtering.
- Unauthorized and cross-tenant access.
- Timeout and backend failure handling.

Acceptance:
A user can DM the Slack app and mention it in an authorized channel, receive an answer from an existing platform agent, and continue the same session where supported.

Do not implement conversation analysis or automatic monitoring yet.

Stop and report.

---

# Phase 3 — Commands, shortcuts, App Home and Native Agent

Prerequisite: Phase 2 accepted.

## A. Slash command

Implement one root command: `/org-ai`.

Subcommands:
- `ask <question>`
- `summarize`
- `gaps`
- `decisions`
- `actions`
- `help`

For analysis subcommands, route to the relevant use case only when that use case is available. Do not fabricate placeholder analysis.

Acknowledge commands promptly. Validate arguments, handle empty input, and return useful errors.

## B. Message shortcuts and interactions

Implement shortcuts for:
- Summarize conversation.
- Find conversation gaps.
- Extract decisions.
- Extract action items.

Resolve selected message and thread, paginate history where required, and enforce bot membership and requester authorization. Deliver results privately by default.

## C. App Home

Implement an App Home view with:
- Welcome and help.
- Quick actions.
- Connected workspace information.
- Available agents from the existing backend, if supported.
- Authorized user preferences.
- Monitoring status only as a disabled/not-yet-available capability until Phase 5.

Use Block Kit and handle interactive actions safely.

## D. Native Slack Agent

Investigate current Slack Native Agent documentation and workspace eligibility. Implement only the APIs, scopes, events and methods verified for the target workspace and current Slack platform.

Do not use deprecated legacy assistant surfaces. Keep the traditional bot functional if Native Agent is unavailable.

Tests:
- Slash command routing and acknowledgement.
- Shortcut payload handling and authorization.
- App Home publishing and interactions.
- Native Agent adapter/event tests if implemented.
- Fallback behavior if Native Agent is not eligible.

Acceptance:
All supported Slack interaction surfaces work without duplicating agent logic. Document any Native Agent limitation or dependency.

Stop and report.

---

# Phase 4 — On-demand conversation intelligence

Prerequisite: Phase 3 accepted.

Implement on-demand conversation analysis only. Automatic monitoring remains out of scope.

Operations:
1. Summary.
2. Gap/unanswered-question analysis.
3. Decision extraction.
4. Action-item extraction.

Tasks:
- Implement authorized conversation/thread retrieval.
- Handle Slack history pagination and rate limits.
- Retrieve only conversations where the bot is a member.
- Normalize messages into a stable domain type independent of Slack payloads.
- Preserve message timestamps, user references, thread references and permalinks where available.
- Call existing agentic platform APIs through the adapter.
- Add or extend backend analysis capabilities only if repository inspection proves they are missing and approval is obtained.
- Validate structured results before rendering.
- Include evidence/source references for decisions, gaps and action items.
- Distinguish explicit evidence from inference.
- Never invent owners, deadlines, decisions or unresolved questions.
- Deliver analysis privately by default.
- Add Block Kit formatting that respects Slack payload limits.

Expected result types should include:
- Summary and key points.
- Unanswered questions and why they remain unresolved.
- Decisions with supporting message references.
- Action items with owner/due date only when supported by evidence; otherwise mark unclear.

Tests:
- Pagination and normalization.
- Empty and large threads.
- Private channel access denial.
- Structured output validation.
- Missing/ambiguous evidence.
- Source references and permalink formatting.
- Private delivery behavior.
- Rate limits and backend errors.

Acceptance:
Users can invoke analysis on demand from supported commands/shortcuts and receive traceable, evidence-grounded results.

Stop and report.

---

# Phase 5 — Opt-in automatic monitoring and PostgreSQL worker

Prerequisite: Phase 4 accepted.

Implement automatic monitoring as a separate, opt-in capability.

Requirements:
- Monitoring disabled by default.
- Only explicitly selected conversations where the bot is a member.
- Authorized configuration by workspace/channel policy.
- Configurable inactivity debounce; use five minutes as the initial default, not a hard-coded constant.
- PostgreSQL-backed durable jobs.
- No Redis or BullMQ.

Tasks:
1. Implement monitoring configuration and authorization.
2. Track conversation activity and monotonically increasing conversation versions.
3. Schedule/reschedule due work when messages arrive.
4. Claim jobs safely using PostgreSQL transactions and `FOR UPDATE SKIP LOCKED`.
5. Use unique idempotency keys for conversation/version/analysis type.
6. Supersede stale pending work when new messages arrive.
7. Re-fetch latest accessible conversation context before analysis.
8. Re-check monitoring configuration, bot membership and authorization before execution and before notification.
9. Run approved analysis through the existing agentic platform.
10. Suppress unchanged gaps and low-value/repetitive notifications.
11. Deliver private notifications to authorized recipients by default.
12. Track attempts, failures, lock state and delivery status.
13. Add retry/backoff and worker graceful shutdown/recovery.
14. Add authorized pause/disable controls.
15. Add retention and deletion handling for monitoring state and analysis.

Tests:
- Debounce behavior.
- New message invalidates old work.
- Concurrent worker claims.
- Duplicate job/event handling.
- Worker crash/recovery.
- Monitoring disabled while job pending.
- Authorization changes before delivery.
- Duplicate notification suppression.
- Slack rate limits and retry behavior.

Acceptance:
Only opted-in, bot-invited conversations are monitored. Jobs are durable and idempotent, and stale or unauthorized results are never delivered.

Stop and report.

---

# Phase 6 — Production readiness and deployment

Prerequisite: Phases 1–5 accepted, or explicitly scope Phase 6 to Release 1 if monitoring is not yet shipping.

Complete production hardening.

Security:
- Slack OAuth install, callback, state validation and uninstall/revocation lifecycle.
- Persistent installation store.
- Token encryption at rest and key rotation plan.
- Request signature verification.
- Service-to-service authentication.
- Tenant isolation and RBAC.
- Secret redaction.
- Prompt-injection and untrusted-input safeguards.
- Audit logging for sensitive operations.
- Retention/deletion policy.

Reliability:
- Event deduplication and replay tests.
- Slack rate-limit handling.
- Retry classification and backoff.
- Worker recovery and job lease handling.
- Idempotent Slack delivery strategy.
- Database connection and migration safety.
- Graceful shutdown.
- Health/readiness endpoints.
- Monitoring, metrics and alerting.

Deployment:
- API and worker Docker/runtime configuration.
- Separate process commands.
- Environment/secrets documentation.
- Database migration runbook.
- Rollback plan.
- Development, staging and production setup.
- Operational troubleshooting guide.

Testing:
- Full integration and end-to-end tests.
- Unauthorized access and tenant-isolation tests.
- OAuth lifecycle tests.
- Token leakage checks.
- Event duplication and rate-limit tests.
- Worker restart and stale-job tests.
- Load tests appropriate to expected initial usage.

Documentation:
- `README.md`
- `docs/deployment.md`
- `docs/security-and-permissions.md`
- `docs/operations.md`
- `docs/slack-app-setup.md`

Acceptance:
A reviewer can install, configure, deploy, operate, monitor and safely uninstall the Slack integration using the documented procedures.

Stop and provide a final implementation report with known limitations and follow-up recommendations.
