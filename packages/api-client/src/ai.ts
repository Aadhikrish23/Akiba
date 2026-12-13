import {
  aiConsentResponseSchema,
  aiStatusResponseSchema,
  assistantActionResponseSchema,
  chatResponseSchema,
  conversationListResponseSchema,
  conversationResponseSchema,
  recommendationsResponseSchema,
  type AiConsent,
  type AiStatus,
  type AssistantAction,
  type ChatResponse,
  type ConversationResponse,
  type ConversationSummary,
  type RecommendationsQuery,
  type RecommendationsResponse,
} from '@akiba/shared';
import { ContractError } from './errors.js';

/** Query of the picks: a limit and the Discover filters (`genre`: one name or several, all must match). */
export type RecommendationsParams = Partial<Omit<RecommendationsQuery, 'genre'>> & {
  genre?: string | readonly string[] | undefined;
};

/** AI consent, quota and the "For you" picks (doc 07 §8). Every call needs a signed-in user. */
export interface AiApi {
  /** What the user has agreed to, and the policy text that goes with the current version. */
  consent(): Promise<AiConsent>;
  /**
   * Answer the consent question for the policy version that was shown. 409 `AI_POLICY_OUTDATED`
   * means the text changed since the screen loaded. Turning off deletes AI-written reasons.
   */
  setConsent(request: {
    recommendations: boolean;
    assistant?: boolean;
    policyVersion: number;
  }): Promise<AiConsent>;
  status(): Promise<AiStatus>;
  /** Works without consent and without a model: reasons are then written by code (`source: engine`). */
  recommendations(params?: RecommendationsParams): Promise<RecommendationsResponse>;
  /** "Not interested": the title will not appear in the picks again. Idempotent. */
  dismiss(titleId: string): Promise<void>;
  /** Undo a dismissal. Idempotent. */
  undismiss(titleId: string): Promise<void>;
  /**
   * One chat turn. 429 `AI_QUOTA_EXCEEDED` means today's allowance is spent. A `notice` instead of
   * a conversation means the assistant is not configured or the user has not turned it on.
   * Nothing said here changes the library: changes come back as proposals (`actions`).
   */
  chat(request: { message: string; conversationId?: string }): Promise<ChatResponse>;
  conversations(): Promise<ConversationSummary[]>;
  conversation(id: string): Promise<ConversationResponse['data']>;
  deleteConversation(id: string): Promise<void>;
  /** Tell us an answer was not right (sends the question and answer for review). */
  report(request: { messageId: string; note?: string }): Promise<void>;
  /** The Confirm button. The only way a proposal is applied. */
  confirmAction(id: string): Promise<AssistantAction>;
  cancelAction(id: string): Promise<AssistantAction>;
  /** Within 24 hours; 409 `AI_UNDO_CONFLICT` if the entry changed since. */
  undoAction(id: string): Promise<AssistantAction>;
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
  const action = async (
    id: string,
    verb: 'confirm' | 'cancel' | 'undo',
  ): Promise<AssistantAction> => {
    const path = `/ai/actions/${encodeURIComponent(id)}/${verb}`;
    return parse(assistantActionResponseSchema, path, await send('POST', path)).data;
  };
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
    async chat(request) {
      return parse(chatResponseSchema, '/ai/chat', await send('POST', '/ai/chat', request));
    },
    async conversations() {
      return parse(
        conversationListResponseSchema,
        '/ai/conversations',
        await get('/ai/conversations'),
      ).data;
    },
    async conversation(id) {
      const path = `/ai/conversations/${encodeURIComponent(id)}`;
      return parse(conversationResponseSchema, path, await get(path)).data;
    },
    async deleteConversation(id) {
      await send('DELETE', `/ai/conversations/${encodeURIComponent(id)}`);
    },
    async report(request) {
      await send('POST', '/ai/report', request);
    },
    async confirmAction(id) {
      return action(id, 'confirm');
    },
    async cancelAction(id) {
      return action(id, 'cancel');
    },
    async undoAction(id) {
      return action(id, 'undo');
    },
  };
}
