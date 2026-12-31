import { eq } from 'drizzle-orm';
import { db } from '../db/client';
import { settings } from '../db/schema';

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const rows = await db.select({ value: settings.value }).from(settings).where(eq(settings.key, key)).limit(1);
  const row = rows[0];
  if (!row || row.value === null || row.value === undefined) return fallback;
  return row.value as T;
}

/** 先查后写，避免依赖 onConflictDoUpdate 的重载推断 */
export async function setSetting(key: string, value: unknown): Promise<void> {
  const existing = await db.select({ key: settings.key }).from(settings).where(eq(settings.key, key)).limit(1);
  if (existing.length > 0) {
    await db.update(settings).set({ value, updatedAt: new Date() }).where(eq(settings.key, key));
  } else {
    await db.insert(settings).values({ key, value });
  }
}

export async function listSettings(): Promise<Array<{ key: string; value: unknown }>> {
  return db.select({ key: settings.key, value: settings.value }).from(settings);
}
