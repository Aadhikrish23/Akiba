import type { Notification } from '@akiba/shared';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { ApiError } from '@akiba/api-client';
import { Link, useSearchParams } from '../lib/router';
import { useAuth } from '../auth/AuthContext';
import { AutoLoad } from '../components/AutoLoad';
import { DepHead, DepRow, pad } from '../components/DepRow';
import { MonthBoard, ViewToggle } from '../components/MonthBoard';
import { useLogEpisode } from '../components/ScheduleParts';
import { Button, Notice } from '../components/ui';
import { describeError } from '../lib/errors';
import { useInbox } from '../lib/inbox';
import { reducedMotion } from '../lib/motion';
import { usePageTitle } from '../lib/page';
import {
  DAY_NAMES,
  accountZone,
  addDays,
  addMonths,
  daysBetween,
  mondayOfDate,
  monthGrid,
  monthParam,
  nextAiringDay,
  parseMonthParam,
  sameDate,
  slotsByDay,
  todayIn,
  useSchedule,
  type CalendarDate,
  type PlacedSlot,
} from '../lib/schedule';
import { displayTitle } from '../lib/titles';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DAY_WORDS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

/** "3 d ago", "20 h ago", "12 min ago". */
export function agoText(iso: string, now: Date): string {
  const minutes = Math.max(0, Math.round((now.getTime() - Date.parse(iso)) / 60_000));
  if (minutes < 60) return `${Math.max(1, minutes)} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

function timeIn(now: Date, zone: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
      timeZone: zone,
    }).format(now);
  } catch {
    return `${pad(now.getHours())}:${pad(now.getMinutes())}`;
  }
}

/** The time now, ticking every 15 seconds. */
function useNow(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(new Date());
    }, 15_000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return now;
}

/** The split-flap clock in the corner: a digit that changes flips over. */
function FlipClock({ text, zone }: { text: string; zone: string }) {
  const last = useRef(text);
  const before = last.current;
  useEffect(() => {
    last.current = text;
  }, [text]);
  const calm = reducedMotion();
  const place = zone.replace(/_/g, ' ');
  return (
    <div className="flaps-wrap">
      <p
        className="flaps"
        role="img"
        aria-label={`Time now ${text}`}
        title={`Time now in ${place}`}
      >
        {[...text].map((char, index) => (
          <span
            // The key changes with the digit, so a new digit mounts and plays its flip.
            key={`${index}-${char}`}
            aria-hidden="true"
            className={`flap${char === ':' ? ' flap--sep' : ''}${
              !calm && before[index] !== char ? ' flap--flip' : ''
            }`}
          >
            {char}
          </span>
        ))}
      </p>
      <small className="flaps__zone">Now in {place}</small>
    </div>
  );
}

/**
 * On air (FR-NOTE-003 and the schedule together): what has aired for you and waits, with a +1
 * or "mark as read" on each, and the week's departures board in broadcast time, with today's
 * "now" line and a +1 on everything that has aired. Shows on a break are listed under it.
 */
export function OnAirPage() {
  usePageTitle('On air');
  const { profile } = useAuth();
  const { zone, fromBrowser } = accountZone(profile?.timeZone);
  const now = useNow();
  const today = todayIn(now, zone);
  const thisMonday = mondayOfDate(today);

  // The last two weeks, so an episode in the waiting list can be logged from where it aired.
  const recent = useSchedule(addDays(thisMonday, -7), 2);
  const [offset, setOffset] = useState(0);
  const boardMonday = addDays(thisMonday, 7 * offset);

  // Week or month, and which month, live in the address (?view=month&m=2026-12): reload and Back work.
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'month' ? 'month' : 'week';
  const asked = parseMonthParam(params.get('m'));
  const monthY = asked?.y ?? today.y;
  const monthM = asked?.m ?? today.m;
  const month = useMemo<CalendarDate>(() => ({ y: monthY, m: monthM, d: 1 }), [monthY, monthM]);
  const grid = useMemo(() => monthGrid(month), [month]);
  const thisMonth = today.y === month.y && today.m === month.m;
  // The day chosen in the month grid, and the day to open when the week view comes back.
  const [monthPick, setMonthPick] = useState<CalendarDate | null>(null);
  const [weekDay, setWeekDay] = useState<number | null>(null);

  // One schedule load serves whichever view is on screen: a week, or the whole month grid.
  const board = useSchedule(
    view === 'month' ? grid.start : boardMonday,
    view === 'month' ? grid.weeks : 1,
  );

  const toggled = useRef(false);
  useEffect(() => {
    // The button that was pressed leaves with the old view: keep focus on the same control.
    if (!toggled.current) return;
    toggled.current = false;
    document.getElementById(`view-${view}`)?.focus();
  }, [view]);
  const changeView = (next: 'week' | 'month') => {
    toggled.current = true;
    if (next === 'month') {
      const target = offset === 0 ? today : addDays(boardMonday, 3);
      setMonthPick(null);
      setParams({ view: 'month', m: monthParam({ y: target.y, m: target.m, d: 1 }) });
      return;
    }
    const target =
      monthPick !== null && monthPick.y === month.y && monthPick.m === month.m
        ? monthPick
        : thisMonth
          ? today
          : month;
    const monday = mondayOfDate(target);
    setOffset(daysBetween(thisMonday, monday) / 7);
    setWeekDay(daysBetween(monday, target));
    setParams({});
  };
  const stepMonth = (by: number) => {
    setMonthPick(null);
    setParams({ view: 'month', m: monthParam(addMonths(month, by)) });
  };
  const monthToday = useCallback(() => {
    setMonthPick(null);
    setParams(
      { view: 'month', m: monthParam({ y: today.y, m: today.m, d: 1 }) },
      { replace: thisMonth },
    );
  }, [setParams, today.y, today.m, thisMonth]);
  const setBoth = useCallback(
    (entryId: string, value: number) => {
      recent.setEntryProgress(entryId, value);
      board.setEntryProgress(entryId, value);
    },
    [recent, board],
  );
  const { log, error, announce } = useLogEpisode((slot) => board.progressOf(slot), setBoth);

  return (
    <div className="onair grid gap-10">
      <header className="onair__head">
        <div className="grid gap-3">
          <h1 className="onair__title">
            <span className="onair__lamp" aria-hidden="true" />
            On air
          </h1>
        </div>
        <FlipClock text={timeIn(now, zone)} zone={zone} />
      </header>

      <p role="status" className="sr-only">
        {announce}
      </p>
      {error !== null && <Notice tone="error">{error}</Notice>}

      <Waiting
        now={now}
        slots={recent.load.phase === 'ready' ? recent.load.slots : []}
        progressOf={recent.progressOf}
        setProgress={setBoth}
      />

      {view === 'month' ? (
        <MonthBoard
          now={now}
          zone={zone}
          fromBrowser={fromBrowser}
          today={today}
          month={month}
          load={board.load}
          progressOf={board.progressOf}
          onLog={(slot) => void log(slot)}
          retry={board.retry}
          picked={monthPick}
          setPicked={setMonthPick}
          onStep={stepMonth}
          onToday={monthToday}
          toggle={<ViewToggle view={view} onChange={changeView} />}
        />
      ) : (
        <Board
          now={now}
          zone={zone}
          fromBrowser={fromBrowser}
          today={today}
          monday={boardMonday}
          offset={offset}
          setOffset={setOffset}
          initialDay={weekDay}
          load={board.load}
          progressOf={board.progressOf}
          onLog={(slot) => void log(slot)}
          retry={board.retry}
          toggle={<ViewToggle view={view} onChange={changeView} />}
        />
      )}

      {board.load.phase === 'ready' && board.load.onBreak.length > 0 && (
        <section aria-labelledby="break-heading" className="grid gap-4">
          <h2 id="break-heading" className="onair__h2">
            Waiting on a date
          </h2>
          <ul className="onair__breaks">
            {board.load.onBreak.map((show) => (
              <li key={show.entryId}>
                <Link to={`/title/${show.title.id}`} className="font-bold underline-offset-4">
                  {displayTitle(show.title)}
                </Link>
                <span className="text-mute text-sm">
                  On a break · next episode date not announced
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/** Where earlier versions kept cleared schedule cards: this browser only. Moved to the account once. */
const DISMISSED_KEY = 'akiba.onair.dismissed';

type WaitState =
  | { readonly phase: 'loading' }
  | { readonly phase: 'error'; readonly message: string }
  | {
      readonly phase: 'ready';
      readonly items: readonly Notification[];
      readonly cursor: string | null;
      readonly loadingMore: boolean;
      /** The last try at another page failed: the button comes back instead of loading by itself. */
      readonly moreFailed?: boolean;
    };

const newestFirst = (a: Notification, b: Notification): number =>
  b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id);

/** A card made from the schedule (no notification yet) has this id until the account records it. */
const SCHEDULED = 'sched:';
const keyOf = (item: Notification): string => `${item.title.id}:${item.episode.number}`;

/**
 * "Waiting for you": the inbox of aired episodes. +1 logs the episode (when it is the next one for
 * you) and clears it; Mark as read clears it without logging; Remove takes it off the list (it stays
 * under "Show read", where Restore brings it back). An aired, unwatched episode with no notification
 * is listed from the schedule too, and clearing it is saved on the account like any other, so every
 * device agrees. Every change shows at once and goes back, with a message, if the server refuses it.
 */
function Waiting({
  now,
  slots,
  progressOf,
  setProgress,
}: {
  now: Date;
  slots: readonly PlacedSlot[];
  progressOf: (slot: PlacedSlot) => number;
  setProgress: (entryId: string, value: number) => void;
}) {
  const { client, profile } = useAuth();
  const { unread, refresh, setUnread } = useInbox();
  const [showRead, setShowRead] = useState(false);
  const [state, setState] = useState<WaitState>({ phase: 'loading' });
  const [problem, setProblem] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');
  const [busyAll, setBusyAll] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  // Schedule cards just cleared here, until the account's answer is in (and put back if it fails).
  const [clearing, setClearing] = useState<ReadonlySet<string>>(new Set());
  // Every notification the server has for an episode (read or not), so an episode that has one is
  // never listed a second time from the schedule.
  const [noted, setNoted] = useState<ReadonlySet<string> | null>(null);
  const generation = useRef(0);

  // Once: what an older version kept in this browser goes to the account, then it is forgotten here.
  const migrated = useRef(false);
  useEffect(() => {
    if (migrated.current) return;
    migrated.current = true;
    let keys: string[];
    try {
      const raw: unknown = JSON.parse(window.localStorage.getItem(DISMISSED_KEY) ?? '[]');
      keys = Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string') : [];
    } catch {
      keys = [];
    }
    if (keys.length === 0) {
      try {
        window.localStorage.removeItem(DISMISSED_KEY);
      } catch {
        // Nothing to clear.
      }
      return;
    }
    void Promise.allSettled(
      keys.slice(-200).map((key) => {
        const [titleId = '', episode = ''] = key.split(':');
        return client.inbox.dismissEpisode({ titleId, episode: Number(episode) });
      }),
    ).then((results) => {
      // A refusal (the title left the shelf, say) will not succeed later either; a network failure
      // keeps the list for the next visit.
      const offline = results.some(
        (result) =>
          result.status === 'rejected' &&
          !(result.reason instanceof ApiError && result.reason.status < 500),
      );
      if (!offline) {
        try {
          window.localStorage.removeItem(DISMISSED_KEY);
        } catch {
          // Nothing to clear.
        }
      }
      setAttempt((value) => value + 1);
    });
  }, [client]);

  useEffect(() => {
    const mine = ++generation.current;
    setState({ phase: 'loading' });
    client.inbox
      .list(showRead ? {} : { unread: true })
      .then((page) => {
        if (mine === generation.current)
          setState({
            phase: 'ready',
            items: page.data,
            cursor: page.nextCursor,
            loadingMore: false,
          });
      })
      .catch((caught: unknown) => {
        if (mine === generation.current)
          setState({ phase: 'error', message: describeError(caught).message });
      });
    refresh();
  }, [client, showRead, attempt, refresh]);

  useEffect(() => {
    setNoted(null);
  }, [attempt]);

  const loadMore = () => {
    if (state.phase !== 'ready' || state.cursor === null || state.loadingMore) return;
    const { cursor } = state;
    setState({ ...state, loadingMore: true, moreFailed: false });
    client.inbox
      .list({ ...(showRead ? {} : { unread: true }), cursor })
      .then((page) => {
        setState((current) =>
          current.phase === 'ready'
            ? {
                phase: 'ready',
                items: [
                  ...current.items,
                  ...page.data.filter((item) => !current.items.some((have) => have.id === item.id)),
                ],
                cursor: page.nextCursor,
                loadingMore: false,
              }
            : current,
        );
      })
      .catch((caught: unknown) => {
        setProblem(describeError(caught).message);
        setState((current) =>
          current.phase === 'ready'
            ? { ...current, loadingMore: false, moreFailed: true }
            : current,
        );
      });
  };

  const serverItems = useMemo(() => (state.phase === 'ready' ? state.items : []), [state]);
  // Aired, not yet watched, and no notification for it (alerts off, or none made): the earliest such
  // episode of each show being Watched, so a user who is behind is still nudged.
  const candidates = useMemo<PlacedSlot[]>(() => {
    if (state.phase !== 'ready') return [];
    const have = new Set(serverItems.map((item) => `${item.title.id}:${item.episode.number}`));
    const first = new Map<string, PlacedSlot>();
    for (const slot of slots) {
      if (slot.entryStatus !== 'watching') continue;
      if (Date.parse(slot.airsAt) > now.getTime() || progressOf(slot) >= slot.episode) continue;
      if (have.has(`${slot.title.id}:${slot.episode}`)) continue;
      if (clearing.has(`${slot.title.id}:${slot.episode}`)) continue;
      const kept = first.get(slot.entryId);
      if (kept === undefined || slot.episode < kept.episode) first.set(slot.entryId, slot);
    }
    return [...first.values()];
  }, [state.phase, serverItems, slots, now, progressOf, clearing]);
  // Before listing one, ask the server for every notification (read ones too): an episode that has
  // one, which was read or removed there, must not come back as a card from the schedule.
  const needNoted = candidates.length > 0 && noted === null;
  useEffect(() => {
    if (!needNoted) return;
    let live = true;
    client.inbox
      .list({})
      .then((page) => {
        if (live)
          setNoted(new Set(page.data.map((item) => `${item.title.id}:${item.episode.number}`)));
      })
      .catch(() => {
        if (live) setNoted(new Set());
      });
    return () => {
      live = false;
    };
  }, [client, needNoted]);
  const scheduled = useMemo<Notification[]>(
    () =>
      noted === null
        ? []
        : candidates
            .filter((slot) => !noted.has(`${slot.title.id}:${slot.episode}`))
            .map((slot) => ({
              id: `${SCHEDULED}${slot.title.id}:${slot.episode}`,
              kind: 'episode_aired' as const,
              createdAt: slot.airsAt,
              readAt: null,
              episode: { number: slot.episode, airsAt: slot.airsAt },
              title: slot.title,
            })),
    [candidates, noted],
  );
  const items = useMemo(
    () => (scheduled.length === 0 ? serverItems : [...serverItems, ...scheduled].sort(newestFirst)),
    [serverItems, scheduled],
  );
  const waitingCount = (unread ?? 0) + scheduled.length;

  const readCount = items.filter((item) => item.readAt !== null).length;
  // More than one to bring back (a further page may hold the others).
  const canRestoreAll =
    showRead &&
    state.phase === 'ready' &&
    (readCount > 1 || (readCount > 0 && state.cursor !== null));

  // Focus: when a card is cleared the keyboard user lands on the next card, or the heading.
  const root = useRef<HTMLElement>(null);
  const pending = useRef<{ keep: string; next: string | null } | null>(null);
  const focusAfter = (item: Notification, keepFocusOn = false) => {
    const at = items.findIndex((have) => have.id === item.id);
    const near = items[at + 1] ?? items[at - 1];
    pending.current = { keep: keepFocusOn ? item.id : '', next: near?.id ?? null };
  };
  const focusHeading = () => {
    root.current?.querySelector<HTMLElement>('#waiting-heading')?.focus();
  };
  useEffect(() => {
    const wanted = pending.current;
    if (wanted === null) return;
    pending.current = null;
    const card = (id: string | null) =>
      id === null
        ? null
        : Array.from(root.current?.querySelectorAll<HTMLElement>('[data-wid]') ?? []).find(
            (el) => el.dataset['wid'] === id,
          );
    const target =
      card(wanted.keep)?.querySelector<HTMLElement>('button:not([disabled]), a') ??
      card(wanted.next)?.querySelector<HTMLElement>('button:not([disabled]), a') ??
      root.current?.querySelector<HTMLElement>('#waiting-heading');
    target?.focus();
  }, [items]);

  /** Show `item` as it now is on the server: replace it, or add it when it was not listed. */
  const putBack = (item: Notification) => {
    setState((current) =>
      current.phase !== 'ready'
        ? current
        : current.items.some((have) => have.id === item.id)
          ? { ...current, items: current.items.map((have) => (have.id === item.id ? item : have)) }
          : { ...current, items: [...current.items, item].sort(newestFirst) },
    );
    refresh();
  };
  const takeAway = (item: Notification, readAt: string) => {
    setState((current) =>
      current.phase === 'ready'
        ? {
            ...current,
            items: showRead
              ? current.items.map((have) => (have.id === item.id ? { ...have, readAt } : have))
              : current.items.filter((have) => have.id !== item.id),
          }
        : current,
    );
  };

  /**
   * Clears a card from the schedule: at once, then the account records it (a read notification),
   * so it is cleared everywhere. On failure the card is back, with a message.
   */
  const clearScheduled = (item: Notification, said: string, failed: string) => {
    const key = keyOf(item);
    focusAfter(item);
    setClearing((have) => new Set(have).add(key));
    client.inbox
      .dismissEpisode({ titleId: item.title.id, episode: item.episode.number })
      .then((saved) => {
        setNoted((have) => (have === null ? have : new Set(have).add(key)));
        setClearing((have) => {
          const next = new Set(have);
          next.delete(key);
          return next;
        });
        if (showRead) putBack(saved);
        setAnnounce(said);
      })
      .catch((caught: unknown) => {
        setClearing((have) => {
          const next = new Set(have);
          next.delete(key);
          return next;
        });
        setProblem(`${describeError(caught).message} ${failed}`);
      });
  };

  const markRead = (item: Notification, said?: string) => {
    if (item.readAt !== null) return;
    setProblem(null);
    const text =
      said ?? `Marked episode ${item.episode.number} of ${displayTitle(item.title)} as read.`;
    if (item.id.startsWith(SCHEDULED)) {
      clearScheduled(item, text, 'It was not marked as read.');
      return;
    }
    focusAfter(item);
    takeAway(item, new Date().toISOString());
    setUnread((count) => (count === null ? count : Math.max(0, count - 1)));
    client.inbox
      .markRead(item.id)
      .then(() => {
        setAnnounce(text);
      })
      .catch((caught: unknown) => {
        setProblem(`${describeError(caught).message} It was not marked as read.`);
        putBack(item);
      });
  };

  const slotFor = (item: Notification) =>
    slots.find((slot) => slot.title.id === item.title.id && slot.episode === item.episode.number);

  /** Puts a read card back among the unread ones (the account has it as unread again). */
  const restore = (item: Notification) => {
    setProblem(null);
    pending.current = { keep: item.id, next: null };
    putBack({ ...item, readAt: null });
    setUnread((count) => (count === null ? count : count + 1));
    client.inbox
      .markUnread(item.id)
      .then(() => {
        setAnnounce(
          `Episode ${item.episode.number} of ${displayTitle(item.title)} is back in the list.`,
        );
      })
      .catch((caught: unknown) => {
        setProblem(`${describeError(caught).message} It was not restored.`);
        putBack(item);
      });
  };

  /**
   * Every read card back to unread, those on pages not loaded yet included. They change at once;
   * the ones the server refuses go back to read, and a message says how many.
   */
  const restoreAll = async () => {
    if (state.phase !== 'ready') return;
    setBusyAll(true);
    setProblem(null);
    focusHeading();
    let all = state.items;
    try {
      let { cursor } = state;
      while (cursor !== null) {
        const page = await client.inbox.list({ cursor });
        all = [...all, ...page.data.filter((item) => !all.some((have) => have.id === item.id))];
        cursor = page.nextCursor;
      }
    } catch (caught) {
      setProblem(`${describeError(caught).message} Nothing was restored.`);
      setBusyAll(false);
      return;
    }
    const read = all.filter((item) => item.readAt !== null);
    setState({
      phase: 'ready',
      items: all.map((item) => ({ ...item, readAt: null })),
      cursor: null,
      loadingMore: false,
    });
    setUnread((count) => (count === null ? count : count + read.length));
    const refused: Notification[] = [];
    let reason = '';
    // A few at a time, so a long list is not one burst of requests.
    for (let from = 0; from < read.length; from += 5) {
      const batch = read.slice(from, from + 5);
      const results = await Promise.allSettled(
        batch.map((item) => client.inbox.markUnread(item.id)),
      );
      results.forEach((result, index) => {
        const item = batch[index];
        if (result.status === 'fulfilled' || item === undefined) return;
        refused.push(item);
        reason = describeError(result.reason).message;
      });
    }
    refused.forEach(putBack);
    refresh();
    const done = read.length - refused.length;
    if (done > 0) setAnnounce(`Restored ${done} ${done === 1 ? 'episode' : 'episodes'}.`);
    if (refused.length > 0)
      setProblem(
        `${reason} ${refused.length} ${refused.length === 1 ? 'episode was' : 'episodes were'} not restored.`,
      );
    setBusyAll(false);
  };

  /**
   * Remove takes a card off the list. An episode you still have not watched would come back from the
   * schedule if its notification were deleted, so that one is kept as read (Restore finds it under
   * "Show read"); any other notification is deleted for good.
   */
  const remove = (item: Notification) => {
    setProblem(null);
    const said = `Removed episode ${item.episode.number} of ${displayTitle(item.title)} from Waiting.`;
    if (item.id.startsWith(SCHEDULED)) {
      clearScheduled(item, said, 'It was not removed.');
      return;
    }
    const slot = slotFor(item);
    if (slot !== undefined && slot.entryStatus === 'watching' && progressOf(slot) < slot.episode) {
      if (item.readAt !== null) {
        setAnnounce(said);
        return;
      }
      focusAfter(item);
      takeAway(item, new Date().toISOString());
      setUnread((count) => (count === null ? count : Math.max(0, count - 1)));
      client.inbox
        .markRead(item.id)
        .then(() => {
          setAnnounce(said);
        })
        .catch((caught: unknown) => {
          setProblem(`${describeError(caught).message} It was not removed.`);
          putBack(item);
        });
      return;
    }
    focusAfter(item);
    setState((current) =>
      current.phase === 'ready'
        ? { ...current, items: current.items.filter((have) => have.id !== item.id) }
        : current,
    );
    if (item.readAt === null)
      setUnread((count) => (count === null ? count : Math.max(0, count - 1)));
    client.inbox
      .remove(item.id)
      .then(() => {
        setAnnounce(said);
      })
      .catch((caught: unknown) => {
        setProblem(`${describeError(caught).message} It was not removed.`);
        putBack(item);
      });
  };

  const plusOne = (item: Notification, slot: PlacedSlot) => {
    const before = progressOf(slot);
    setProblem(null);
    setBusy(item.id);
    setProgress(slot.entryId, before + 1);
    client.library
      .progress(slot.entryId, { delta: 1 })
      .then((result) => {
        setProgress(slot.entryId, result.data.progress);
        markRead(item, `${displayTitle(item.title)}: episode ${result.data.progress} logged.`);
      })
      .catch((caught: unknown) => {
        setProgress(slot.entryId, before);
        setProblem(`${describeError(caught).message} The episode was not logged.`);
      })
      .finally(() => {
        setBusy(null);
      });
  };

  const markAll = () => {
    setBusyAll(true);
    setProblem(null);
    const cards = scheduled;
    // The server's unread ones in one call, then each schedule card is recorded as read.
    (unread === 0 ? Promise.resolve(0) : client.inbox.markAllRead())
      .then(async (updated) => {
        const results = await Promise.allSettled(
          cards.map((card) =>
            client.inbox.dismissEpisode({ titleId: card.title.id, episode: card.episode.number }),
          ),
        );
        const done = cards.filter((_, index) => results[index]?.status === 'fulfilled');
        const stamp = new Date().toISOString();
        setState((current) =>
          current.phase === 'ready'
            ? {
                ...current,
                items: showRead
                  ? current.items.map((item) =>
                      item.readAt === null ? { ...item, readAt: stamp } : item,
                    )
                  : [],
              }
            : current,
        );
        setNoted((have) =>
          have === null ? have : new Set([...have, ...done.map((card) => keyOf(card))]),
        );
        setUnread(0);
        setAttempt((value) => value + 1);
        const total = updated + done.length;
        setAnnounce(total === 0 ? 'Nothing was unread.' : `Marked ${total} as read.`);
        if (done.length < cards.length)
          setProblem('Some episodes could not be marked as read. Try again.');
        focusHeading();
      })
      .catch((caught: unknown) => {
        setProblem(`${describeError(caught).message} Nothing was marked as read.`);
      })
      .finally(() => {
        setBusyAll(false);
      });
  };

  return (
    <section ref={root} aria-labelledby="waiting-heading" className="waiting">
      <div className="waiting__head">
        <h2 id="waiting-heading" tabIndex={-1} className="onair__h2">
          Waiting for you {waitingCount > 0 && <b className="waiting__n">{waitingCount}</b>}
        </h2>
        <div className="waiting__tools">
          <label className="waiting__toggle">
            <input
              type="checkbox"
              checked={showRead}
              onChange={(event) => {
                setShowRead(event.target.checked);
              }}
            />
            Show read
          </label>
          {canRestoreAll && (
            <Button busy={busyAll} onClick={() => void restoreAll()}>
              Restore all
            </Button>
          )}
          {waitingCount > 1 && (
            <Button busy={busyAll} onClick={markAll}>
              Mark all as read
            </Button>
          )}
        </div>
      </div>
      <p role="status" className="sr-only">
        {announce}
      </p>
      {problem !== null && <Notice tone="error">{problem}</Notice>}

      {state.phase === 'loading' && (
        <div aria-busy="true" role="status" aria-label="Loading what is waiting" className="queue">
          {/* One card's room: the usual answer is "all caught up", and the board must not jump. */}
          <div className="ep ep--ghost" aria-hidden="true" />
        </div>
      )}
      {state.phase === 'error' && (
        <div className="grid max-w-prose gap-4">
          <Notice tone="error">{state.message}</Notice>
          <div>
            <Button
              onClick={() => {
                setAttempt((value) => value + 1);
              }}
            >
              Try again
            </Button>
          </div>
        </div>
      )}
      {state.phase === 'ready' && items.length === 0 && (
        <div className="text-mute grid min-h-[110px] content-start gap-2">
          <p>
            {showRead
              ? 'Nothing yet. When a new episode of a show you are watching airs, it shows up here.'
              : 'All caught up. New episodes of the shows you are watching land here the moment they air.'}
          </p>
          {profile?.alertsEnabled === false && (
            <p>
              Episode alerts are off for your account.{' '}
              <Link to="/settings" className="underline underline-offset-4">
                Turn them on in Settings
              </Link>
              .
            </p>
          )}
        </div>
      )}
      {items.length > 0 && (
        <>
          <ul aria-label="Waiting episodes" className="queue">
            {items.map((item) => {
              const name = displayTitle(item.title);
              const slot = slotFor(item);
              const next = slot !== undefined && progressOf(slot) === slot.episode - 1;
              const read = item.readAt !== null;
              // Its notification is kept as read, not deleted, while the episode is still unwatched.
              const keepsRecord =
                slot !== undefined &&
                slot.entryStatus === 'watching' &&
                progressOf(slot) < slot.episode;
              return (
                <li key={item.id} data-wid={item.id} className={`ep${read ? ' ep--read' : ''}`}>
                  <span className="ep__cover" aria-hidden="true">
                    {item.title.coverUrl !== null && (
                      <img src={item.title.coverUrl} alt="" loading="lazy" />
                    )}
                  </span>
                  <div className="ep__body">
                    <h3 className="ep__name">
                      <Link
                        to={`/title/${item.title.id}`}
                        onClick={() => {
                          if (!read) markRead(item, '');
                        }}
                      >
                        {name}
                      </Link>
                    </h3>
                    <p className="ep__when">
                      Episode {item.episode.number} · aired{'\u00a0'}
                      <time dateTime={item.episode.airsAt}>
                        {agoText(item.episode.airsAt, now)}
                      </time>
                    </p>
                    <p className="ep__acts">
                      {read && (
                        <button
                          type="button"
                          aria-label={`Restore: episode ${item.episode.number} of ${name}`}
                          onClick={() => {
                            restore(item);
                          }}
                        >
                          Restore
                        </button>
                      )}
                      {!read && !next && (
                        <button
                          type="button"
                          aria-label={`Mark as read: episode ${item.episode.number} of ${name}`}
                          onClick={() => {
                            markRead(item);
                          }}
                        >
                          Mark as read
                        </button>
                      )}
                      {!(read && keepsRecord) && (
                        <button
                          type="button"
                          className="ep__remove"
                          aria-label={`Remove episode ${item.episode.number} of ${name} from Waiting`}
                          onClick={() => {
                            remove(item);
                          }}
                        >
                          Remove
                        </button>
                      )}
                    </p>
                  </div>
                  <div className="ep__stub">
                    <small>EPISODE</small>
                    <span>{item.episode.number}</span>
                    {!read && next && slot !== undefined && (
                      <button
                        type="button"
                        className="ep__plus"
                        disabled={busy === item.id}
                        aria-label={`+1 episode of ${name}`}
                        title={`Logs episode ${item.episode.number}`}
                        onClick={() => {
                          plusOne(item, slot);
                        }}
                      >
                        +1
                      </button>
                    )}
                    {read && <small className="ep__seen">Read</small>}
                  </div>
                </li>
              );
            })}
          </ul>
          {state.phase === 'ready' && state.cursor !== null && (
            <AutoLoad onLoad={loadMore} busy={state.loadingMore} failed={state.moreFailed === true}>
              <div>
                <Button onClick={loadMore} busy={state.loadingMore}>
                  {state.loadingMore ? 'Loading…' : 'Load more'}
                </Button>
              </div>
            </AutoLoad>
          )}
        </>
      )}
    </section>
  );
}

/**
 * The week as a departures board: a button per day (today tagged), one row per episode with its
 * broadcast time, and a red "now" line on today. ← → move a day (and on into the next week),
 * T goes back to today.
 */
function Board({
  now,
  zone,
  fromBrowser,
  today,
  monday,
  offset,
  setOffset,
  initialDay,
  load,
  progressOf,
  onLog,
  retry,
  toggle,
}: {
  now: Date;
  zone: string;
  fromBrowser: boolean;
  today: CalendarDate;
  monday: CalendarDate;
  offset: number;
  setOffset: (value: number | ((current: number) => number)) => void;
  /** The day (0 = Monday) to open on, when the view was switched to from the month. */
  initialDay: number | null;
  load: ReturnType<typeof useSchedule>['load'];
  progressOf: (slot: PlacedSlot) => number;
  onLog: (slot: PlacedSlot) => void;
  retry: () => void;
  toggle: ReactNode;
}) {
  const todayIndex = daysBetween(monday, today);
  const [picked, setPicked] = useState<number | null>(initialDay);
  const day = picked ?? (todayIndex >= 0 && todayIndex < 7 ? todayIndex : 0);
  const date = addDays(monday, day);
  const isToday = sameDate(date, today);
  const slots = useMemo(
    () =>
      (load.phase === 'ready' ? load.slots : [])
        .slice()
        .sort(
          (a, b) => a.dayIndex - b.dayIndex || a.hour * 60 + a.minute - (b.hour * 60 + b.minute),
        ),
    [load],
  );
  const onDay = slots.filter((slot) => slot.dayIndex === day);
  const quiet = load.phase === 'ready' && onDay.length === 0;
  // A quiet day points at the next day this week with something airing.
  const next = useMemo(() => nextAiringDay(slotsByDay(slots), day, 6), [slots, day]);
  const strip = useRef<HTMLDivElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    // The link that moved to another day is gone: keep the keyboard on that day's button.
    if (!refocus.current) return;
    refocus.current = false;
    strip.current?.querySelectorAll('button')[day]?.focus();
  }, [day]);

  const move = useCallback(
    (step: number) => {
      const next = day + step;
      if (next < 0) {
        setOffset((value) => value - 1);
        setPicked(6);
      } else if (next > 6) {
        setOffset((value) => value + 1);
        setPicked(0);
      } else setPicked(next);
    },
    [day, setOffset],
  );
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (
        target?.closest('input, select, textarea, [role="dialog"]') ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      )
        return;
      if (event.key === 'ArrowLeft') move(-1);
      else if (event.key === 'ArrowRight') move(1);
      else if (event.key === 't' || event.key === 'T') {
        setOffset(0);
        setPicked(null);
      } else return;
      event.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [move, setOffset]);

  const sunday = addDays(monday, 6);
  const weekLabel = `${MONTHS[monday.m - 1] ?? ''} ${monday.d} – ${
    monday.m === sunday.m ? '' : `${MONTHS[sunday.m - 1] ?? ''} `
  }${sunday.d}`;
  const dated = `${(DAY_WORDS[day] ?? '').slice(0, 3)} ${date.d} ${MONTHS[date.m - 1] ?? ''}`;
  // A quiet day names its date too, so the empty board still says which day it is.
  const named = isToday
    ? 'Today'
    : sameDate(date, addDays(today, 1))
      ? 'Tomorrow'
      : sameDate(date, addDays(today, -1))
        ? 'Yesterday'
        : null;
  const heading =
    named === null
      ? `${DAY_WORDS[day] ?? ''} ${date.d} ${MONTHS[date.m - 1] ?? ''}`
      : quiet
        ? `${named} · ${dated}`
        : named;

  // The "now" line sits before the first episode still to air, or after the last one.
  const nowAt = isToday ? onDay.findIndex((slot) => Date.parse(slot.airsAt) > now.getTime()) : -2;
  const nowLine = (
    <tr className="dep__now" aria-hidden="true">
      <td colSpan={5}>
        <div>
          <span>NOW {timeIn(now, zone)}</span>
        </div>
      </td>
    </tr>
  );

  return (
    <section aria-labelledby="board-heading" className="grid gap-4">
      <div className="board-head">
        <h2 id="board-heading" className="onair__h2" aria-live="polite">
          {heading}
        </h2>
        <div className="board-week">
          <button
            type="button"
            className="board-step"
            aria-label="Previous week"
            onClick={() => {
              setOffset((value) => value - 1);
              setPicked(0);
            }}
          >
            ‹
          </button>
          <span className="board-week__label">{weekLabel}</span>
          <button
            type="button"
            className="board-step"
            aria-label="Next week"
            onClick={() => {
              setOffset((value) => value + 1);
              setPicked(0);
            }}
          >
            ›
          </button>
          {(offset !== 0 || !isToday) && (
            <button
              type="button"
              className="board-today"
              onClick={() => {
                setOffset(0);
                setPicked(null);
              }}
            >
              Today
            </button>
          )}
        </div>
        {toggle}
        <div className="days" role="group" aria-label="Day" ref={strip}>
          {DAY_NAMES.map((name, index) => {
            const d = addDays(monday, index);
            const count = slots.filter((slot) => slot.dayIndex === index).length;
            const thisIsToday = sameDate(d, today);
            return (
              <button
                key={name}
                type="button"
                aria-pressed={index === day}
                className={thisIsToday ? 'is-today' : undefined}
                onClick={() => {
                  setPicked(index);
                }}
              >
                <small>{name}</small>
                <span>{d.d}</span>
                <i style={{ opacity: count > 0 ? 1 : 0 }} aria-hidden="true" />
                <span className="sr-only">
                  {thisIsToday ? ', today' : ''}
                  {count > 0 ? `, ${count} airing` : ', none airing'}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {load.phase === 'loading' && (
        <div
          aria-busy="true"
          role="status"
          aria-label="Loading the schedule"
          className="dep dep--ghost"
        />
      )}
      {load.phase === 'error' && (
        <div className="grid max-w-prose gap-4">
          <Notice tone="error">{load.message}</Notice>
          <div>
            <Button onClick={retry}>Try again</Button>
          </div>
        </div>
      )}
      {load.phase === 'ready' && (
        <div className="dep">
          <table>
            <caption className="sr-only">
              Episodes airing on {DAY_WORDS[day]}, in broadcast time
            </caption>
            <DepHead hidden={onDay.length === 0} />
            <tbody>
              {onDay.length === 0 && (
                <tr>
                  <td colSpan={5} className="dep__none">
                    {slots.length === 0 ? (
                      <>
                        <strong>Nothing you follow airs this week.</strong>
                        <span className="block text-sm">
                          Shows you are watching or plan to watch appear here once their air times
                          are known.{' '}
                          <Link to="/shelf?lens=find" className="underline underline-offset-4">
                            Find more
                          </Link>
                        </span>
                      </>
                    ) : (
                      <>
                        <span className="block">
                          Nothing you follow airs on {DAY_WORDS[day] ?? 'this day'}.
                        </span>
                        {next !== null ? (
                          <button
                            type="button"
                            className="dep__next"
                            onClick={() => {
                              refocus.current = true;
                              setPicked(next.index);
                            }}
                          >
                            Next: {DAY_WORDS[next.index] ?? ''} {addDays(monday, next.index).d},{' '}
                            {next.count} episode{next.count === 1 ? '' : 's'} →
                          </button>
                        ) : (
                          <span className="block text-sm">Nothing else airs this week.</span>
                        )}
                      </>
                    )}
                  </td>
                </tr>
              )}
              {onDay.map((slot, index) => (
                <FragmentRow
                  key={`${slot.entryId}-${slot.episode}`}
                  before={nowAt === index ? nowLine : null}
                >
                  <DepRow slot={slot} progress={progressOf(slot)} now={now} onLog={onLog} />
                </FragmentRow>
              ))}
              {isToday && onDay.length > 0 && nowAt === -1 && nowLine}
            </tbody>
          </table>
        </div>
      )}
      <p className="text-mute text-sm">
        Broadcast times in {zone.replace(/_/g, ' ')}
        {fromBrowser ? ' (your browser’s time zone; pick yours in Settings)' : ''}: 25:00 is 1 am
        the next morning.
      </p>
    </section>
  );
}

function FragmentRow({ before, children }: { before: React.ReactNode; children: React.ReactNode }) {
  return (
    <>
      {before}
      {children}
    </>
  );
}
