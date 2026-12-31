/**
 * 积分账务。
 *
 * 三条铁律：
 * 1. 预扣（hold）必须在**一条 SQL** 里完成"余额足够则扣减"，否则并发下会扣成负数。
 * 2. 每一次余额变动都要留 credit_logs，且记录变动后余额，方便对账。
 * 3. 生成失败必须返还（refund），且返还只能发生一次（靠任务上的 credit_state 兜底）。
 */
import { and, eq, sql } from 'drizzle-orm';
import { db } from '../../db/client';
import { creditLogs, users } from '../../db/schema';

export type CreditLogType = 'recharge' | 'consume' | 'refund' | 'admin_adjust';

/** 金额统一按 4 位小数转字符串，避免浮点误差进入 numeric 列 */
export function toAmount(value: number): string {
  if (!Number.isFinite(value)) throw new Error(`非法金额：${value}`);
  return (Math.round(Math.abs(value) * 10000) / 10000).toFixed(4);
}

export interface CreditResult {
  ok: boolean;
  balance?: string;
  error?: string;
}

/**
 * 预扣积分。余额不足时返回 ok:false 且**不做任何修改**。
 */
export async function holdCredits(args: {
  userId: string;
  amount: number;
  refType?: string;
  refId?: string;
  remark?: string;
}): Promise<CreditResult> {
  const { userId, amount, refType, refId, remark } = args;
  const amountText = toAmount(amount);

  if (Number(amountText) <= 0) {
    // 免费模型：不扣分，但仍记录一条 0 变动的日志，保证流水完整
    const rows = await db.select({ credits: users.credits }).from(users).where(eq(users.id, userId)).limit(1);
    if (!rows[0]) return { ok: false, error: '用户不存在' };
    await db.insert(creditLogs).values({
      userId,
      type: 'consume',
      amount: '0.0000',
      balanceAfter: rows[0].credits,
      refType,
      refId,
      remark: remark ?? '免费模型，未扣积分',
    });
    return { ok: true, balance: rows[0].credits };
  }

  const updated = await db
    .update(users)
    .set({
      credits: sql`${users.credits} - ${amountText}::numeric`,
      updatedAt: new Date(),
    })
    .where(and(eq(users.id, userId), sql`${users.credits} >= ${amountText}::numeric`))
    .returning();

  const row = updated[0];
  if (!row) {
    const current = await db.select({ credits: users.credits }).from(users).where(eq(users.id, userId)).limit(1);
    if (!current[0]) return { ok: false, error: '用户不存在' };
    return { ok: false, error: `积分不足：需要 ${amountText}，当前 ${current[0].credits}` };
  }

  await db.insert(creditLogs).values({
    userId,
    type: 'consume',
    amount: `-${amountText}`,
    balanceAfter: row.credits,
    refType,
    refId,
    remark: remark ?? '生成任务预扣',
  });

  return { ok: true, balance: row.credits };
}

/** 生成失败返还预扣的积分 */
export async function refundCredits(args: {
  userId: string;
  amount: number;
  refType?: string;
  refId?: string;
  remark?: string;
}): Promise<CreditResult> {
  const { userId, amount, refType, refId, remark } = args;
  const amountText = toAmount(amount);

  if (Number(amountText) <= 0) return { ok: true };

  const updated = await db
    .update(users)
    .set({
      credits: sql`${users.credits} + ${amountText}::numeric`,
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId))
    .returning();

  const row = updated[0];
  if (!row) return { ok: false, error: '用户不存在' };

  await db.insert(creditLogs).values({
    userId,
    type: 'refund',
    amount: amountText,
    balanceAfter: row.credits,
    refType,
    refId,
    remark: remark ?? '生成失败返还',
  });

  return { ok: true, balance: row.credits };
}

/** 结算：预扣已经扣过了，这里只补一条流水说明"这笔消费正式成立" */
export async function settleCredits(args: {
  userId: string;
  amount: number;
  refType?: string;
  refId?: string;
  remark?: string;
}): Promise<void> {
  const amountText = toAmount(args.amount);
  if (Number(amountText) <= 0) return;

  const rows = await db.select({ credits: users.credits }).from(users).where(eq(users.id, args.userId)).limit(1);
  if (!rows[0]) return;

  await db.insert(creditLogs).values({
    userId: args.userId,
    type: 'admin_adjust',
    amount: '0.0000',
    balanceAfter: rows[0].credits,
    refType: args.refType,
    refId: args.refId,
    remark: args.remark ?? `任务结算确认（已预扣 ${amountText}）`,
  });
}
