import { z } from 'zod';
import {
  entryStatusSchema,
  genreFilterSchema,
  titleCardSchema,
  titleKindSchema,
  titleStatusSchema,
} from './titles.js';

/**
 * Contracts of the AI endpoints (doc 07 §8): the consent a user gives to model-written text, the
 * quota, and the "For you" picks. Titles in a pick are always rendered from catalog rows by their
 * Akiba ID; the only model-written part is the one-line reason, and it is labelled (`source`).
 */

/**
 * Version of the AI data policy. Bump it whenever {@link AI_POLICY_ITEMS} changes in substance: a
 * consent given to an older version no longer counts, and the Settings screen asks again.
 */
export const AI_POLICY_VERSION = 2;

/**
 * What is sent to the model provider, in plain words. The API serves this text and the web app
 * shows what the API serves, so the screen and the stored consent version cannot drift apart.
 * Keep it in step with docs/09-security-privacy.md §7.
 */
export const AI_POLICY_ITEMS: readonly string[] = [
  'When a feature is on, Akiba sends a summary of your list to an AI model provider (NVIDIA): for "For you" so it can write the short reason under each pick, and for the assistant so it can answer what you type in the chat.',
  'What is sent: the names and years of the titles on your list and of the candidate picks, your status, progress and rating for each, your favourites, the genres involved, and, in the assistant, your recent chat messages.',
  'What is never sent: your email, your name, your reviews and notes, your account or login details, or anything from other people’s lists.',
  'The text the model writes can be wrong or oddly phrased. It is marked as AI-written wherever it appears, and the picks themselves are always real titles from the catalog.',
  'The assistant never changes your list by itself. It can only propose a change, and nothing happens until you press Confirm. You can undo a confirmed change for 24 hours.',
  'The provider handles that request under its own terms. Akiba does not sell your data. Chats are kept for 30 days unless you delete them sooner.',
  'Turning a feature off stops all sending at once and deletes what was saved for it: the AI-written text for "For you", or your chats and their undo history for the assistant. Your picks and your list keep working without it.',
];

/** The features a user can consent to separately. The assistant joins this list when it exists. */
export const AI_FEATURES = ['recommendations', 'assistant'] as const;
export type AiFeature = (typeof AI_FEATURES)[number];

export const aiConsentSchema = z.object({
  /** The caller's choices; all false until they opt in. */
  features: z.object({ recommendations: z.boolean(), assistant: z.boolean() }),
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
  /** Left out = unchanged. */
  assistant: z.boolean().optional(),
  policyVersion: z.number().int(),
});
export type PutAiConsentRequest = z.infer<typeof putAiConsentRequestSchema>;

/** `GET /ai/status`: can the model features run for this user right now, and how much is left today. */
export const aiStatusSchema = z.object({
  available: z.boolean(),
  recommendations: z.boolean(),
  assistant: z.boolean(),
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
  /**
   * The same filters as Discover: only titles that match are considered, still ranked by taste.
   * `genre` repeats (up to 5) and every genre must match.
   */
  format: titleKindSchema.optional(),
  status: titleStatusSchema.optional(),
  genre: genreFilterSchema,
  /**
   * `surprise`: for "Surprise me". Never calls the model, and leaves out sequels of shows the
   * user has not finished.
   */
  mode: z.enum(['surprise']).optional(),
});
export type RecommendationsQuery = z.infer<typeof recommendationsQuerySchema>;

export const dismissRecommendationRequestSchema = z.strictObject({ titleId: z.uuid() });
export type DismissRecommendationRequest = z.infer<typeof dismissRecommendationRequestSchema>;

// ── Assistant (doc 07 §6a) ────────────────────────────────────────────────────────────────────

export const ASSISTANT_MESSAGE_MAX_LENGTH = 1_000;

/** The writes the assistant can propose. Reads need no confirmation and are not listed here. */
export const ASSISTANT_WRITE_TOOLS = [
  'add_to_library',
  'set_status',
  'set_progress',
  'set_rating',
  'set_alerts',
  'remove',
] as const;
export const assistantWriteToolSchema = z.enum(ASSISTANT_WRITE_TOOLS);
export type AssistantWriteTool = z.infer<typeof assistantWriteToolSchema>;

export const ALERT_CHOICES = ['on', 'off', 'default'] as const;
export const alertChoiceSchema = z.enum(ALERT_CHOICES);
export type AlertChoice = z.infer<typeof alertChoiceSchema>;

/** `POST /ai/chat`: one user turn. Omit `conversationId` to start a new conversation. */
export const chatRequestSchema = z.strictObject({
  conversationId: z.uuid().optional(),
  message: z.string().trim().min(1).max(ASSISTANT_MESSAGE_MAX_LENGTH),
});
export type ChatRequest = z.infer<typeof chatRequestSchema>;

export const ACTION_STATUSES = [
  'proposed',
  'confirmed',
  'cancelled',
  'expired',
  'undone',
  'failed',
] as const;
export const actionStatusSchema = z.enum(ACTION_STATUSES);
export type ActionStatus = z.infer<typeof actionStatusSchema>;

/** One change inside a proposal, in words and as validated arguments. */
export const actionStepSchema = z.object({
  tool: assistantWriteToolSchema,
  title: titleCardSchema,
  /** What pressing Confirm will do, built by code from the validated arguments. */
  description: z.string(),
  status: entryStatusSchema.optional(),
  episode: z.number().int().min(0).optional(),
  rating: z.number().int().min(1).max(10).optional(),
  alerts: alertChoiceSchema.optional(),
  /** After confirming: what happened to this step. */
  outcome: z.enum(['done', 'skipped', 'failed']).nullable(),
  note: z.string().nullable(),
});
export type ActionStep = z.infer<typeof actionStepSchema>;

export const assistantActionSchema = z.object({
  id: z.uuid(),
  status: actionStatusSchema,
  steps: z.array(actionStepSchema),
  createdAt: z.iso.datetime(),
  /** A proposal nobody answers lapses at this time. */
  expiresAt: z.iso.datetime(),
  /** Set while a confirmed action can still be undone. */
  undoableUntil: z.iso.datetime().nullable(),
});
export type AssistantAction = z.infer<typeof assistantActionSchema>;

export const assistantMessageSchema = z.object({
  id: z.uuid(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  createdAt: z.iso.datetime(),
  /** Real catalog titles the answer is about, rendered from the database by ID. */
  cards: z.array(titleCardSchema),
  /** Proposed or applied changes attached to this message. */
  actions: z.array(assistantActionSchema),
  /** True when the model wrote any of the text (the cards and facts are always code). */
  aiWritten: z.boolean(),
  /** True when a title reference was ambiguous: `cards` are the options to pick from. */
  clarify: z.boolean().default(false),
  /** True when the model could not give a usable answer: the app offers to report it. */
  failed: z.boolean().default(false),
});
export type AssistantMessage = z.infer<typeof assistantMessageSchema>;

/** `POST /ai/chat`. `notice` explains an answer that did not come from the model. */
export const chatResponseSchema = z.object({
  data: z.object({
    conversationId: z.uuid().nullable(),
    userMessage: assistantMessageSchema.nullable(),
    message: assistantMessageSchema,
    notice: z.enum(['not_configured', 'no_consent']).nullable(),
  }),
});
export type ChatResponse = z.infer<typeof chatResponseSchema>;

export const conversationSummarySchema = z.object({
  id: z.uuid(),
  title: z.string(),
  updatedAt: z.iso.datetime(),
});
export type ConversationSummary = z.infer<typeof conversationSummarySchema>;
export const conversationListResponseSchema = z.object({
  data: z.array(conversationSummarySchema),
});
export type ConversationListResponse = z.infer<typeof conversationListResponseSchema>;

export const conversationResponseSchema = z.object({
  data: conversationSummarySchema.extend({ messages: z.array(assistantMessageSchema) }),
});
export type ConversationResponse = z.infer<typeof conversationResponseSchema>;

/** `POST /ai/actions/:id/confirm|cancel|undo`: the action as it is now. */
export const assistantActionResponseSchema = z.object({ data: assistantActionSchema });
export type AssistantActionResponse = z.infer<typeof assistantActionResponseSchema>;

/** `POST /ai/report`: the user says an answer was not right. Only then is the text sent anywhere. */
export const reportRequestSchema = z.object({
  messageId: z.uuid(),
  note: z.string().trim().max(500).optional(),
});
export type ReportRequest = z.infer<typeof reportRequestSchema>;
