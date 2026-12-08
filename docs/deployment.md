# Deployment Guide

## Process Architecture
`matrix-slack-bot` runs two separate Node.js processes from the same codebase:
1. **API Server (`node dist/server.js`):** Serves Bolt HTTP Receiver (`/slack/events`, `/slack/commands`, `/slack/interactions`, OAuth routes) plus `/health`, `/ready`, and `/metrics`.
2. **Background Worker (`node dist/worker.js`):** Claims PostgreSQL-backed monitoring jobs using `SELECT ... FOR UPDATE SKIP LOCKED` when `MONITORING_ENABLED=true`.

## Environments

### Development
- `NODE_ENV=development`
- `SLACK_SOCKET_MODE=true` (requires `SLACK_APP_TOKEN=xapp-...` and `SLACK_BOT_TOKEN=xoxb-...`)
- `DATABASE_URL=postgresql://postgres:postgrespassword@localhost:5432/website_crawler?schema=slack`
- Run `npm run dev` and `npm run dev:worker`.

### Staging / Production
- `NODE_ENV=production`
- `SLACK_SOCKET_MODE=false`
- `SLACK_SIGNING_SECRET=<secret>`
- `ENCRYPTION_MASTER_KEY=<64-char-hex-or-32-byte-base64>`
- `SLACK_CLIENT_ID` & `SLACK_CLIENT_SECRET` (for OAuth multi-workspace install)
- `AGENT_PLATFORM_BASE_URL=https://<backend-host>/api`

## Database Migration Runbook
1. Ensure PostgreSQL is reachable and `?schema=slack` is set in `DATABASE_URL`.
2. Create the `slack` schema if it does not exist:
   ```sql
   CREATE SCHEMA IF NOT EXISTS slack;
   ```
3. Apply migrations before rolling out new containers:
   ```bash
   npx prisma migrate deploy
   ```

## Docker Deployment
```bash
docker compose up -d --build
```

## Rollback Plan
1. Roll back API and worker containers to the previous image tag.
2. If a schema migration is incompatible with the previous release, restore from the pre-deployment PostgreSQL snapshot or revert the additive migration safely.
3. Verify `/health` returns `200` and `/ready` returns `200 { status: "ready" }`.
