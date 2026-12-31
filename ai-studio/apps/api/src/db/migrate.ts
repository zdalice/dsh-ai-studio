/**
 * 迁移执行器。迁移文件由 `pnpm db:generate`（drizzle-kit generate）产出到 apps/api/drizzle。
 */
import path from 'node:path';
import { config } from '../config';
import { closeDb, db, dbDriver } from './client';

export async function runMigrations(): Promise<void> {
  const migrationsFolder = path.join(config.pkgRoot, 'drizzle');
  if (dbDriver === 'pglite') {
    const { migrate } = require('drizzle-orm/pglite/migrator') as typeof import('drizzle-orm/pglite/migrator');
    await migrate(db as never, { migrationsFolder });
    return;
  }
  const { migrate } = require('drizzle-orm/node-postgres/migrator') as typeof import('drizzle-orm/node-postgres/migrator');
  await migrate(db as never, { migrationsFolder });
}

// 允许直接执行：tsx src/db/migrate.ts
if (require.main === module) {
  runMigrations()
    .then(async () => {
      console.log('[migrate] 数据库迁移完成');
      await closeDb();
    })
    .catch(async (err) => {
      console.error('[migrate] 迁移失败：', err);
      await closeDb().catch(() => undefined);
      process.exit(1);
    });
}
