/**
 * 数据库客户端。
 *
 * - 未配置 DATABASE_URL：使用 PGlite（编译为 WASM 的**真实 PostgreSQL**），
 *   数据落在本地目录，无需安装任何数据库服务，且 SQL 语义与生产完全一致。
 * - 配置了 DATABASE_URL：切换到 node-postgres 连接真实 PostgreSQL，
 *   业务代码与 schema 一行都不用改。
 */
import fs from 'node:fs';
import { PGlite } from '@electric-sql/pglite';
import { drizzle as drizzlePglite } from 'drizzle-orm/pglite';
import { config } from '../config';
import * as schema from './schema';

export type Database = ReturnType<typeof createDb>['db'];

function createDb() {
  if (config.databaseUrl) {
    // 生产路径：真实 PostgreSQL。此处延迟 require，避免开发环境强依赖 pg。
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { Pool } = require('pg') as typeof import('pg');
    const { drizzle } = require('drizzle-orm/node-postgres') as typeof import('drizzle-orm/node-postgres');
    const pool = new Pool({ connectionString: config.databaseUrl });
    return { db: drizzle(pool, { schema }), driver: 'postgres' as const, close: () => pool.end() };
  }

  fs.mkdirSync(config.pgliteDataDir, { recursive: true });
  const client = new PGlite(config.pgliteDataDir);
  return {
    db: drizzlePglite(client, { schema }),
    driver: 'pglite' as const,
    close: () => client.close(),
  };
}

const created = createDb();

export const db = created.db;
export const dbDriver = created.driver;
export const closeDb = created.close;

export { schema };
