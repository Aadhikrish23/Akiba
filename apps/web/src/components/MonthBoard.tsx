import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react';
import { Link } from '../lib/router';
import { reducedMotion } from '../lib/motion';
import {
  DAY_NAMES,
  MONTH_NAMES,
  monthCells,
  monthLabel,
  nextAiringDay,
  sameDate,
  slotsByDay,
  stateOf,
  type CalendarDate,
  type PlacedSlot,
  type SlotState,
  type WeekLoad,
} from '../lib/schedule';
import { stockFor } from '../lib/stock';
import { DepHead, DepRow } from './DepRow';
import { Button, Notice } from './ui';

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
const SHORT_MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
/** Dots shown on a day before "+n". */
const MAX_DOTS = 3;

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
const dayName = (index: number): string => WEEKDAYS[index % 7] ?? '';
const dateKey = (date: CalendarDate): string =>
  `${date.y}-${String(date.m).padStart(2, '0')}-${String(date.d).padStart(2, '0')}`;

/** Week or Month: a segmented control. The pressed one is the view on screen. */
export function ViewToggle({
  view,
  onChange,
}: {
  view: 'week' | 'month';
  onChange: (view: 'week' | 'month') => void;
}) {
  return (
    <div className="view-toggle" role="group" aria-label="View">
      {(['week', 'month'] as const).map((name) => (
        <button
          key={name}
          id={`view-${name}`}
          type="button"
          aria-pressed={view === name}
          onClick={() => {
            if (view !== name) onChange(name);
          }}
        >
          {name === 'week' ? 'Week' : 'Month'}
        </button>
      ))}
    </div>
  );
}

function Dot({ slot, state }: { slot: PlacedSlot; state: SlotState }) {
  return (
    <span
      className={`odot odot--${state}`}
      style={{ ['--stock' as string]: stockFor(slot.title) }}
      aria-hidden="true"
    >
      {slot.title.coverUrl !== null && <img src={slot.title.coverUrl} alt="" loading="lazy" />}
    </span>
  );
}

/**
 * The month as a calendar (Monday first): each day shows the covers of what airs, ringed by state
 * (watched, aired and waiting, scheduled). A day opens in the panel beside the grid on a wide
 * screen and below it on a narrow one, in the same rows as the week board.
 */
export function MonthBoard({
  now,
  zone,
  fromBrowser,
  today,
  month,
  load,
  progressOf,
  onLog,
  retry,
  picked,
  setPicked,
  onStep,
  onToday,
  toggle,
}: {
  now: Date;
  zone: string;
  /** The zone is the browser's: the account has not chosen one. */
  fromBrowser: boolean;
  today: CalendarDate;
  /** The first of the month on show. */
  month: CalendarDate;
  load: WeekLoad;
  progressOf: (slot: PlacedSlot) => number;
  onLog: (slot: PlacedSlot) => void;
  retry: () => void;
  /** The day the user chose in this month, if any. */
  picked: CalendarDate | null;
  setPicked: (date: CalendarDate | null) => void;
  onStep: (months: number) => void;
  onToday: () => void;
  toggle: ReactNode;
}) {
  const cells = useMemo(() => monthCells(month), [month]);
  const inMonth = useMemo(() => cells.filter((cell) => cell.inMonth), [cells]);
  const lastIndex = inMonth[inMonth.length - 1]?.index ?? 0;
  const byDay = useMemo(() => slotsByDay(load.phase === 'ready' ? load.slots : []), [load]);
  const monthTotal = inMonth.reduce((sum, cell) => sum + (byDay.get(cell.index)?.length ?? 0), 0);

  const isThisMonth = today.y === month.y && today.m === month.m;
  const isPast = month.y < today.y || (month.y === today.y && month.m < today.m);

  // The chosen day, else today (in this month), else the first day with something airing.
  const chosen = inMonth.find((cell) => picked !== null && sameDate(cell.date, picked));
  const fallback =
    (isThisMonth ? inMonth.find((cell) => sameDate(cell.date, today)) : undefined) ??
    inMonth.find((cell) => (byDay.get(cell.index)?.length ?? 0) > 0) ??
    inMonth[0];
  const sel = chosen ?? fallback;
  const selIndex = sel?.index ?? 0;

  const stateFor = useCallback(
    (slot: PlacedSlot): SlotState => stateOf(slot, progressOf(slot), now),
    [progressOf, now],
  );

  const table = useRef<HTMLTableElement>(null);
  const panel = useRef<HTMLElement>(null);
  const moveFocus = useRef(false);
  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    if (sel === undefined) return;
    table.current?.querySelector<HTMLElement>(`[data-date="${dateKey(sel.date)}"]`)?.focus();
  }, [sel]);

  const open = (date: CalendarDate) => {
    setPicked(date);
    const el = panel.current;
    // Below the grid on a narrow screen: bring the day's list into view.
    if (el !== null && window.innerWidth < 1180 && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ behavior: reducedMotion() ? 'auto' : 'smooth', block: 'nearest' });
    }
  };

  const onGridKey = (event: React.KeyboardEvent) => {
    const step =
      event.key === 'ArrowLeft'
        ? -1
        : event.key === 'ArrowRight'
          ? 1
          : event.key === 'ArrowUp'
            ? -7
            : event.key === 'ArrowDown'
              ? 7
              : 0;
    const from = (event.target as HTMLElement).closest<HTMLElement>('[data-date]');
    if (step === 0 || from === null || event.metaKey || event.ctrlKey || event.altKey) return;
    event.preventDefault();
    const target = inMonth.find((cell) => cell.index === selIndex + step);
    if (target === undefined) return;
    moveFocus.current = true;
    setPicked(target.date);
  };

  // T goes back to today, like the week board (not while typing in a field).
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
      if (event.key !== 't' && event.key !== 'T') return;
      event.preventDefault();
      onToday();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, [onToday]);

  const showToday = !isThisMonth || sel === undefined || !sameDate(sel.date, today);
  const selSlots = byDay.get(selIndex) ?? [];
  const selDate = sel?.date ?? month;
  const selWeekday = dayName(selIndex);
  const selIsToday = sameDate(selDate, today);
  const selIsFuture =
    !selIsToday &&
    Date.UTC(selDate.y, selDate.m - 1, selDate.d) > Date.UTC(today.y, today.m - 1, today.d);
  const unwatched = selSlots.filter((slot) => stateFor(slot) === 'aired').length;
  const next = nextAiringDay(byDay, selIndex, lastIndex);
  const nextDate = next === null ? null : (cells[next.index]?.date ?? null);
  const kicker = selIsToday ? 'Today' : selIsFuture ? 'Scheduled' : 'Aired';

  return (
    <section aria-labelledby="board-heading" className="grid gap-4">
      <div className="board-head">
        <h2 id="board-heading" className="onair__h2" aria-live="polite">
          {monthLabel(month)}
        </h2>
        <div className="board-week">
          <button
            type="button"
            className="board-step"
            aria-label="Previous month"
            onClick={() => {
              onStep(-1);
            }}
          >
            ‹
          </button>
          <span className="board-week__label">{month.y}</span>
          <button
            type="button"
            className="board-step"
            aria-label="Next month"
            onClick={() => {
              onStep(1);
            }}
          >
            ›
          </button>
          {showToday && (
            <button type="button" className="board-today" onClick={onToday}>
              Today
            </button>
          )}
        </div>
        {toggle}
      </div>

      {load.phase === 'loading' && (
        <div
          aria-busy="true"
          role="status"
          aria-label="Loading the schedule"
          className="omonth__ghost"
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
      {load.phase === 'ready' && monthTotal === 0 && (
        <div className="omonth__empty">
          <span className="omonth__stub" aria-hidden="true" />
          <h3 className="onair__h2">
            {isPast
              ? `Nothing aired in ${MONTH_NAMES[month.m - 1] ?? ''}`
              : `Nothing scheduled for ${MONTH_NAMES[month.m - 1] ?? ''} yet`}
          </h3>
          <p>
            {isPast
              ? `None of the shows you follow aired in ${monthLabel(month)}, or you had not added them yet.`
              : 'Broadcast calendars usually appear a few weeks before a season starts. Shows you follow will land here as soon as they are announced.'}
          </p>
          <div className="omonth__acts">
            {!isThisMonth && (
              <Button variant="primary" onClick={onToday}>
                Back to this month
              </Button>
            )}
            <Link to="/shelf?lens=find" className="underline underline-offset-4">
              Find more shows →
            </Link>
          </div>
        </div>
      )}
      {load.phase === 'ready' && monthTotal > 0 && sel !== undefined && (
        <div className="omonth">
          <div className="omonth__main">
            <table className="omonth__grid" ref={table} onKeyDown={onGridKey}>
              <caption className="sr-only">
                {monthLabel(month)}: choose a day to list what airs
              </caption>
              <thead>
                <tr>
                  {DAY_NAMES.map((name, index) => (
                    <th key={name} scope="col" abbr={dayName(index)}>
                      {name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {Array.from({ length: cells.length / 7 }, (_, week) => (
                  <tr key={week}>
                    {cells.slice(week * 7, week * 7 + 7).map((cell) => {
                      const { date } = cell;
                      if (!cell.inMonth)
                        return (
                          <td key={cell.index} className="omonth__out">
                            <span aria-hidden="true">{date.d}</span>
                          </td>
                        );
                      const slots = byDay.get(cell.index) ?? [];
                      const waiting = slots.filter((slot) => stateFor(slot) === 'aired').length;
                      const isToday = sameDate(date, today);
                      const label = `${dayName(cell.index)} ${date.d} ${MONTH_NAMES[date.m - 1] ?? ''}${
                        isToday ? ', today' : ''
                      }, ${slots.length === 0 ? 'nothing airing' : plural(slots.length, 'episode')}${
                        waiting > 0 ? `, ${waiting} not watched` : ''
                      }`;
                      return (
                        <td key={cell.index}>
                          <button
                            type="button"
                            data-date={dateKey(date)}
                            className={`oday${isToday ? ' oday--today' : ''}${
                              slots.length === 0 ? ' oday--quiet' : ''
                            }`}
                            aria-pressed={cell.index === selIndex}
                            aria-label={label}
                            tabIndex={cell.index === selIndex ? 0 : -1}
                            onClick={() => {
                              open(date);
                            }}
                          >
                            <span className="oday__num">
                              <span>{date.d}</span>
                            </span>
                            <span className="oday__dots" aria-hidden="true">
                              {slots.slice(0, MAX_DOTS).map((slot) => (
                                <Dot
                                  key={`${slot.entryId}-${slot.episode}`}
                                  slot={slot}
                                  state={stateFor(slot)}
                                />
                              ))}
                              {slots.length > MAX_DOTS && (
                                <span className="odot odot--more">+{slots.length - MAX_DOTS}</span>
                              )}
                            </span>
                            {slots.length > 0 && (
                              <span className="oday__sum" aria-hidden="true">
                                {plural(slots.length, 'ep')}
                                {waiting > 0 && <b> · {waiting} to watch</b>}
                              </span>
                            )}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
            <ul className="omonth__legend" aria-label="What the rings mean">
              <li>
                <span className="odot odot--seen" aria-hidden="true" />
                Watched
              </li>
              <li>
                <span className="odot odot--aired" aria-hidden="true" />
                Aired, not watched
              </li>
              <li>
                <span className="odot odot--soon" aria-hidden="true" />
                Scheduled
              </li>
            </ul>
          </div>

          <aside className="opanel" ref={panel} aria-labelledby="day-panel-heading">
            <div aria-live="polite">
              <p className="opanel__k">{kicker}</p>
              <h3 id="day-panel-heading" className="onair__h2">
                {`${selWeekday} ${selDate.d} ${SHORT_MONTHS[selDate.m - 1] ?? ''}`}
              </h3>
              <p className="opanel__s">
                {selSlots.length === 0
                  ? 'A quiet day.'
                  : `${plural(selSlots.length, 'episode')} ${
                      selIsToday ? 'today' : selIsFuture ? 'scheduled' : 'aired'
                    }${
                      unwatched > 0
                        ? ` · ${unwatched} not watched`
                        : !selIsFuture
                          ? ' · all watched'
                          : ''
                    }`}
              </p>
            </div>
            {selSlots.length === 0 ? (
              <div className="opanel__quiet">
                <p>
                  Nothing you follow airs on {selWeekday} {selDate.d}.
                </p>
                {next !== null && nextDate !== null ? (
                  <button
                    type="button"
                    className="dep__next"
                    onClick={() => {
                      moveFocus.current = true;
                      open(nextDate);
                    }}
                  >
                    Next: {dayName(next.index)} {nextDate.d}, {plural(next.count, 'episode')} →
                  </button>
                ) : (
                  <p className="text-sm">Nothing else airs this month.</p>
                )}
              </div>
            ) : (
              <div className="dep dep--c">
                <table>
                  <caption className="sr-only">
                    Episodes airing on {selWeekday} {selDate.d} {MONTH_NAMES[selDate.m - 1]}, in
                    broadcast time
                  </caption>
                  <DepHead hidden />
                  <tbody>
                    {selSlots.map((slot) => (
                      <DepRow
                        key={`${slot.entryId}-${slot.episode}`}
                        slot={slot}
                        progress={progressOf(slot)}
                        now={now}
                        onLog={onLog}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </aside>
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
