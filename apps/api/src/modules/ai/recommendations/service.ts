import { createHash } from 'node:crypto';
import { titleNameIn, type Recommendation, type RecommendationsResponse } from '@akiba/shared';
import type { DbClient } from '../../../db/index.js';
import { HttpError, notFound } from '../../../lib/errors.js';
import type { Logger } from '../../../lib/logger.js';
import { loadCards } from '../../titles/catalog.js';
import type { ConsentService } from '../consent.js';
import type { ModelProvider } from '../provider/types.js';
import { ProviderError } from '../provider/types.js';
import type { UsageService } from '../usage.js';
import { loadCandidates, unstartedSequels } from './candidates.js';
import { scoreCandidates } from './engine.js';
import { buildRecommendationPrompt, RECOMMENDATION_PROMPT_VERSION } from './prompt.js';
import { buildTasteProfile } from './tasteProfile.js';
import type { LibraryFact, RecommendationFilters, ScoredCandidate } from './types.js';
import { validateRecommendationAnswer, type ValidatedPick } from './validate.js';

export interface RecommendationsService {
  /**
   * `useModel: false` never calls the model (the assistant asks for the deterministic picks and
   * words them itself, so one chat turn is one model call).
   */
  list(
    userId: string,
    query: {
      readonly limit: number;
      readonly mode?: 'surprise' | undefined;
    } & RecommendationFilters,
    options?: { readonly useModel?: boolean },
  ): Promise<RecommendationsResponse>;
  dismiss(userId: string, titleId: string): Promise<void>;
  undismiss(userId: string, titleId: string): Promise<void>;
}

/** Candidates the model sees at most (the rest of the engine's order is used as is). */
const PROMPT_CANDIDATES = 30;
const KIND = 'for_you';

export function createRecommendationsService(options: {
  readonly db: DbClient;
  readonly provider: ModelProvider | undefined;
  readonly consent: ConsentService;
  readonly usage: UsageService;
  readonly logger: Logger;
  readonly cacheHours: number;
  readonly now?: () => Date;
}): RecommendationsService {
  const { db, provider, consent, usage, logger } = options;
  const now = options.now ?? (() => new Date());

  /**
   * Ask the model (or the cache) to re-rank and re-word the engine's top candidates. Returns the
   * validated picks, or why there are none. Never throws for a model problem: the caller falls back
   * to the engine's own reasons.
   */
  async function aiPicks(
    userId: string,
    scored: readonly ScoredCandidate[],
    profile: ReturnType<typeof buildTasteProfile>,
    limit: number,
  ): Promise<
    | { picks: readonly ValidatedPick[]; model: string | null }
    | { unavailable: 'quota' | 'error' | null }
  > {
    if (provider === undefined || !(await consent.isEnabled(userId, 'recommendations'))) {
      return { unavailable: null };
    }
    const prompt = buildRecommendationPrompt({
      anchors: profile.anchors,
      topGenres: profile.topGenres,
      candidates: scored.slice(0, PROMPT_CANDIDATES).map((s) => s.candidate),
      picks: limit,
    });
    const inputHash = createHash('sha256')
      .update(`${RECOMMENDATION_PROMPT_VERSION}\n${prompt.system}\n${prompt.user}`)
      .digest('hex');

    const cached = await db.aiRecCache.findUnique({
      where: { userId_kind_inputHash: { userId, kind: KIND, inputHash } },
    });
    if (cached !== null && cached.expiresAt > now()) {
      const payload = cached.payload as { picks?: { titleId?: unknown; reason?: unknown }[] };
      const known = new Set(prompt.candidateIds.values());
      const picks = (payload.picks ?? []).flatMap((pick) =>
        typeof pick.titleId === 'string' &&
        typeof pick.reason === 'string' &&
        known.has(pick.titleId)
          ? [{ titleId: pick.titleId, reason: pick.reason }]
          : [],
      );
      if (picks.length > 0) return { picks, model: cached.model };
    }

    try {
      await usage.consume(userId);
    } catch (error) {
      if (error instanceof HttpError && error.code === 'AI_QUOTA_EXCEEDED') {
        return { unavailable: 'quota' };
      }
      throw error;
    }
    const started = Date.now();
    try {
      const result = await provider.complete({
        feature: 'recommendations',
        messages: [
          { role: 'system', content: prompt.system },
          { role: 'user', content: prompt.user },
        ],
        maxOutputTokens: Math.min(1_500, 150 + limit * 70),
      });
      await usage.record(userId, result.usage);
      const checked = validateRecommendationAnswer(result.text, prompt.candidateIds);
      // Ids and counts only: never the prompt, the answer or the reasons (doc 09 §7).
      logger.info(
        {
          feature: 'recommendations',
          model: result.model,
          promptVersion: RECOMMENDATION_PROMPT_VERSION,
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
          latencyMs: Date.now() - started,
          outcome: checked === undefined || checked.picks.length === 0 ? 'unusable' : 'ok',
          kept: checked?.picks.length ?? 0,
          rejected: checked?.rejected ?? 0,
        },
        'ai call finished',
      );
      if (checked === undefined || checked.picks.length === 0) return { unavailable: 'error' };
      const at = now();
      await db.$transaction([
        db.aiRecCache.deleteMany({ where: { userId, expiresAt: { lt: at } } }),
        db.aiRecCache.upsert({
          where: { userId_kind_inputHash: { userId, kind: KIND, inputHash } },
          create: {
            userId,
            kind: KIND,
            inputHash,
            payload: { picks: checked.picks.map((pick) => ({ ...pick })) },
            model: result.model,
            generatedAt: at,
            expiresAt: new Date(at.getTime() + options.cacheHours * 3_600_000),
          },
          update: {
            payload: { picks: checked.picks.map((pick) => ({ ...pick })) },
            model: result.model,
            generatedAt: at,
            expiresAt: new Date(at.getTime() + options.cacheHours * 3_600_000),
          },
        }),
      ]);
      return { picks: checked.picks, model: result.model };
    } catch (error) {
      // A call that never produced an answer is not charged.
      await usage.refund(userId).catch(() => undefined);
      logger.warn(
        {
          feature: 'recommendations',
          outcome: 'failed',
          kind: error instanceof ProviderError ? error.kind : 'internal',
          latencyMs: Date.now() - started,
        },
        'ai call failed; using the deterministic reasons',
      );
      return { unavailable: 'error' };
    }
  }

  return {
    async list(userId, query, listOptions = {}) {
      const generatedAt = now().toISOString();
      const user = await db.user.findUnique({
        where: { id: userId },
        select: { showAdult: true, titleLanguage: true },
      });
      const language = user?.titleLanguage ?? 'romaji';
      const showAdult = user?.showAdult === true;

      const entries = await db.libraryEntry.findMany({
        where: { userId, removedAt: null },
        select: {
          titleId: true,
          status: true,
          rating: true,
          isFavorite: true,
          title: {
            select: {
              titleRomaji: true,
              titleEnglish: true,
              titleNative: true,
              seasonYear: true,
              genres: { select: { genre: { select: { name: true } } } },
              studios: { select: { studio: { select: { name: true } } } },
            },
          },
        },
      });
      const library: LibraryFact[] = entries.map((entry) => ({
        titleId: entry.titleId,
        name: titleNameIn(entry.title, language),
        year: entry.title.seasonYear,
        status: entry.status,
        rating: entry.rating,
        isFavorite: entry.isFavorite,
        genres: entry.title.genres.map((link) => link.genre.name).sort(),
        studios: entry.title.studios.map((link) => link.studio.name).sort(),
      }));
      const profile = buildTasteProfile(library);
      const empty = (state: 'not_enough_data' | 'ok'): RecommendationsResponse => ({
        data: [],
        meta: { state, aiWritten: false, aiUnavailable: null, generatedAt },
      });
      if (!profile.hasSignal) return empty('not_enough_data');

      const dismissed = await db.aiDismissal.findMany({
        where: { userId },
        select: { titleId: true },
      });
      const candidates = await loadCandidates(db, {
        excludeIds: [...library.map((entry) => entry.titleId), ...dismissed.map((d) => d.titleId)],
        topGenres: profile.topGenres,
        anchors: profile.anchors,
        showAdult,
        language,
        filters: { format: query.format, status: query.status, genre: query.genre },
      });
      let scored = scoreCandidates(candidates, profile);
      const surprise = query.mode === 'surprise';
      if (surprise) {
        const skip = await unstartedSequels(
          db,
          scored.map((s) => s.candidate.titleId),
          library.filter((entry) => entry.status === 'completed').map((entry) => entry.titleId),
        );
        scored = scored.filter((s) => !skip.has(s.candidate.titleId));
      }
      if (scored.length === 0) return empty('ok');

      const ai =
        surprise || listOptions.useModel === false
          ? { unavailable: null }
          : await aiPicks(userId, scored, profile, query.limit);
      const aiReason = new Map<string, string>();
      const order: string[] = [];
      if ('picks' in ai) {
        for (const pick of ai.picks) {
          aiReason.set(pick.titleId, pick.reason);
          order.push(pick.titleId);
        }
      }
      for (const s of scored)
        if (!aiReason.has(s.candidate.titleId)) order.push(s.candidate.titleId);

      const engineReason = new Map(scored.map((s) => [s.candidate.titleId, s.reason]));
      // Cards come from the database by ID; a few more than asked for, in case some are hidden.
      const cards = await loadCards(db, order.slice(0, query.limit + 6), userId, showAdult);
      const data: Recommendation[] = [];
      for (const title of cards) {
        const written = aiReason.get(title.id);
        const reason = written ?? engineReason.get(title.id);
        if (reason === undefined) continue;
        data.push({ title, reason, source: written === undefined ? 'engine' : 'ai' });
        if (data.length === query.limit) break;
      }
      return {
        data,
        meta: {
          state: 'ok',
          aiWritten: data.some((item) => item.source === 'ai'),
          aiUnavailable: 'unavailable' in ai ? ai.unavailable : null,
          generatedAt,
        },
      };
    },

    async dismiss(userId, titleId) {
      const exists = await db.title.findUnique({ where: { id: titleId }, select: { id: true } });
      if (exists === null) throw notFound();
      await db.aiDismissal.createMany({ data: [{ userId, titleId }], skipDuplicates: true });
    },

    async undismiss(userId, titleId) {
      await db.aiDismissal.deleteMany({ where: { userId, titleId } });
    },
  };
}
