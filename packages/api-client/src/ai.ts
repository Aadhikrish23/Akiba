import {
  aiConsentResponseSchema,
  aiStatusResponseSchema,
  recommendationsResponseSchema,
  type AiConsent,
  type AiStatus,
  type RecommendationsQuery,
  type RecommendationsResponse,
} from '@akiba/shared';
import { ContractError } from './errors.js';

/** AI consent, quota and the "For you" picks (doc 07 §8). Every call needs a signed-in user. */
export interface AiApi {
  /** What the user has agreed to, and the policy text that goes with the current version. */
  consent(): Promise<AiConsent>;
  /**
   * Answer the consent question for the policy version that was shown. 409 `AI_POLICY_OUTDATED`
   * means the text changed since the screen loaded. Turning off deletes AI-written reasons.
   */
  setConsent(request: { recommendations: boolean; policyVersion: number }): Promise<AiConsent>;
  status(): Promise<AiStatus>;
  /** Works without consent and without a model: reasons are then written by code (`source: engine`). */
  recommendations(params?: Partial<RecommendationsQuery>): Promise<RecommendationsResponse>;
  /** "Not interested": the title will not appear in the picks again. Idempotent. */
  dismiss(titleId: string): Promise<void>;
  /** Undo a dismissal. Idempotent. */
  undismiss(titleId: string): Promise<void>;
}

interface Parser<T> {
  safeParse(
    value: unknown,
  ): { success: true; data: T } | { success: false; error: { message: string } };
}

/** What the client core hands in, so this file needs no access to its internals. */
export interface AiApiDeps {
  readonly get: (path: string, params?: object) => Promise<unknown>;
  readonly send: (
    method: 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: unknown,
  ) => Promise<unknown>;
}

function parse<T>(parser: Parser<T>, path: string, json: unknown): T {
  const result = parser.safeParse(json);
  if (!result.success) throw new ContractError(path, result.error.message);
  return result.data;
}

export function createAiApi({ get, send }: AiApiDeps): AiApi {
  return {
    async consent() {
      return parse(aiConsentResponseSchema, '/me/ai-consent', await get('/me/ai-consent')).data;
    },
    async setConsent(request) {
      return parse(
        aiConsentResponseSchema,
        '/me/ai-consent',
        await send('PUT', '/me/ai-consent', request),
      ).data;
    },
    async status() {
      return parse(aiStatusResponseSchema, '/ai/status', await get('/ai/status')).data;
    },
    async recommendations(params) {
      return parse(
        recommendationsResponseSchema,
        '/ai/recommendations',
        await get('/ai/recommendations', params),
      );
    },
    async dismiss(titleId) {
      await send('POST', '/ai/recommendations/dismiss', { titleId });
    },
    async undismiss(titleId) {
      await send('DELETE', `/ai/recommendations/dismiss/${encodeURIComponent(titleId)}`);
    },
  };
}
