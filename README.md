# Matrix Slack Bot

Slack AI Assistant gateway and worker for the Matrix agentic platform.

## Documentation
- [Phase 0 Integration Assessment](docs/slack-integration-assessment.md)
- [Slack App Setup](docs/slack-app-setup.md)
- [Deployment Guide](docs/deployment.md)
- [Security & Permissions](docs/security-and-permissions.md)
- [Operations & Troubleshooting](docs/operations.md)

## Quick Start

1. Copy `.env.example` to `.env` and configure `DATABASE_URL`, Slack tokens, and `AGENT_PLATFORM_BASE_URL`.
2. Install dependencies and generate the Prisma client:
   ```bash
   npm install
   ```
3. Run database migrations:
   ```bash
   npm run prisma:migrate
   ```
4. Start the API and worker processes:
   ```bash
   npm run dev
   npm run dev:worker
   ```

## Verification & Checks
- Type check: `npm run typecheck`
- Build: `npm run build`
- Tests: `npm test`
