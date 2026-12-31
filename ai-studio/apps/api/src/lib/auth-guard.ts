/**
 * 鉴权守卫。作为 Fastify 的 preHandler 使用。
 *
 * 设计：每次都从数据库读取用户，确保「禁用账号」立即生效
 * （纯 JWT 无状态校验做不到这一点，而禁用要即时生效对运营很重要）。
 */
import { eq } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { db } from '../db/client';
import { users } from '../db/schema';
import { verifyToken } from './jwt';

export interface AuthUser {
  id: string;
  username: string;
  nickname: string | null;
  role: string;
  credits: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthUser;
  }
}

async function resolveUser(request: FastifyRequest): Promise<AuthUser | null> {
  const header = request.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  if (!token) return null;

  const payload = verifyToken(token);
  if (!payload) return null;

  const rows = await db
    .select({
      id: users.id,
      username: users.username,
      nickname: users.nickname,
      role: users.role,
      status: users.status,
      credits: users.credits,
    })
    .from(users)
    .where(eq(users.id, payload.sub))
    .limit(1);

  const row = rows[0];
  if (!row || row.status !== 'active') return null;

  return {
    id: row.id,
    username: row.username,
    nickname: row.nickname,
    role: row.role,
    credits: row.credits,
  };
}

export async function requireAuth(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  const user = await resolveUser(request);
  if (!user) {
    await reply.code(401).send({ error: '未登录或登录已过期' });
    return;
  }
  request.authUser = user;
}

export async function requireAdmin(request: FastifyRequest, reply: FastifyReply): Promise<void> {
  await requireAuth(request, reply);
  if (reply.sent) return;
  if (request.authUser?.role !== 'admin') {
    await reply.code(403).send({ error: '需要管理员权限' });
  }
}
