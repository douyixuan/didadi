import { resolve } from 'node:path';
import { z } from 'zod';

const EnvSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  HOST: z.string().default('0.0.0.0'),
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  DATABASE_URL: z.string().optional(),
  DIDADI_DATA_DIR: z.string().default('./data'),
  CORS_ORIGIN: z.string().default('http://localhost:5173'),
});

export type ServerConfig = {
  port: number;
  host: string;
  nodeEnv: 'development' | 'test' | 'production';
  databaseUrl?: string;
  dataDir: string;
  corsOrigin: string;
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
  };
}
