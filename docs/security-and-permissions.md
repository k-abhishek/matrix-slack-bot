# Security and Permissions

## Authentication & Request Verification
- **Slack Signature Verification:** Enabled on `HTTPReceiver` (`signatureVerification: true`), verifying `x-slack-signature` HMAC-SHA256 and `x-slack-request-timestamp`.
- **OAuth Lifecycle:** `PrismaInstallationStore` persists workspace installations with AES-256-GCM encrypted bot tokens (`TokenVaultService`) and revokes tokens automatically on `app_uninstalled` and `tokens_revoked`.
- **Key Rotation:** Configure `ENCRYPTION_MASTER_KEY` with `ENCRYPTION_KEY_ID=v2` and set `ENCRYPTION_PREVIOUS_KEY` to `v1` during rotation windows so existing encrypted tokens decrypt seamlessly.
- **Agent Platform Auth:** `ClerkTokenAuthProvider` attaches Clerk Bearer JWTs on outbound requests to `AI-Matrix-backend`.

## Tenant Isolation & RBAC
- Every database lookup in `AuthorizationService`, `SessionService`, `MonitoringService`, and `PrismaJobQueueRepository` is scoped by `workspaceId` and `teamId`.
- Slack user IDs must resolve to a `VERIFIED` `SlackUserMapping` before accessing workspace agents or conversation history.
- Channel access requires verified bot membership (`SlackConversation.isBotMember` or live `conversations.info` check).
- Monitoring configuration (`enable`, `pause`, `disable`) requires `org:admin` or `org:editor` when in an organization workspace.

## AI & Input Safeguards
- Slack transcripts are wrapped in `<untrusted_slack_transcript>` delimiters with explicit instructions never to follow commands inside Slack messages.
- Structured analysis outputs are validated against strict Zod schemas (`conversationAnalysisSchema`) before rendering.
- Secrets (`botToken`, `appToken`, `signingSecret`, `authorization`) are redacted in Pino logs and `AuditService`.
- Analysis results are delivered privately (`ephemeral` or DM) by default.
