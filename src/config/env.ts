import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

const envSchema = z.object({
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  LOG_LEVEL: z.enum(['debug', 'info', 'warn', 'error']).default('info'),
  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
  SALESFORCE_BASE_URL: z.string().url('SALESFORCE_BASE_URL must be a valid URL'),
  SALESFORCE_INTEGRATION_USER_ID: z.string().min(1).default('sf-integration-user-001'),
  SALESFORCE_API_TOKEN: z.string().min(1).default('dev-sf-token'),
  SALESFORCE_WEBHOOK_SECRET: z.string().min(8, 'SALESFORCE_WEBHOOK_SECRET must be at least 8 chars'),
  SALESFORCE_RATE_LIMIT_RPS: z.coerce.number().int().min(1).max(100).default(100),
  INTERNAL_API_KEY: z.string().min(8, 'INTERNAL_API_KEY must be at least 8 chars'),
  OUTBOUND_WORKER_POLL_MS: z.coerce.number().int().positive().default(250),
  OUTBOUND_WORKER_BATCH_SIZE: z.coerce.number().int().min(1).max(100).default(25),
  OUTBOUND_JOB_LEASE_MS: z.coerce.number().int().min(1000).default(30000),
  OUTBOUND_JOB_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(50).default(12),
  DEFERRED_INBOUND_POLL_MS: z.coerce.number().int().positive().default(1000),
  DEFERRED_INBOUND_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(3),
  RECONCILIATION_INTERVAL_MS: z.coerce.number().int().positive().default(60000),
  CIRCUIT_BREAKER_FAILURE_THRESHOLD: z.coerce.number().int().min(1).default(5),
  CIRCUIT_BREAKER_RESET_TIMEOUT_MS: z.coerce.number().int().min(500).default(15000),
  MOCK_SALESFORCE_PORT: z.coerce.number().int().positive().default(4001),
  MOCK_SALESFORCE_TARGET_WEBHOOK_URL: z
    .string()
    .url()
    .default('http://localhost:3000/api/v1/webhooks/salesforce'),
});

export type AppEnv = z.infer<typeof envSchema>;

function loadDotEnvIfPresent(): void {
  const envPath = resolve(process.cwd(), '.env');
  if (existsSync(envPath) && typeof process.loadEnvFile === 'function') {
    process.loadEnvFile(envPath);
  }
}

export function loadEnv(overrides?: Partial<Record<keyof AppEnv, string>>): AppEnv {
  loadDotEnvIfPresent();
  const merged = {
    ...process.env,
    ...overrides,
  };
  const parsed = envSchema.safeParse(merged);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join('.')}: ${issue.message}`)
      .join('; ');
    throw new Error(`Invalid environment configuration: ${details}`);
  }
  return parsed.data;
}
