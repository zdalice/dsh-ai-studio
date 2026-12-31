import { eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '../../db/client';
import { users } from '../../db/schema';
import { requireAuth } from '../../lib/auth-guard';
import { hashPassword, verifyPassword } from '../../lib/crypto';
import { signToken } from '../../lib/jwt';
import { getSetting } from '../../lib/settings';

const loginBody = z.object({
  username: z.string().min(1, '请输入账号'),
  password: z.string().min(1, '请输入密码'),
});

const registerBody = z.object({
  username: z
    .string()
    .min(3, '账号至少 3 位')
    .max(32, '账号最多 32 位')
    .regex(/^[a-zA-Z0-9_]+$/, '账号只能包含字母、数字与下划线'),
  password: z.string().min(8, '密码至少 8 位').max(72, '密码最多 72 位'),
  nickname: z.string().max(32).optional(),
});

function publicUser(row: {
  id: string;
  username: string;
  nickname: string | null;
  avatar: string | null;
  role: string;
  credits: string;
}) {
  return {
    id: row.id,
    username: row.username,
    nickname: row.nickname,
    avatar: row.avatar,
    role: row.role,
    credits: row.credits,
  };
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  /** 注册。是否开放注册由平台设置 auth.allowRegister 控制（默认开放）。 */
  app.post('/api/auth/register', async (request, reply) => {
    const parsed = registerBody.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? '参数错误', issues: parsed.error.issues });
    }
    const allow = await getSetting<boolean>('auth.allowRegister', true);
    if (!allow) return reply.code(403).send({ error: '当前未开放注册' });

    const { username, password, nickname } = parsed.data;
    const existing = await db.select({ id: users.id }).from(users).where(eq(users.username, username)).limit(1);
    if (existing.length > 0) return reply.code(409).send({ error: '该账号已被注册' });

    const inserted = await db
      .insert(users)
      .values({ username, passwordHash: hashPassword(password), nickname: nickname ?? username })
      .returning();
    const row = inserted[0]!;
    return {
      token: signToken({ sub: row.id, username: row.username, role: row.role }),
      user: publicUser(row),
    };
  });

  /** 登录 */
  app.post('/api/auth/login', async (request, reply) => {
    const parsed = loginBody.safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? '参数错误' });
    }
    const { username, password } = parsed.data;

    const rows = await db.select().from(users).where(eq(users.username, username)).limit(1);
    const row = rows[0];
    // 账号不存在与密码错误返回同一提示，避免账号枚举
    if (!row || !verifyPassword(password, row.passwordHash)) {
      return reply.code(401).send({ error: '账号或密码不正确' });
    }
    if (row.status !== 'active') return reply.code(403).send({ error: '账号已被禁用' });

    return {
      token: signToken({ sub: row.id, username: row.username, role: row.role }),
      user: publicUser(row),
    };
  });

  /** 当前登录用户 */
  app.get('/api/auth/me', { preHandler: requireAuth }, async (request) => {
    return { user: request.authUser };
  });

  /** 修改自己的密码 */
  app.post('/api/auth/change-password', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = z
      .object({ oldPassword: z.string().min(1), newPassword: z.string().min(8, '新密码至少 8 位') })
      .safeParse(request.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: parsed.error.issues[0]?.message ?? '参数错误' });
    }
    const id = request.authUser!.id;
    const rows = await db.select().from(users).where(eq(users.id, id)).limit(1);
    const row = rows[0];
    if (!row || !verifyPassword(parsed.data.oldPassword, row.passwordHash)) {
      return reply.code(400).send({ error: '原密码不正确' });
    }
    await db
      .update(users)
      .set({ passwordHash: hashPassword(parsed.data.newPassword), updatedAt: new Date() })
      .where(eq(users.id, id));
    return { ok: true };
  });
}
