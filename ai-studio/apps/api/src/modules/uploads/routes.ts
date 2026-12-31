/**
 * 素材上传。
 *
 * 用 base64 JSON 而不是 multipart/form-data：少一个依赖（@fastify/multipart），
 * 且前端一次 fetch 就能传，配合 bodyLimit 32MB 足够覆盖"参考图 500KB"的约束。
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { config } from '../../config';
import { db } from '../../db/client';
import { assets } from '../../db/schema';
import { requireAuth } from '../../lib/auth-guard';
import { getSetting } from '../../lib/settings';

const ALLOWED: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
};

const uploadSchema = z.object({
  filename: z.string().max(255).optional(),
  mimeType: z.string().min(3).max(100),
  /** 不含 data:...;base64, 前缀的纯 base64 */
  dataBase64: z.string().min(1),
  kind: z.enum(['image', 'video', 'audio']).optional(),
});

export async function uploadRoutes(app: FastifyInstance): Promise<void> {
  app.addHook('preHandler', requireAuth);

  app.post('/api/uploads', async (request, reply) => {
    const parsed = uploadSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: '参数不合法', detail: parsed.error.issues });

    const { mimeType, dataBase64, filename } = parsed.data;
    const ext = ALLOWED[mimeType];
    if (!ext) return reply.code(415).send({ error: `不支持的文件类型：${mimeType}` });

    const maxKb = await getSetting<number>('generation.maxUploadKb', 500);

    let buffer: Buffer;
    try {
      buffer = Buffer.from(dataBase64, 'base64');
    } catch {
      return reply.code(400).send({ error: 'base64 数据无法解析' });
    }
    if (buffer.byteLength === 0) return reply.code(400).send({ error: '文件内容为空' });
    if (buffer.byteLength > maxKb * 1024) {
      return reply.code(413).send({ error: `文件超过 ${maxKb}KB 限制（当前 ${Math.round(buffer.byteLength / 1024)}KB）` });
    }

    const user = request.authUser!;
    const dir = path.join(config.storageDir, 'uploads', user.id);
    fs.mkdirSync(dir, { recursive: true });

    const name = `${crypto.randomUUID()}.${ext}`;
    fs.writeFileSync(path.join(dir, name), buffer);

    const url = `${config.publicBaseUrl}/files/uploads/${user.id}/${name}`;
    const kind = parsed.data.kind ?? (mimeType.startsWith('video') ? 'video' : mimeType.startsWith('audio') ? 'audio' : 'image');

    await db.insert(assets).values({
      userId: user.id,
      kind,
      source: 'uploaded',
      url,
      storageKey: `uploads/${user.id}/${name}`,
      mimeType,
      sizeBytes: buffer.byteLength,
      meta: { filename: filename ?? null },
    });

    return reply.code(201).send({ ok: true, url, mimeType, sizeBytes: buffer.byteLength, kind });
  });
}
