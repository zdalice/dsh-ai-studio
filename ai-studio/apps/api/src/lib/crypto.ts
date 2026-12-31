/**
 * 加密与口令工具。
 * - 上游 API Key 用 AES-256-GCM 加密后入库，数据库泄露也不会直接暴露密钥。
 * - 用户口令用 Node 内置 scrypt（内存硬）哈希，零第三方依赖。
 */
import crypto from 'node:crypto';
import { config } from '../config';

const ALGO = 'aes-256-gcm';
const IV_LEN = 12;

/** 加密敏感字符串，输出 v1:<iv>:<tag>:<ciphertext> 的 hex 组合 */
export function encryptSecret(plain: string): string {
  const iv = crypto.randomBytes(IV_LEN);
  const cipher = crypto.createCipheriv(ALGO, config.credentialKey, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('hex'), tag.toString('hex'), enc.toString('hex')].join(':');
}

export function decryptSecret(payload: string): string {
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('无法识别的密文格式');
  const [, ivHex, tagHex, dataHex] = parts as [string, string, string, string];
  const decipher = crypto.createDecipheriv(ALGO, config.credentialKey, Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
  return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
}

/** 只回显末尾 4 位，用于后台列表展示 */
export function maskSecret(plain: string): string {
  if (plain.length <= 4) return '****';
  return `****${plain.slice(-4)}`;
}

const SCRYPT_KEYLEN = 64;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
  return `scrypt$${salt.toString('hex')}$${derived.toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, saltHex, hashHex] = stored.split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const derived = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), SCRYPT_KEYLEN);
  const expected = Buffer.from(hashHex, 'hex');
  if (expected.length !== derived.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}
