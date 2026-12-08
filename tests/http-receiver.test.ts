import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { HTTPReceiver } from '@slack/bolt';
import { parseEnv } from '../src/config/env';
import { createLogger } from '../src/infrastructure/logger/logger';
import { createSlackApp } from '../src/integrations/slack/slack-app';

const SIGNING_SECRET = 'test-signing-secret-123456';

function signSlackRequest(body: string, timestamp: number, secret = SIGNING_SECRET): string {
  const baseString = `v0:${timestamp}:${body}`;
  const hmac = crypto.createHmac('sha256', secret).update(baseString).digest('hex');
  return `v0=${hmac}`;
}

async function httpRequest(
  port: number,
  path: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
  } = {}
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port,
        path,
        method: options.method || 'GET',
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
        res.on('end', () => {
          resolve({
            status: res.statusCode || 0,
            body: Buffer.concat(chunks).toString('utf8'),
          });
        });
      }
    );

    req.on('error', reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

describe('Slack HTTP Receiver: health, readiness, signature verification, and events', () => {
  let server: http.Server;
  let port: number;
  const checkDb = vi.fn<() => Promise<boolean>>();

  beforeAll(async () => {
    checkDb.mockResolvedValue(true);
    const env = parseEnv({
      NODE_ENV: 'test',
      PORT: '0',
      LOG_LEVEL: 'silent',
      SLACK_SOCKET_MODE: 'false',
      SLACK_SIGNING_SECRET: SIGNING_SECRET,
      SLACK_BOT_TOKEN: 'xoxb-test-token',
    });

    const logger = createLogger('silent');
    const bundle = createSlackApp({
      env,
      logger,
      checkDb,
      authorize: async () => ({
        botToken: 'xoxb-test-token',
        botId: 'B_TEST',
        botUserId: 'U_BOT',
      }),
    });
    const receiver = bundle.receiver as HTTPReceiver;

    server = await receiver.start(0);
    port = (server.address() as AddressInfo).port;
  });

  afterAll(async () => {
    if (!server) return;
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
  });

  it('returns 200 on GET /health', async () => {
    const res = await httpRequest(port, '/health');
    expect(res.status).toBe(200);
    const json = JSON.parse(res.body);
    expect(json.status).toBe('ok');
    expect(json.service).toBe('matrix-slack-bot');
    expect(typeof json.uptime).toBe('number');
  });

  it('returns 200 on GET /ready when database is up', async () => {
    checkDb.mockResolvedValueOnce(true);
    const res = await httpRequest(port, '/ready');
    expect(res.status).toBe(200);
    const json = JSON.parse(res.body);
    expect(json.status).toBe('ready');
    expect(json.checks.database).toBe('up');
  });

  it('returns 503 on GET /ready when database is down', async () => {
    checkDb.mockResolvedValueOnce(false);
    const res = await httpRequest(port, '/ready');
    expect(res.status).toBe(503);
    const json = JSON.parse(res.body);
    expect(json.status).toBe('not_ready');
    expect(json.checks.database).toBe('down');
  });

  it('rejects /slack/events with invalid Slack signature', async () => {
    const body = JSON.stringify({ type: 'url_verification', challenge: 'abc' });
    const timestamp = Math.floor(Date.now() / 1000);

    const res = await httpRequest(port, '/slack/events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-slack-request-timestamp': String(timestamp),
        'x-slack-signature': 'v0=invalid-signature',
      },
      body,
    });

    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(res.status).toBeLessThan(500);
  });

  it('accepts signed url_verification challenge', async () => {
    const body = JSON.stringify({ type: 'url_verification', challenge: 'challenge-xyz' });
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = signSlackRequest(body, timestamp);

    const res = await httpRequest(port, '/slack/events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-slack-request-timestamp': String(timestamp),
        'x-slack-signature': signature,
      },
      body,
    });

    expect(res.status).toBe(200);
    expect(JSON.parse(res.body)).toEqual({ challenge: 'challenge-xyz' });
  });

  it('acknowledges signed app_mention event promptly', async () => {
    const body = JSON.stringify({
      type: 'event_callback',
      team_id: 'T123',
      event_id: 'Ev123',
      event: {
        type: 'app_mention',
        user: 'U123',
        text: '<@U_BOT> hello',
        channel: 'C123',
        ts: '1700000000.000100',
      },
    });
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = signSlackRequest(body, timestamp);

    const res = await httpRequest(port, '/slack/events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-slack-request-timestamp': String(timestamp),
        'x-slack-signature': signature,
      },
      body,
    });

    expect(res.status).toBe(200);
  });

  it('handles invalid JSON payload safely without crashing', async () => {
    const body = '{invalid-json';
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = signSlackRequest(body, timestamp);

    const res = await httpRequest(port, '/slack/events', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-slack-request-timestamp': String(timestamp),
        'x-slack-signature': signature,
      },
      body,
    });

    expect(res.status).toBe(400);
  });
});
