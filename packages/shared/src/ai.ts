import { z } from 'zod';
import { titleCardSchema } from './titles.js';

/**
 * Contracts of the AI endpoints (doc 07 §8): the consent a user gives to model-written text, the
 * quota, and the "For you" picks. Titles in a pick are always rendered from catalog rows by their
 * Akiba ID; the only model-written part is the one-line reason, and it is labelled (`source`).
 */

/**
 * Version of the AI data policy. Bump it whenever {@link AI_POLICY_ITEMS} changes in substance: a
 * consent given to an older version no longer counts, and the Settings screen asks again.
 */
export const AI_POLICY_VERSION = 1;

/**
 * What is sent to the model provider, in plain words. The API serves this text and the web app
 * shows what the API serves, so the screen and the stored consent version cannot drift apart.
 * Keep it in step with docs/09-security-privacy.md §7.
 */
export const AI_POLICY_ITEMS: readonly string[] = [
  'When this is on, Akiba sends a summary of your list to an AI model provider (NVIDIA) so it can write the short reason under each pick.',
  'What is sent: the names and years of the titles on your list and of the candidate picks, your status and rating for each, your favourites, and the genres involved.',
  'What is never sent: your email, your name, your reviews and notes, your account or login details, or anything from other people’s lists.',
  'The text the model writes can be wrong or oddly phrased. It is marked as AI-written wherever it appears, and the picks themselves are always real titles from the catalog.',
  'The provider handles that request under its own terms. Akiba does not sell your data.',
  'Turning this off stops all sending at once and deletes the AI-written text saved for you. Your picks keep working without it.',
];

/** The features a user can consent to separately. The assistant joins this list when it exists. */
export const AI_FEATURES = ['recommendations'] as const;
export type AiFeature = (typeof AI_FEATURES)[number];

export const aiConsentSchema = z.object({
  /** The caller's choices; all false until they opt in. */
  features: z.object({ recommendations: z.boolean() }),
  /** The policy version the stored choices were made under; null if never answered. */
  acceptedPolicyVersion: z.number().int().nullable(),
  /** The current version and the text that goes with it. */
  policy: z.object({ version: z.number().int(), items: z.array(z.string()) }),
  /** True when this server has a model provider configured at all. */
  available: z.boolean(),
});
export type AiConsent = z.infer<typeof aiConsentSchema>;

export const aiConsentResponseSchema = z.object({ data: aiConsentSchema });
export type AiConsentResponse = z.infer<typeof aiConsentResponseSchema>;

/** `PUT /me/ai-consent`: the answer, given for the policy version the user was shown. */
export const putAiConsentRequestSchema = z.strictObject({
  recommendations: z.boolean(),
  policyVersion: z.number().int(),
});
export type PutAiConsentRequest = z.infer<typeof putAiConsentRequestSchema>;

/** `GET /ai/status`: can the model features run for this user right now, and how much is left today. */
export const aiStatusSchema = z.object({
  available: z.boolean(),
  recommendations: z.boolean(),
  quota: z.object({
    limit: z.number().int(),
    used: z.number().int(),
    /** Start of the next UTC day, when the count starts again. */
    resetsAt: z.iso.datetime(),
  }),
});
export type AiStatus = z.infer<typeof aiStatusSchema>;
export const aiStatusResponseSchema = z.object({ data: aiStatusSchema });
export type AiStatusResponse = z.infer<typeof aiStatusResponseSchema>;

export const RECOMMENDATION_REASON_MAX_LENGTH = 200;

/** One pick: a real catalog title plus why. `source` says who wrote the reason. */
export const recommendationSchema = z.object({
  title: titleCardSchema,
  reason: z.string().min(1).max(RECOMMENDATION_REASON_MAX_LENGTH),
  /** `engine`: built by code from the user's list. `ai`: written by the model, validated by code. */
  source: z.enum(['engine', 'ai']),
});
export type Recommendation = z.infer<typeof recommendationSchema>;

export const recommendationsResponseSchema = z.object({
  data: z.array(recommendationSchema),
  meta: z.object({
    /** `ok`, or why the list is empty: there is not enough on the list yet to tell what fits. */
    state: z.enum(['ok', 'not_enough_data']),
    /** True when any reason on this page was written by the model. */
    aiWritten: z.boolean(),
    /** Why the model did not write the reasons, when consent is given but it could not. */
    aiUnavailable: z.enum(['quota', 'error']).nullable(),
    generatedAt: z.iso.datetime(),
  }),
});
export type RecommendationsResponse = z.infer<typeof recommendationsResponseSchema>;

export const recommendationsQuerySchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(24).default(12),
});
export type RecommendationsQuery = z.infer<typeof recommendationsQuerySchema>;

export const dismissRecommendationRequestSchema = z.strictObject({ titleId: z.uuid() });
export type DismissRecommendationRequest = z.infer<typeof dismissRecommendationRequestSchema>;
