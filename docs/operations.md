# Operations & Troubleshooting Guide

## Health, Readiness, and Metrics
- `GET /health` — Liveness probe (`200 { status: "ok", uptime, timestamp }`).
- `GET /ready` — Readiness probe (`200 { status: "ready", checks: { database: "up" } }` or `503` if PostgreSQL is unreachable).
- `GET /metrics` — Operational counters (`events_received`, `events_deduplicated`, etc.).

## Worker Recovery & Job Leases
- Pending jobs are claimed transactionally with `SELECT ... FOR UPDATE SKIP LOCKED`.
- If a worker crashes mid-job, `WorkerRunner` automatically recovers `PROCESSING` jobs whose `lockedAt` exceeds `WORKER_LEASE_TIMEOUT_MS` (default `120000` ms) back to `PENDING`.
- Retryable errors (HTTP `429` or `5xx`) use exponential backoff up to `maxAttempts` (`3`).

## Retention & Cleanup
- `MonitoringService.purgeExpiredData(MONITORING_RETENTION_DAYS)` deletes expired `ConversationAnalysis` and `SlackEventReceipt` rows older than the configured retention window (default `30` days).

## Troubleshooting
- **503 on `/ready`:** Verify `DATABASE_URL` includes `?schema=slack` and PostgreSQL is accepting connections.
- **401/403 from Agent Platform:** Verify `AGENT_PLATFORM_CLERK_TOKEN` is valid and `AGENT_PLATFORM_BASE_URL` points to `AI-Matrix-backend/api`.
- **Slack Rate Limits (`429`):** `SlackHistoryReader` automatically backs off using `Retry-After`; if persistent, reduce `maxMessages` or increase `MONITORING_DEFAULT_DEBOUNCE_SECONDS`.
