import {
  AI_POLICY_ITEMS,
  AI_POLICY_VERSION,
  type AiConsent,
  type AiFeature,
  type PutAiConsentRequest,
} from '@akiba/shared';
import type { DbClient } from '../../db/index.js';
import { HttpError } from '../../lib/errors.js';

/** The answer was given for a policy text that is no longer the current one. */
const policyOutdated = (): HttpError =>
  new HttpError({
    status: 409,
    code: 'AI_POLICY_OUTDATED',
    slug: 'ai-policy-outdated',
    title: 'The AI policy changed',
    detail: 'The text you agreed to is out of date. Reload and read the current version.',
    extensions: { currentVersion: AI_POLICY_VERSION },
  });

export interface ConsentService {
  get(userId: string): Promise<AiConsent>;
  /**
   * Record the user's answer for the policy version they were shown. Turning a feature off deletes
   * what was derived from it (the saved AI-written reasons) in the same transaction.
   */
  put(userId: string, request: PutAiConsentRequest): Promise<AiConsent>;
  /** True only when the user turned this feature on under the CURRENT policy version. */
  isEnabled(userId: string, feature: AiFeature): Promise<boolean>;
}

export function createConsentService(options: {
  readonly db: DbClient;
  /** Whether a model provider is configured on this server. */
  readonly available: boolean;
  readonly now?: () => Date;
}): ConsentService {
  const { db } = options;
  const now = options.now ?? (() => new Date());

  const read = async (userId: string): Promise<AiConsent> => {
    const row = await db.aiConsent.findUnique({ where: { userId } });
    const current = row !== null && row.policyVersion === AI_POLICY_VERSION;
    return {
      features: {
        recommendations: current && row.recommendations,
        assistant: current && row.assistant,
      },
      acceptedPolicyVersion: row?.policyVersion ?? null,
      policy: { version: AI_POLICY_VERSION, items: [...AI_POLICY_ITEMS] },
      available: options.available,
    };
  };

  return {
    get: read,
    async put(userId, request) {
      if (request.policyVersion !== AI_POLICY_VERSION) throw policyOutdated();
      const at = now();
      await db.$transaction(async (tx) => {
        // A choice left out stays as it was, but only if it was made under the current policy.
        const before = await tx.aiConsent.findUnique({ where: { userId } });
        const keep = before !== null && before.policyVersion === AI_POLICY_VERSION;
        const assistant = request.assistant ?? (keep && before.assistant);
        const data = {
          recommendations: request.recommendations,
          assistant,
          policyVersion: AI_POLICY_VERSION,
          consentedAt: request.recommendations || assistant ? at : null,
          updatedAt: at,
        };
        await tx.aiConsent.upsert({ where: { userId }, create: { userId, ...data }, update: data });
        if (!request.recommendations) await tx.aiRecCache.deleteMany({ where: { userId } });
        // Turning the assistant off deletes its chats and, with them, the undo history.
        if (!assistant) await tx.aiConversation.deleteMany({ where: { userId } });
      });
      return read(userId);
    },
    async isEnabled(userId, feature) {
      return (await read(userId)).features[feature];
    },
  };
}
