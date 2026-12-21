import type { Recommendation, RecommendationsResponse } from '@akiba/shared';
import { useEffect, useRef, useState } from 'react';
import { Link } from '../lib/router';
import { useAuth } from '../auth/AuthContext';
import { describeError } from '../lib/errors';
import { flyToLibrary, reducedMotion } from '../lib/motion';
import { stockFor } from '../lib/stock';
import { displayTitle } from '../lib/titles';

const MOODS = ['Comedy', 'Action', 'Romance', 'Drama', 'Mystery', 'Fantasy'] as const;
/** Posters that go past before the reel stops on the pick. */
const RUN = 18;

type Spin =
  | { readonly phase: 'loading' }
  | { readonly phase: 'none'; readonly message: string }
  | {
      readonly phase: 'rolling' | 'landed';
      readonly pick: Recommendation;
      readonly reel: readonly Recommendation[];
      readonly turn: number;
    };

const any = <T,>(list: readonly T[]): T => list[Math.floor(Math.random() * list.length)] as T;

function Poster({ item, win }: { item: Recommendation; win: boolean }) {
  const { title } = item;
  return title.coverUrl === null ? (
    <span data-win={win ? '' : undefined} style={{ background: stockFor(title) }} />
  ) : (
    <img data-win={win ? '' : undefined} src={title.coverUrl} alt="" />
  );
}

/**
 * "Surprise me": one pick from the same engine as "For you", never from the model, so it costs no
 * quota. A reel of posters stops on it and a ticket prints; keeping the ticket adds the show to
 * Plan to watch.
 */
export function SurpriseMe({ unavailable = false }: { unavailable?: boolean }) {
  const { client } = useAuth();
  const [mood, setMood] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [spin, setSpin] = useState<Spin>({ phase: 'loading' });
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  const [saving, setSaving] = useState(false);
  /** The last ticket kept: said again on the page once the dialog is closed. */
  const [lastKept, setLastKept] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const reel = useRef<HTMLDivElement>(null);
  const pool = useRef<RecommendationsResponse | null>(null);
  const last = useRef<string | null>(null);
  const turn = useRef(0);

  const roll = async () => {
    setProblem(null);
    const asked = ++turn.current;
    try {
      if (pool.current === null) {
        setSpin({ phase: 'loading' });
        const response = await client.ai.recommendations({
          limit: 24,
          mode: 'surprise',
          ...(mood === null ? {} : { genre: [mood] }),
        });
        if (asked !== turn.current) return;
        pool.current = response;
      }
      const { data, meta } = pool.current;
      const left = data.filter((item) => !kept.has(item.title.id));
      if (left.length === 0) {
        setSpin({
          phase: 'none',
          message:
            meta.state === 'not_enough_data'
              ? 'Add or rate a few shows first, so there is something to go on.'
              : mood === null
                ? 'Nothing new to suggest right now.'
                : `Nothing new in ${mood} right now. Try another mood.`,
        });
        return;
      }
      // Series first: a one-episode film is a poor "surprise" unless nothing else is left.
      const series = left.filter(
        (item) => item.title.format !== 'MOVIE' && item.title.episodesTotal !== 1,
      );
      const from = series.length > 0 ? series : left;
      const others = from.filter((item) => item.title.id !== last.current);
      const pick = any(others.length > 0 ? others : from);
      last.current = pick.title.id;
      setSpin({
        phase: reducedMotion() ? 'landed' : 'rolling',
        pick,
        reel: [...Array.from({ length: RUN }, () => any(data)), pick, any(data), any(data)],
        turn: asked,
      });
    } catch (error) {
      if (asked === turn.current) {
        setSpin({ phase: 'none', message: describeError(error).message });
      }
    }
  };

  useEffect(() => {
    const box = dialog.current;
    if (!open || box === null) return;
    // showModal gives the focus trap and Escape; the attribute is the fallback without it.
    if (typeof box.showModal === 'function') box.showModal();
    else box.setAttribute('open', '');
  }, [open]);

  const rolling = spin.phase === 'rolling' ? spin.turn : null;
  useEffect(() => {
    if (rolling === null) return;
    const strip = reel.current;
    const win = strip?.querySelector<HTMLElement>('[data-win]');
    const land = () => {
      setSpin((current) =>
        current.phase === 'rolling' ? { ...current, phase: 'landed' } : current,
      );
    };
    if (!strip || !win || typeof strip.animate !== 'function') {
      land();
      return;
    }
    const run = strip.animate(
      [{ transform: 'translateX(0)' }, { transform: `translateX(${-win.offsetLeft}px)` }],
      { duration: 2200, easing: 'cubic-bezier(0.08, 0.7, 0.1, 1)', fill: 'forwards' },
    );
    run.onfinish = land;
    return () => {
      run.onfinish = null;
      run.cancel();
    };
  }, [rolling]);

  // Without the animation the reel still has to sit on the pick.
  useEffect(() => {
    if (spin.phase !== 'landed') return;
    const strip = reel.current;
    const win = strip?.querySelector<HTMLElement>('[data-win]');
    if (strip && win) strip.style.transform = `translateX(${-win.offsetLeft}px)`;
  }, [spin]);

  const close = () => {
    turn.current += 1;
    setOpen(false);
  };

  const keep = async (item: Recommendation, button: HTMLElement) => {
    setSaving(true);
    setProblem(null);
    try {
      await client.library.add(item.title.id, 'planned');
      flyToLibrary(button);
      setKept((current) => new Set(current).add(item.title.id));
      setLastKept(displayTitle(item.title));
    } catch (error) {
      setProblem(describeError(error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <section aria-labelledby="surprise-heading" className="box-office">
      <h2 id="surprise-heading" className="h-section">
        Surprise me
      </h2>
      <p className="max-w-[44ch]">
        Don’t know what to watch? One pick from your taste. Pick a mood if you like.
      </p>
      <div role="group" aria-label="Mood" className="flex flex-wrap justify-center gap-2">
        {[null, ...MOODS].map((name) => (
          <button
            key={name ?? 'any'}
            type="button"
            className="box-office__chip"
            aria-pressed={mood === name}
            onClick={() => {
              setMood(name);
              pool.current = null;
            }}
          >
            {name ?? 'Anything'}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="box-office__go"
        disabled={unavailable}
        aria-describedby={unavailable ? 'surprise-off' : undefined}
        onClick={() => {
          setOpen(true);
          void roll();
        }}
      >
        Print me a ticket
      </button>
      {unavailable && (
        <p id="surprise-off" className="text-sm">
          Surprise me needs a connection, and Akiba cannot be reached right now.
        </p>
      )}
      {lastKept !== null && !open && (
        <p role="status" className="box-office__kept">
          Kept: {lastKept} is in Plan to watch.{' '}
          <Link to="/shelf" className="underline underline-offset-4">
            See it on your Shelf
          </Link>
        </p>
      )}

      {open && (
        <dialog ref={dialog} className="surprise" aria-label="Your surprise pick" onClose={close}>
          {spin.phase === 'loading' && <p role="status">Finding something…</p>}
          {spin.phase === 'none' && <p role="status">{spin.message}</p>}
          {(spin.phase === 'rolling' || spin.phase === 'landed') && (
            <>
              <div className="surprise__window" aria-hidden="true">
                <div
                  key={spin.turn}
                  ref={reel}
                  className="surprise__reel"
                  data-done={spin.phase === 'landed'}
                >
                  {spin.reel.map((item, index) => (
                    <Poster key={index} item={item} win={index === RUN} />
                  ))}
                </div>
              </div>
              <div aria-live="polite">
                {spin.phase === 'landed' && (
                  <div className="surprise__ticket">
                    <h3 className="h-sub">
                      <Link to={`/title/${spin.pick.title.id}`} className="underline">
                        {displayTitle(spin.pick.title)}
                      </Link>
                    </h3>
                    <p className="text-sm">
                      {/* The picks for a mood are asked for by genre, so this is why it fits. */}
                      {mood === null
                        ? spin.pick.reason
                        : `It fits your ${mood} mood: ${mood} is one of its genres. ${spin.pick.reason}`}
                    </p>
                    {kept.has(spin.pick.title.id) ? (
                      <p role="status" className="box-office__kept">
                        Kept. It is in Plan to watch.{' '}
                        <Link to="/shelf" className="underline underline-offset-4">
                          See it on your Shelf
                        </Link>
                      </p>
                    ) : (
                      <button
                        type="button"
                        className="box-office__go"
                        disabled={saving}
                        onClick={(event) => void keep(spin.pick, event.currentTarget)}
                      >
                        Keep ticket
                      </button>
                    )}
                    {problem !== null && <p role="alert">{problem}</p>}
                  </div>
                )}
              </div>
            </>
          )}
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            {spin.phase !== 'loading' && (
              <button
                type="button"
                className="box-office__chip"
                disabled={spin.phase === 'rolling' || saving}
                onClick={() => void roll()}
              >
                Spin again
              </button>
            )}
            <button
              type="button"
              className="box-office__chip"
              onClick={() => {
                // close() hands focus back to the button that opened it.
                if (typeof dialog.current?.close === 'function') dialog.current.close();
                else close();
              }}
            >
              Close
            </button>
          </div>
        </dialog>
      )}
    </section>
  );
}
