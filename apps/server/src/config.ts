import { resolve } from 'node:path';
import { z } from 'zod';

import type { DidadiStore } from './store/types.js';

const EnvSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  HOST: z.string().default('0.0.0.0'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().optional(),
  DIDADI_DATA_DIR: z.string().default('./data'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
  MAX_BODY_SIZE: z.coerce.number().int().positive().default(1048576),
  AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
  AUTH_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().positive().default(60000),
  ENABLE_RATE_LIMIT: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .default(true)
    .transform((val) => (typeof val === 'boolean' ? val : val === 'true')),
});

export type ServerConfig = {
  port: number;
  host: string;
  nodeEnv: 'development' | 'test' | 'production';
  databaseUrl?: string;
  store?: DidadiStore;
  dataDir: string;
  corsOrigin: string;
  maxBodySize?: number;
  authRateLimitMax?: number;
  authRateLimitWindowMs?: number;
  enableRateLimit?: boolean;
};

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const parsed = EnvSchema.parse(env);
  return {
    port: parsed.PORT,
    host: parsed.HOST,
    nodeEnv: parsed.NODE_ENV,
    databaseUrl: parsed.DATABASE_URL,
    dataDir: resolve(parsed.DIDADI_DATA_DIR),
    corsOrigin: parsed.CORS_ORIGIN,
    maxBodySize: parsed.MAX_BODY_SIZE,
    authRateLimitMax: parsed.AUTH_RATE_LIMIT_MAX,
    authRateLimitWindowMs: parsed.AUTH_RATE_LIMIT_WINDOW_MS,
    enableRateLimit: parsed.ENABLE_RATE_LIMIT,
  };
}
