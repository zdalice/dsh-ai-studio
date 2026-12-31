import { defineConfig } from 'drizzle-kit';

// drizzle-kit 仅用于「生成」SQL 迁移文件（db:generate），不直接连接数据库，
// 因此本地无需任何数据库服务即可产出迁移。
export default defineConfig({
  dialect: 'postgresql',
  schema: './src/db/schema.ts',
  out: './drizzle',
});
