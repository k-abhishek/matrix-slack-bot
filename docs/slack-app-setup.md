# Slack App Setup Guide

## 1. Create the Slack App
1. Go to [api.slack.com/apps](https://api.slack.com/apps) and click **Create New App → From a manifest**.
2. Select your target workspace and paste the contents of `manifest.json`.

## 2. Local Development (Socket Mode)
1. In **Basic Information → App-Level Tokens**, generate a token with the `connections:write` scope (`SLACK_APP_TOKEN=xapp-...`).
2. In **OAuth & Permissions**, install the app to your workspace and copy the **Bot User OAuth Token** (`SLACK_BOT_TOKEN=xoxb-...`).
3. Set `SLACK_SOCKET_MODE=true` in `.env` and start `npm run dev`.

## 3. Production (HTTP Receiver & OAuth)
1. Disable Socket Mode in the Slack App settings and set your Request URLs to `https://<your-domain>/slack/events` (Events, Interactivity, and Slash Commands).
2. Set `SLACK_SOCKET_MODE=false`, `SLACK_SIGNING_SECRET`, `SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, and `ENCRYPTION_MASTER_KEY`.
3. Optionally enable Native Slack Agent (`NATIVE_AGENT_ENABLED=true`) only after confirming your workspace plan supports `agent_view` and `assistant:write`.
