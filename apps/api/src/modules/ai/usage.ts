import type { DbClient } from '../../db/index.js';
import { HttpError } from '../../lib/errors.js';
import type { Usage } from './provider/types.js';

export interface UsageLimits {
  readonly dailyRequests: number;
  readonly dailyOutputTokens: number;
}

export interface QuotaStatus {
  readonly limit: number;
  readonly used: number;
  /** Start of the next UTC day. */
  readonly resetsAt: Date;
}

/** HTTP 429 with the code a client can recognise. The free daily allowance for model calls is used up. */
export const aiQuotaExceeded = (limit: number, resetsAt: Date, now: Date): HttpError => {
  const retryAfter = Math.max(1, Math.ceil((resetsAt.getTime() - now.getTime()) / 1000));
  return new HttpError({
    status: 429,
    code: 'AI_QUOTA_EXCEEDED',
    slug: 'ai-quota-exceeded',
    title: 'Daily AI limit reached',
    detail: 'You have used today’s free AI allowance. It starts again at 00:00 UTC.',
    headers: { 'Retry-After': String(retryAfter) },
    extensions: { limit, resetsAt: resetsAt.toISOString() },
  });
};

const dayOf = (at: Date): string => at.toISOString().slice(0, 10);
const nextDay = (at: Date): Date =>
  new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate() + 1));

export interface UsageService {
  /**
   * Count one model call for `userId` today, atomically: a single `INSERT ... ON CONFLICT DO UPDATE
   * ... WHERE used < limit`, so parallel requests cannot pass the cap. Throws the 429 error when
   * today's allowance (calls, or output tokens) is spent.
   */
  consume(userId: string): Promise<void>;
  /** Give a call back (the provider failed before answering: a failed call is not charged). */
  refund(userId: string): Promise<void>;
  /** Add the tokens a finished call used. */
  record(userId: string, usage: Usage): Promise<void>;
  status(userId: string): Promise<QuotaStatus>;
}

export function createUsageService(options: {
  readonly db: DbClient;
  readonly limits: UsageLimits;
  readonly now?: () => Date;
}): UsageService {
  const { db, limits } = options;
  const now = options.now ?? (() => new Date());
  return {
    async consume(userId) {
      const at = now();
      const rows = await db.$queryRaw<{ requests: number }[]>`
        INSERT INTO ai_usage (user_id, day, requests)
        VALUES (${userId}::uuid, ${dayOf(at)}::date, 1)
        ON CONFLICT (user_id, day) DO UPDATE SET requests = ai_usage.requests + 1
        WHERE ai_usage.requests < ${limits.dailyRequests}
          AND ai_usage.output_tokens < ${limits.dailyOutputTokens}
        RETURNING requests`;
      if (rows.length === 0) {
        throw aiQuotaExceeded(limits.dailyRequests, nextDay(at), at);
      }
    },
    async refund(userId) {
      await db.$executeRaw`
        UPDATE ai_usage SET requests = GREATEST(requests - 1, 0)
        WHERE user_id = ${userId}::uuid AND day = ${dayOf(now())}::date`;
    },
    async record(userId, usage) {
      await db.$executeRaw`
        UPDATE ai_usage
        SET input_tokens = input_tokens + ${Math.max(0, Math.round(usage.inputTokens))},
            output_tokens = output_tokens + ${Math.max(0, Math.round(usage.outputTokens))}
        WHERE user_id = ${userId}::uuid AND day = ${dayOf(now())}::date`;
    },
    async status(userId) {
      const at = now();
      const row = await db.aiUsage.findUnique({
        where: { userId_day: { userId, day: new Date(`${dayOf(at)}T00:00:00.000Z`) } },
        select: { requests: true },
      });
      return { limit: limits.dailyRequests, used: row?.requests ?? 0, resetsAt: nextDay(at) };
    },
  };
}
