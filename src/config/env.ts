import dotenv from 'dotenv';
import { z } from 'zod';

dotenv.config();

const booleanString = z
  .union([z.boolean(), z.string()])
  .transform((val) => {
    if (typeof val === 'boolean') return val;
    return val.toLowerCase() === 'true' || val === '1';
  });

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    PORT: z.coerce.number().int().min(0).max(65535).default(3100),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),

    // Slack receiver mode: socket (recommended for local dev) or http (production)
    SLACK_SOCKET_MODE: booleanString.default(false),
    SLACK_SIGNING_SECRET: z.string().optional().default(''),
    SLACK_BOT_TOKEN: z.string().optional().default(''),
    SLACK_APP_TOKEN: z.string().optional().default(''),
    SLACK_CLIENT_ID: z.string().optional().default(''),
    SLACK_CLIENT_SECRET: z.string().optional().default(''),
    SLACK_STATE_SECRET: z.string().optional().default(''),
    SLACK_REDIRECT_URI: z.string().optional().default(''),

    // Encryption at rest (AES-256-GCM)
    ENCRYPTION_MASTER_KEY: z.string().optional().default(''),
    ENCRYPTION_KEY_ID: z.string().default('v1'),
    ENCRYPTION_PREVIOUS_KEY: z.string().optional().default(''),

    // Database (PostgreSQL with dedicated ?schema=slack)
    DATABASE_URL: z
      .string()
      .min(1, 'DATABASE_URL is required')
      .default(
        process.env.NODE_ENV === 'test'
          ? 'postgresql://postgres:postgres@localhost:5432/website_crawler?schema=slack'
          : ''
      ),

    // Worker & monitoring settings (monitoring disabled by default)
    WORKER_POLL_INTERVAL_MS: z.coerce.number().int().min(500).default(5000),
    WORKER_LEASE_TIMEOUT_MS: z.coerce.number().int().min(5000).default(120000),
    MONITORING_ENABLED: booleanString.default(false),
    MONITORING_DEFAULT_DEBOUNCE_SECONDS: z.coerce.number().int().min(10).default(300),
    MONITORING_RETENTION_DAYS: z.coerce.number().int().min(1).default(30),
    NATIVE_AGENT_ENABLED: booleanString.default(false),

    // Existing Matrix Agentic Platform API
    AGENT_PLATFORM_BASE_URL: z.string().url().default('http://localhost:4000/api'),
    AGENT_PLATFORM_TIMEOUT_MS: z.coerce.number().int().min(1000).max(300000).default(60000),
    AGENT_PLATFORM_CLERK_TOKEN: z.string().optional().default(''),
    CLERK_SECRET_KEY: z.string().optional().default(''),
  })
  .superRefine((data, ctx) => {
    if (data.NODE_ENV === 'test') {
      return;
    }

    if (!data.DATABASE_URL) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['DATABASE_URL'],
        message: 'DATABASE_URL is required outside test mode',
      });
    }

    if (data.SLACK_SOCKET_MODE) {
      if (!data.SLACK_APP_TOKEN || !data.SLACK_APP_TOKEN.startsWith('xapp-')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['SLACK_APP_TOKEN'],
          message: 'SLACK_APP_TOKEN (xapp-...) is required when SLACK_SOCKET_MODE=true',
        });
      }
      if (!data.SLACK_BOT_TOKEN || !data.SLACK_BOT_TOKEN.startsWith('xoxb-')) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['SLACK_BOT_TOKEN'],
          message: 'SLACK_BOT_TOKEN (xoxb-...) is required when SLACK_SOCKET_MODE=true',
        });
      }
    } else {
      if (!data.SLACK_SIGNING_SECRET) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['SLACK_SIGNING_SECRET'],
          message: 'SLACK_SIGNING_SECRET is required in HTTP receiver mode',
        });
      }
      if (!data.SLACK_BOT_TOKEN && (!data.SLACK_CLIENT_ID || !data.SLACK_CLIENT_SECRET)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['SLACK_BOT_TOKEN'],
          message: 'Either SLACK_BOT_TOKEN or SLACK_CLIENT_ID + SLACK_CLIENT_SECRET is required',
        });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

export function parseEnv(raw: NodeJS.ProcessEnv = process.env): Env {
  return envSchema.parse(raw);
}

let cachedEnv: Env | null = null;

export function getEnv(): Env {
  if (!cachedEnv) {
    try {
      cachedEnv = parseEnv(process.env);
    } catch (error) {
      if (error instanceof z.ZodError) {
        const details = error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n');
        console.error(`[CONFIG ERROR] Invalid environment configuration:\n${details}`);
      } else {
        console.error('[CONFIG ERROR] Failed to parse environment variables:', error);
      }
      process.exit(1);
    }
  }
  return cachedEnv;
}
