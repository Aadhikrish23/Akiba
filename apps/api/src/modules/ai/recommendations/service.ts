import { titleNameIn, type Recommendation, type RecommendationsResponse } from '@akiba/shared';
import type { DbClient } from '../../../db/index.js';
import { notFound } from '../../../lib/errors.js';
import { loadCards } from '../../titles/catalog.js';
import { loadCandidates, unstartedSequels } from './candidates.js';
import { scoreCandidates } from './engine.js';
import { buildTasteProfile } from './tasteProfile.js';
import type { LibraryFact, RecommendationFilters } from './types.js';

/** The "For you" picks. Rule-based, with rule-based reasons: no AI model is ever called here. */
export interface RecommendationsService {
  list(
    userId: string,
    query: {
      readonly limit: number;
      readonly mode?: 'surprise' | undefined;
    } & RecommendationFilters,
  ): Promise<RecommendationsResponse>;
  dismiss(userId: string, titleId: string): Promise<void>;
  undismiss(userId: string, titleId: string): Promise<void>;
}

export function createRecommendationsService(options: {
  readonly db: DbClient;
  readonly now?: () => Date;
}): RecommendationsService {
  const { db } = options;
  const now = options.now ?? (() => new Date());

  return {
    async list(userId, query) {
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

      // Cards come from the database by ID; a few more than asked for, in case some are hidden.
      const order = scored.map((s) => s.candidate.titleId);
      const cards = await loadCards(db, order.slice(0, query.limit + 6), userId, showAdult);
      const reasons = new Map(scored.map((s) => [s.candidate.titleId, s.reason]));
      const data: Recommendation[] = [];
      for (const title of cards) {
        const reason = reasons.get(title.id);
        if (reason === undefined) continue;
        data.push({ title, reason, source: 'engine' });
        if (data.length === query.limit) break;
      }
      return { data, meta: { state: 'ok', aiWritten: false, aiUnavailable: null, generatedAt } };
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
