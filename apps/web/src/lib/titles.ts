import { ApiError } from '@akiba/api-client';
import {
  otherTitleNames,
  titleNameIn,
  type CatalogMeta,
  type TitleCard,
  type TitleListResponse,
} from '@akiba/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { describeError } from './errors';

let preferred: 'romaji' | 'english' | 'native' = 'romaji';

/** Set from the account's title-language setting once the profile is read (FR-ACCT-001). */
export function setTitleLanguage(language: 'romaji' | 'english' | 'native'): void {
  preferred = language;
}

/** A title's name in the user's language (romaji by default, doc 08 §8), else whatever exists. */
export function displayTitle(
  title: Pick<TitleCard, 'titleRomaji' | 'titleEnglish' | 'titleNative'>,
): string {
  return titleNameIn(title, preferred);
}

/** The other names worth showing under the main one. */
export function otherTitles(
  title: Pick<TitleCard, 'titleRomaji' | 'titleEnglish' | 'titleNative'>,
): { text: string; lang: 'en' | 'ja' | undefined }[] {
  return otherTitleNames(title, preferred);
}

// The words for the catalog's enums are shared with the mobile app.
export {
  ENTRY_LABEL,
  KIND_LABEL,
  RELATION_LABEL,
  SEASON_LABEL,
  STATUS_LABEL,
  metaLine,
} from '@akiba/shared';

// ── Loading a cursor-paginated list ───────────────────────────────────────────

export type ListState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly message: string; readonly unavailable: boolean }
  | {
      readonly phase: 'ready';
      readonly items: readonly TitleCard[];
      readonly meta: CatalogMeta;
      readonly hasMore: boolean;
      readonly loadingMore: boolean;
      readonly moreError: string | null;
    };

/**
 * How long after an answer from Akiba's own copy to ask again (each wait follows the last). The
 * server answers a search before the catalog has been asked, and finds out a few seconds later
 * whether it could be reached.
 */
const CHECK_COPY_AFTER_MS = [4_000, 8_000, 12_000];

/**
 * Load the first page of a list when `key` changes (a new search, a new filter), and further
 * pages on demand. A response for a request that has since been replaced is dropped, so a slow
 * old search can never overwrite a newer one.
 */
export function useTitleList(
  key: string,
  fetchPage: (cursor: string | undefined) => Promise<TitleListResponse>,
): { state: ListState; loadMore: () => void; retry: () => void } {
  const [state, setState] = useState<ListState>({ phase: 'loading' });
  const cursor = useRef<string | null>(null);
  const generation = useRef(0);
  const fetchRef = useRef(fetchPage);
  fetchRef.current = fetchPage;
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const mine = ++generation.current;
    cursor.current = null;
    setState({ phase: 'loading' });
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Only the label changes: the titles on screen stay where the reader is looking (FR-DISC-010).
    const checkCopy = (meta: CatalogMeta, waits: readonly number[]) => {
      const [wait, ...later] = waits;
      if (wait === undefined || meta.source !== 'cache' || meta.stale) return;
      timer = setTimeout(() => {
        fetchRef
          .current(undefined)
          .then((response) => {
            if (mine !== generation.current) return;
            if (response.meta.stale) {
              setState((current) =>
                current.phase === 'ready' ? { ...current, meta: response.meta } : current,
              );
            } else checkCopy(response.meta, later);
          })
          .catch(() => {
            // The list on screen stands; there is nothing new to say about it.
          });
      }, wait);
    };
    fetchRef
      .current(undefined)
      .then((response) => {
        if (mine !== generation.current) return;
        cursor.current = response.nextCursor;
        setState({
          phase: 'ready',
          items: response.data,
          meta: response.meta,
          hasMore: response.nextCursor !== null,
          loadingMore: false,
          moreError: null,
        });
        checkCopy(response.meta, CHECK_COPY_AFTER_MS);
      })
      .catch((error: unknown) => {
        if (mine !== generation.current) return;
        setState({
          phase: 'error',
          message: listError(error),
          unavailable: error instanceof ApiError && error.code === 'SOURCES_UNAVAILABLE',
        });
      });
    return () => {
      // Leaving the list, or a new search: a check still waiting or in flight is dropped.
      generation.current += 1;
      clearTimeout(timer);
    };
    // `attempt` re-runs the effect for "Try again".
  }, [key, attempt]);

  const loadMore = useCallback(() => {
    const next = cursor.current;
    const mine = generation.current;
    if (next === null) return;
    setState((current) =>
      current.phase === 'ready' ? { ...current, loadingMore: true, moreError: null } : current,
    );
    fetchRef
      .current(next)
      .then((response) => {
        if (mine !== generation.current) return;
        cursor.current = response.nextCursor;
        setState((current) => {
          if (current.phase !== 'ready') return current;
          const seen = new Set(current.items.map((item) => item.id));
          return {
            ...current,
            items: [...current.items, ...response.data.filter((item) => !seen.has(item.id))],
            meta: response.meta,
            hasMore: response.nextCursor !== null,
            loadingMore: false,
          };
        });
      })
      .catch((error: unknown) => {
        if (mine !== generation.current) return;
        setState((current) =>
          current.phase === 'ready'
            ? { ...current, loadingMore: false, moreError: listError(error) }
            : current,
        );
      });
  }, []);

  const retry = useCallback(() => {
    setAttempt((value) => value + 1);
  }, []);

  return { state, loadMore, retry };
}

function listError(error: unknown): string {
  if (error instanceof ApiError && error.code === 'SOURCES_UNAVAILABLE') {
    return 'The anime catalog is temporarily unavailable. Try again in a moment.';
  }
  return describeError(error).message;
}
