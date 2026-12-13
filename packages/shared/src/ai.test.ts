import { describe, expect, it } from 'vitest';
import {
  assistantMessageSchema,
  ACTION_STATUSES,
  AI_POLICY_ITEMS,
  ASSISTANT_MESSAGE_MAX_LENGTH,
  ASSISTANT_WRITE_TOOLS,
  AI_POLICY_VERSION,
  RECOMMENDATION_REASON_MAX_LENGTH,
  assistantActionSchema,
  assistantWriteToolSchema,
  chatRequestSchema,
  dismissRecommendationRequestSchema,
  putAiConsentRequestSchema,
  recommendationSchema,
  recommendationsQuerySchema,
  recommendationsResponseSchema,
} from './ai.js';

const card = {
  id: '00000000-0000-4000-8000-000000000001',
  kind: 'tv',
  titleRomaji: 'Sousou no Frieren',
  titleEnglish: null,
  titleNative: null,
  coverUrl: null,
  format: 'TV',
  status: 'finished',
  episodesTotal: 28,
  season: 'fall',
  seasonYear: 2023,
  averageScore: 90,
  libraryStatus: null,
  libraryEntryId: null,
};

describe('AI contracts', () => {
  it('defaults an assistant message to clarify false', () => {
    const base = {
      id: '00000000-0000-4000-8000-000000000000',
      role: 'assistant',
      content: 'hi',
      createdAt: '2026-12-09T10:00:00.000Z',
      cards: [],
      actions: [],
      aiWritten: false,
    };
    expect(assistantMessageSchema.parse(base).clarify).toBe(false);
    expect(assistantMessageSchema.parse({ ...base, clarify: true }).clarify).toBe(true);
  });

  it('has a positive integer policy version and non-empty policy text', () => {
    expect(Number.isInteger(AI_POLICY_VERSION)).toBe(true);
    expect(AI_POLICY_VERSION).toBeGreaterThan(0);
    expect(AI_POLICY_ITEMS.length).toBeGreaterThan(3);
    for (const item of AI_POLICY_ITEMS) expect(item.trim()).not.toBe('');
  });

  it('says what is not sent, in the policy text the user is shown', () => {
    const text = AI_POLICY_ITEMS.join(' ');
    expect(text).toContain('reviews and notes');
    expect(text).toContain('NVIDIA');
    expect(text).toContain('deletes');
  });

  it('accepts a consent answer only for a policy version, with no extra fields', () => {
    expect(
      putAiConsentRequestSchema.safeParse({ recommendations: true, policyVersion: 1 }).success,
    ).toBe(true);
    expect(putAiConsentRequestSchema.safeParse({ recommendations: true }).success).toBe(false);
    expect(
      putAiConsentRequestSchema.safeParse({
        recommendations: true,
        policyVersion: 1,
        tools: true,
      }).success,
    ).toBe(false);
    // The assistant switch is optional: a client that only knows "For you" still works.
    expect(
      putAiConsentRequestSchema.safeParse({
        recommendations: true,
        assistant: true,
        policyVersion: 1,
      }).success,
    ).toBe(true);
    expect(
      putAiConsentRequestSchema.safeParse({ recommendations: 'yes', policyVersion: 1 }).success,
    ).toBe(false);
  });

  it('bounds the reason and requires a known source', () => {
    expect(
      recommendationSchema.safeParse({ title: card, reason: 'Because.', source: 'engine' }),
    ).toMatchObject({ success: true });
    expect(
      recommendationSchema.safeParse({
        title: card,
        reason: 'x'.repeat(RECOMMENDATION_REASON_MAX_LENGTH + 1),
        source: 'ai',
      }).success,
    ).toBe(false);
    expect(
      recommendationSchema.safeParse({ title: card, reason: 'Because.', source: 'model' }).success,
    ).toBe(false);
    expect(recommendationSchema.safeParse({ title: card, reason: '', source: 'ai' }).success).toBe(
      false,
    );
  });

  it('parses a recommendations response and rejects an unknown meta state', () => {
    const body = {
      data: [{ title: card, reason: 'Because you rated X 9.', source: 'engine' }],
      meta: {
        state: 'ok',
        aiWritten: false,
        aiUnavailable: null,
        generatedAt: '2026-12-07T10:00:00.000Z',
      },
    };
    expect(recommendationsResponseSchema.safeParse(body).success).toBe(true);
    body.meta.state = 'weird';
    expect(recommendationsResponseSchema.safeParse(body).success).toBe(false);
  });

  it('defaults and bounds the query, and refuses unknown parameters', () => {
    expect(recommendationsQuerySchema.parse({}).limit).toBe(12);
    expect(recommendationsQuerySchema.parse({ limit: '5' }).limit).toBe(5);
    expect(recommendationsQuerySchema.safeParse({ limit: '0' }).success).toBe(false);
    expect(recommendationsQuerySchema.safeParse({ limit: '25' }).success).toBe(false);
    expect(recommendationsQuerySchema.safeParse({ kind: 'tonight' }).success).toBe(false);
  });

  it('FR-AI-022: takes the Discover filters: format, status and genres (repeated, at most five)', () => {
    expect(recommendationsQuerySchema.parse({})).toEqual({ limit: 12 });
    expect(
      recommendationsQuerySchema.parse({ format: 'tv', status: 'releasing', genre: 'Action' }),
    ).toEqual({ limit: 12, format: 'tv', status: 'releasing', genre: ['Action'] });
    expect(recommendationsQuerySchema.parse({ genre: ['Action', 'Comedy'] }).genre).toEqual([
      'Action',
      'Comedy',
    ]);
    expect(
      recommendationsQuerySchema.safeParse({ genre: ['a', 'b', 'c', 'd', 'e', 'f'] }).success,
    ).toBe(false);
    expect(recommendationsQuerySchema.safeParse({ format: 'nonsense' }).success).toBe(false);
    expect(recommendationsQuerySchema.safeParse({ status: 'nonsense' }).success).toBe(false);
  });

  it('bounds a chat message and refuses unknown fields', () => {
    expect(chatRequestSchema.safeParse({ message: '  Rate Dandadan 8  ' })).toMatchObject({
      success: true,
      data: { message: 'Rate Dandadan 8' },
    });
    expect(chatRequestSchema.safeParse({ message: '' }).success).toBe(false);
    expect(chatRequestSchema.safeParse({ message: '   ' }).success).toBe(false);
    expect(
      chatRequestSchema.safeParse({ message: 'x'.repeat(ASSISTANT_MESSAGE_MAX_LENGTH + 1) })
        .success,
    ).toBe(false);
    expect(chatRequestSchema.safeParse({ message: 'hi', conversationId: 'abc' }).success).toBe(
      false,
    );
    expect(chatRequestSchema.safeParse({ message: 'hi', confirm: true }).success).toBe(false);
  });

  it('knows exactly six write tools, and no confirm among them', () => {
    expect([...ASSISTANT_WRITE_TOOLS].sort()).toEqual([
      'add_to_library',
      'remove',
      'set_alerts',
      'set_progress',
      'set_rating',
      'set_status',
    ]);
    expect(assistantWriteToolSchema.safeParse('confirm').success).toBe(false);
    expect(ACTION_STATUSES).toEqual([
      'proposed',
      'confirmed',
      'cancelled',
      'expired',
      'undone',
      'failed',
    ]);
  });

  it('parses a proposal and refuses a step with a rating outside 1 to 10', () => {
    const step = {
      tool: 'set_rating',
      title: card,
      description: 'Rate it',
      rating: 8,
      outcome: null,
      note: null,
    };
    const proposal = {
      id: '5a1c4c34-9a35-4e0b-8a56-7d4a1c1d2e00',
      status: 'proposed',
      steps: [step],
      createdAt: '2026-12-08T10:00:00.000Z',
      expiresAt: '2026-12-08T11:00:00.000Z',
      undoableUntil: null,
    };
    expect(assistantActionSchema.safeParse(proposal).success).toBe(true);
    expect(
      assistantActionSchema.safeParse({ ...proposal, steps: [{ ...step, rating: 11 }] }).success,
    ).toBe(false);
    expect(assistantActionSchema.safeParse({ ...proposal, status: 'applied' }).success).toBe(false);
  });

  it('requires a UUID to dismiss', () => {
    expect(dismissRecommendationRequestSchema.safeParse({ titleId: card.id }).success).toBe(true);
    expect(dismissRecommendationRequestSchema.safeParse({ titleId: 'abc' }).success).toBe(false);
  });
});
