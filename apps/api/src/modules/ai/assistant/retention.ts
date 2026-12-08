import type { DbClient } from '../../../db/index.js';

/** Conversations are kept this long after their last message. */
export const CONVERSATION_RETENTION_DAYS = 30;

export interface AiRetentionSummary {
  /** Conversations idle for 30 days, deleted with their messages and undo history. */
  readonly conversations: number;
  /** Proposals nobody answered, marked expired. */
  readonly proposalsExpired: number;
  /** Cached reasons past their time to live. */
  readonly cacheRows: number;
}

/**
 * The daily clean-up of derived AI data (plan §8): old conversations go, lapsed proposals are marked
 * expired, and expired cache rows are removed. Idempotent. The scheduler calls it as `ai-retention`.
 */
export async function purgeAiData(db: DbClient, now: Date): Promise<AiRetentionSummary> {
  const cutoff = new Date(now.getTime() - CONVERSATION_RETENTION_DAYS * 24 * 3_600_000);
  const conversations = await db.aiConversation.deleteMany({
    where: { updatedAt: { lt: cutoff } },
  });
  const expired = await db.aiAction.updateMany({
    where: { status: 'proposed', expiresAt: { lte: now } },
    data: { status: 'expired', resolvedAt: now },
  });
  const cache = await db.aiRecCache.deleteMany({ where: { expiresAt: { lt: now } } });
  return {
    conversations: conversations.count,
    proposalsExpired: expired.count,
    cacheRows: cache.count,
  };
}
