import { describe, it, expect } from 'vitest';
import { parseEnv } from '../src/config/env';

describe('Environment validation', () => {
  it('accepts valid Socket Mode configuration in development', () => {
    const env = parseEnv({
      NODE_ENV: 'development',
      PORT: '3100',
      SLACK_SOCKET_MODE: 'true',
      SLACK_APP_TOKEN: 'xapp-1-test-token',
      SLACK_BOT_TOKEN: 'xoxb-test-token',
      DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/db?schema=slack',
    });

    expect(env.SLACK_SOCKET_MODE).toBe(true);
    expect(env.MONITORING_ENABLED).toBe(false);
    expect(env.PORT).toBe(3100);
  });

  it('rejects Socket Mode without xapp- app token', () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'development',
        SLACK_SOCKET_MODE: 'true',
        SLACK_APP_TOKEN: 'invalid-token',
        SLACK_BOT_TOKEN: 'xoxb-test-token',
        DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/db?schema=slack',
      })
    ).toThrow(/SLACK_APP_TOKEN/);
  });

  it('accepts valid HTTP Receiver configuration in production', () => {
    const env = parseEnv({
      NODE_ENV: 'production',
      SLACK_SOCKET_MODE: 'false',
      SLACK_SIGNING_SECRET: 'test-signing-secret',
      SLACK_BOT_TOKEN: 'xoxb-test-token',
      DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/db?schema=slack',
    });

    expect(env.SLACK_SOCKET_MODE).toBe(false);
    expect(env.SLACK_SIGNING_SECRET).toBe('test-signing-secret');
  });

  it('rejects HTTP Receiver mode without signing secret', () => {
    expect(() =>
      parseEnv({
        NODE_ENV: 'production',
        SLACK_SOCKET_MODE: 'false',
        SLACK_BOT_TOKEN: 'xoxb-test-token',
        DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/db?schema=slack',
      })
    ).toThrow(/SLACK_SIGNING_SECRET/);
  });

  it('allows minimal configuration in test environment', () => {
    const env = parseEnv({
      NODE_ENV: 'test',
    });

    expect(env.NODE_ENV).toBe('test');
    expect(env.MONITORING_ENABLED).toBe(false);
  });
});
