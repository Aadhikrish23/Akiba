import { describe, expect, it } from 'vitest';
import {
  AI_POLICY_ITEMS,
  AI_POLICY_VERSION,
  RECOMMENDATION_REASON_MAX_LENGTH,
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
        assistant: true,
      }).success,
    ).toBe(false);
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

  it('requires a UUID to dismiss', () => {
    expect(dismissRecommendationRequestSchema.safeParse({ titleId: card.id }).success).toBe(true);
    expect(dismissRecommendationRequestSchema.safeParse({ titleId: 'abc' }).success).toBe(false);
  });
});
