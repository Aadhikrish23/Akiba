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
    const enabled = row !== null && row.policyVersion === AI_POLICY_VERSION && row.recommendations;
    return {
      features: { recommendations: enabled },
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
        await tx.aiConsent.upsert({
          where: { userId },
          create: {
            userId,
            recommendations: request.recommendations,
            policyVersion: AI_POLICY_VERSION,
            consentedAt: request.recommendations ? at : null,
            updatedAt: at,
          },
          update: {
            recommendations: request.recommendations,
            policyVersion: AI_POLICY_VERSION,
            consentedAt: request.recommendations ? at : null,
            updatedAt: at,
          },
        });
        if (!request.recommendations) await tx.aiRecCache.deleteMany({ where: { userId } });
      });
      return read(userId);
    },
    async isEnabled(userId, feature) {
      return (await read(userId)).features[feature];
    },
  };
}
