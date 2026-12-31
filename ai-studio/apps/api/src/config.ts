import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

/** 包根目录：开发时是 apps/api/src/..，构建后是 apps/api/dist/.. —— 两者都指向 apps/api */
export const PKG_ROOT = path.resolve(__dirname, '..');

const envFile = path.join(PKG_ROOT, '.env');
if (fs.existsSync(envFile)) {
  // Node >= 20.6 内置，无需 dotenv 依赖
  process.loadEnvFile(envFile);
}

const envSchema = z.object({
  NODE_ENV: z.string().default('development'),
  PORT: z.coerce.number().int().positive().default(3210),
  HOST: z.string().default('127.0.0.1'),
  CORS_ORIGINS: z.string().default('http://127.0.0.1:5180,http://localhost:5180'),

  PGLITE_DATA_DIR: z.string().default('.data/pg'),
  DATABASE_URL: z.string().optional(),

  APP_SECRET: z.string().min(16).default('dev-only-insecure-secret-change-me'),
  CREDENTIAL_KEY: z.string().length(64).default('0'.repeat(64)),

  STORAGE_DIR: z.string().default('storage'),
  PUBLIC_BASE_URL: z.string().default('http://127.0.0.1:3210'),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('[config] 环境变量校验失败：');
  console.error(parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`).join('\n'));
  process.exit(1);
}
const env = parsed.data;

/** 相对路径统一解析到包根目录下，避免因启动目录不同而产生两套数据 */
const resolveFromRoot = (p: string) => (path.isAbsolute(p) ? p : path.join(PKG_ROOT, p));

export const config = {
  nodeEnv: env.NODE_ENV,
  isProd: env.NODE_ENV === 'production',
  port: env.PORT,
  host: env.HOST,
  corsOrigins: env.CORS_ORIGINS.split(',').map((s) => s.trim()).filter(Boolean),

  /** 有 DATABASE_URL 就走真实 PostgreSQL，否则用 PGlite 嵌入式 Postgres */
  databaseUrl: env.DATABASE_URL,
  pgliteDataDir: resolveFromRoot(env.PGLITE_DATA_DIR),

  appSecret: env.APP_SECRET,
  credentialKey: Buffer.from(env.CREDENTIAL_KEY, 'hex'),

  storageDir: resolveFromRoot(env.STORAGE_DIR),
  publicBaseUrl: env.PUBLIC_BASE_URL.replace(/\/+$/, ''),
  pkgRoot: PKG_ROOT,
} as const;

export type AppConfig = typeof config;
