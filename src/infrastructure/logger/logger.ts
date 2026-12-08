import pino, { Logger } from 'pino';
import crypto from 'crypto';

const REDACT_PATHS = [
  'botToken',
  'appToken',
  'signingSecret',
  'token',
  'authorization',
  'headers.authorization',
  'headers["x-slack-signature"]',
  '*.botToken',
  '*.token',
  '*.secret',
  '*.password',
  '*.apiKey',
];

export function createLogger(level: string = process.env.LOG_LEVEL || 'info'): Logger {
  return pino({
    level,
    redact: {
      paths: REDACT_PATHS,
      censor: '[REDACTED]',
    },
    base: {
      service: 'matrix-slack-bot',
    },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}

export const logger = createLogger();

export function createCorrelationId(): string {
  return crypto.randomUUID();
}

export function withCorrelation(log: Logger, correlationId?: string): Logger {
  return log.child({ correlationId: correlationId || createCorrelationId() });
}
