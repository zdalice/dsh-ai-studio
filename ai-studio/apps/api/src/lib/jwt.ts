/**
 * 极简 JWT（HS256），基于 Node 内置 crypto，零第三方依赖。
 * 只实现本项目需要的签发与校验，避免为一个签名算法引入整套库。
 */
import crypto from 'node:crypto';
import { config } from '../config';

export interface TokenPayload {
  /** 用户 id */
  sub: string;
  username: string;
  role: string;
}

const b64 = (input: Buffer | string): string => Buffer.from(input).toString('base64url');

function sign(data: string): string {
  return crypto.createHmac('sha256', config.appSecret).update(data).digest('base64url');
}

export function signToken(payload: TokenPayload, expiresInSec = 7 * 24 * 3600): string {
  const now = Math.floor(Date.now() / 1000);
  const header = b64(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64(JSON.stringify({ ...payload, iat: now, exp: now + expiresInSec }));
  const data = `${header}.${body}`;
  return `${data}.${sign(data)}`;
}

export function verifyToken(token: string): TokenPayload | null {
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, signature] = parts as [string, string, string];

  const expected = sign(`${header}.${body}`);
  const given = Buffer.from(signature);
  const want = Buffer.from(expected);
  // 长度不等时 timingSafeEqual 会抛错，必须先比长度
  if (given.length !== want.length || !crypto.timingSafeEqual(given, want)) return null;

  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>;
    const exp = typeof payload.exp === 'number' ? payload.exp : 0;
    if (exp < Math.floor(Date.now() / 1000)) return null;
    if (typeof payload.sub !== 'string') return null;
    return {
      sub: payload.sub,
      username: String(payload.username ?? ''),
      role: String(payload.role ?? 'user'),
    };
  } catch {
    return null;
  }
}
