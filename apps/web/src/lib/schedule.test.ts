import type { ScheduleSlot } from '@akiba/shared';
import { describe, expect, it } from 'vitest';
import {
  addMonths,
  clock,
  daysBetween,
  monthCells,
  monthGrid,
  monthLabel,
  monthParam,
  mondayOf,
  mondayOfDate,
  nextAiringDay,
  parseMonthParam,
  place,
  safeZone,
  slotsByDay,
  startOfDay,
  stateOf,
} from './schedule';
import { stockFor } from './stock';

const slotAt = (airsAt: string, extra: Partial<ScheduleSlot> = {}): ScheduleSlot => ({
  entryId: '11111111-1111-4111-8111-111111111111',
  title: {
    id: '00000000-0000-4000-8000-000000000001',
    kind: 'tv',
    titleRomaji: 'Show',
    titleEnglish: null,
    titleNative: null,
    coverUrl: null,
    coverColor: null,
    bannerUrl: null,
    franchise: null,
    crunchyrollUrl: null,
    streamingLinks: [],
    format: 'TV',
    status: 'releasing',
    episodesTotal: 12,
    season: 'fall',
    seasonYear: 2026,
    averageScore: null,
    libraryStatus: 'watching',
    libraryEntryId: '11111111-1111-4111-8111-111111111111',
  },
  entryStatus: 'watching',
  episode: 8,
  airsAt,
  progress: 7,
  watched: false,
  ...extra,
});

describe('broadcast time (doc 08 §1)', () => {
  // Monday 23 Nov 2026
  const monday = { y: 2026, m: 11, d: 23 };

  it('writes an evening episode on its own day', () => {
    const placed = place(slotAt('2026-11-24T22:00:00.000Z'), monday, 'UTC');
    expect(placed).toMatchObject({ dayIndex: 1, hour: 22, minute: 0 });
    expect(clock(placed)).toBe('22:00');
  });

  it('writes 1:30 am on Wednesday as 25:30 on Tuesday', () => {
    const placed = place(slotAt('2026-11-25T01:30:00.000Z'), monday, 'UTC');
    expect(placed).toMatchObject({ dayIndex: 1, hour: 25, minute: 30 });
    expect(clock(placed)).toBe('25:30');
  });

  it('keeps 6:00 am on its own morning: the late night ends before it', () => {
    expect(place(slotAt('2026-11-25T06:00:00.000Z'), monday, 'UTC')).toMatchObject({
      dayIndex: 2,
      hour: 6,
    });
    expect(place(slotAt('2026-11-25T05:59:00.000Z'), monday, 'UTC')).toMatchObject({
      dayIndex: 1,
      hour: 29,
    });
  });

  it('puts the small hours after Sunday night on Sunday, and the ones after Monday 0:00 on the Sunday before', () => {
    expect(place(slotAt('2026-11-30T02:00:00.000Z'), monday, 'UTC')).toMatchObject({
      dayIndex: 6,
      hour: 26,
    });
    expect(place(slotAt('2026-11-23T02:00:00.000Z'), monday, 'UTC').dayIndex).toBe(-1);
  });

  it('reads the wall clock of the account time zone, not the browser', () => {
    // 14:30 UTC is 23:30 in Tokyo; 16:30 UTC is 1:30 am the next day there, so "25:30".
    expect(place(slotAt('2026-11-24T14:30:00.000Z'), monday, 'Asia/Tokyo')).toMatchObject({
      dayIndex: 1,
      hour: 23,
      minute: 30,
    });
    expect(place(slotAt('2026-11-24T16:30:00.000Z'), monday, 'Asia/Tokyo')).toMatchObject({
      dayIndex: 1,
      hour: 25,
      minute: 30,
    });
  });
});

describe('the week', () => {
  it('finds Monday, this week and either side of it', () => {
    const wednesday = new Date('2026-11-25T12:00:00.000Z');
    expect(mondayOf(wednesday, 'UTC', 0)).toEqual({ y: 2026, m: 11, d: 23 });
    expect(mondayOf(wednesday, 'UTC', 1)).toEqual({ y: 2026, m: 11, d: 30 });
    expect(mondayOf(wednesday, 'UTC', -1)).toEqual({ y: 2026, m: 11, d: 16 });
    // Sunday still belongs to the week that began the Monday before.
    expect(mondayOf(new Date('2026-11-29T23:00:00.000Z'), 'UTC', 0)).toEqual({
      y: 2026,
      m: 11,
      d: 23,
    });
  });

  it('starts a day at local midnight in the zone', () => {
    expect(startOfDay({ y: 2026, m: 11, d: 23 }, 'UTC').toISOString()).toBe(
      '2026-11-23T00:00:00.000Z',
    );
    expect(startOfDay({ y: 2026, m: 11, d: 23 }, 'Asia/Tokyo').toISOString()).toBe(
      '2026-11-22T15:00:00.000Z',
    );
    expect(startOfDay({ y: 2026, m: 11, d: 23 }, 'America/New_York').toISOString()).toBe(
      '2026-11-23T05:00:00.000Z',
    );
  });

  it('falls back to UTC for a zone the browser does not know', () => {
    expect(safeZone('Mars/Olympus')).toBe('UTC');
    expect(safeZone('Asia/Tokyo')).toBe('Asia/Tokyo');
    expect(safeZone(undefined)).toBe('UTC');
  });
});

describe('calendar months', () => {
  it('finds the Monday of any date', () => {
    expect(mondayOfDate({ y: 2026, m: 11, d: 25 })).toEqual({ y: 2026, m: 11, d: 23 });
    expect(mondayOfDate({ y: 2026, m: 11, d: 29 })).toEqual({ y: 2026, m: 11, d: 23 }); // a Sunday
    expect(mondayOfDate({ y: 2026, m: 11, d: 23 })).toEqual({ y: 2026, m: 11, d: 23 });
    expect(mondayOfDate({ y: 2027, m: 1, d: 1 })).toEqual({ y: 2026, m: 12, d: 28 });
  });

  it('lays a month out in whole weeks from the Monday on or before the 1st', () => {
    // November 2026 starts on a Sunday and has 30 days: six weeks.
    expect(monthGrid({ y: 2026, m: 11, d: 14 })).toEqual({
      start: { y: 2026, m: 10, d: 26 },
      weeks: 6,
    });
    // February 2027 starts on a Monday and has 28 days: exactly four weeks.
    expect(monthGrid({ y: 2027, m: 2, d: 1 })).toEqual({
      start: { y: 2027, m: 2, d: 1 },
      weeks: 4,
    });
    // March 2027 starts on a Monday and has 31 days: five weeks.
    expect(monthGrid({ y: 2027, m: 3, d: 9 })).toEqual({
      start: { y: 2027, m: 3, d: 1 },
      weeks: 5,
    });
    // A leap February.
    expect(monthGrid({ y: 2028, m: 2, d: 1 })).toEqual({
      start: { y: 2028, m: 1, d: 31 },
      weeks: 5,
    });
  });

  it('never needs more than six weeks', () => {
    for (let m = 1; m <= 12; m += 1) {
      const { weeks } = monthGrid({ y: 2026, m, d: 1 });
      expect(weeks).toBeGreaterThanOrEqual(4);
      expect(weeks).toBeLessThanOrEqual(6);
    }
  });

  it('moves by months across a year, and counts days between dates', () => {
    expect(addMonths({ y: 2026, m: 11, d: 24 }, 2)).toEqual({ y: 2027, m: 1, d: 1 });
    expect(addMonths({ y: 2026, m: 1, d: 31 }, -1)).toEqual({ y: 2025, m: 12, d: 1 });
    expect(daysBetween({ y: 2026, m: 11, d: 23 }, { y: 2026, m: 12, d: 7 })).toBe(14);
    expect(daysBetween({ y: 2026, m: 12, d: 7 }, { y: 2026, m: 11, d: 23 })).toBe(-14);
  });
});

describe('the month view', () => {
  it('reads and writes the month in the address ("2026-12")', () => {
    expect(parseMonthParam('2026-12')).toEqual({ y: 2026, m: 12, d: 1 });
    expect(parseMonthParam('2027-01')).toEqual({ y: 2027, m: 1, d: 1 });
    expect(monthParam({ y: 2026, m: 3, d: 17 })).toBe('2026-03');
    for (const bad of [
      null,
      '',
      '2026',
      '2026-13',
      '2026-00',
      '2026-1',
      'abc',
      '1999-12',
      '2026-12-01',
    ]) {
      expect(parseMonthParam(bad)).toBeNull();
    }
    expect(monthLabel({ y: 2026, m: 12, d: 1 })).toBe('December 2026');
  });

  it('lays out December 2026 (starts on a Tuesday): five weeks, a Monday start, muted edges', () => {
    const cells = monthCells({ y: 2026, m: 12, d: 1 });
    expect(cells).toHaveLength(35);
    expect(cells[0]).toEqual({ date: { y: 2026, m: 11, d: 30 }, index: 0, inMonth: false });
    expect(cells[1]).toMatchObject({ date: { y: 2026, m: 12, d: 1 }, index: 1, inMonth: true });
    expect(cells.filter((cell) => cell.inMonth)).toHaveLength(31);
    // 31 Dec is a Thursday: the last row runs on into January.
    expect(cells[31]).toMatchObject({ date: { y: 2026, m: 12, d: 31 }, inMonth: true });
    expect(cells[34]).toEqual({ date: { y: 2027, m: 1, d: 3 }, index: 34, inMonth: false });
  });

  it('lays out a six-week month and a four-week month with no muted days', () => {
    expect(monthCells({ y: 2026, m: 11, d: 1 })).toHaveLength(42);
    const february = monthCells({ y: 2027, m: 2, d: 1 });
    expect(february).toHaveLength(28);
    expect(february.every((cell) => cell.inMonth)).toBe(true);
  });

  it('puts a late-night episode on the evening before, across a month and a time zone', () => {
    const start = monthGrid({ y: 2026, m: 12, d: 1 }).start; // Mon 30 Nov
    // 2:00 JST on 1 Jan is 17:00 UTC on 31 Dec: the late night of 31 December, written 26:00.
    const late = place(slotAt('2026-12-31T17:00:00.000Z'), start, 'Asia/Tokyo');
    expect(late).toMatchObject({ dayIndex: 31, hour: 26 });
    // 0:30 JST on 1 Dec is the late night of 30 November, a muted day of the December grid.
    const early = place(slotAt('2026-11-30T15:30:00.000Z'), start, 'Asia/Tokyo');
    expect(early).toMatchObject({ dayIndex: 0, hour: 24 });
    // The same instant is 10:30 am on 30 Nov in New York: day 0 as well, not a late night.
    expect(place(slotAt('2026-11-30T15:30:00.000Z'), start, 'America/New_York')).toMatchObject({
      dayIndex: 0,
      hour: 10,
    });
  });

  it('groups slots by day index in broadcast order', () => {
    const start = { y: 2026, m: 11, d: 30 };
    const a = place(slotAt('2026-12-02T22:00:00.000Z'), start, 'UTC');
    const b = place(slotAt('2026-12-02T09:00:00.000Z'), start, 'UTC');
    const c = place(slotAt('2026-12-03T01:00:00.000Z'), start, 'UTC'); // 25:00 on the 2nd
    const d = place(slotAt('2026-12-05T10:00:00.000Z'), start, 'UTC');
    const byDay = slotsByDay([a, d, c, b]);
    expect([...byDay.keys()].sort((x, y) => x - y)).toEqual([2, 5]);
    expect(byDay.get(2)?.map((slot) => clock(slot))).toEqual(['9:00', '22:00', '25:00']);
  });

  it('finds the next day with something airing, and none after the last', () => {
    const start = { y: 2026, m: 11, d: 30 };
    const slots = [
      place(slotAt('2026-12-02T22:00:00.000Z'), start, 'UTC'),
      place(slotAt('2026-12-04T22:00:00.000Z'), start, 'UTC'),
      place(slotAt('2026-12-04T23:00:00.000Z'), start, 'UTC'),
    ];
    const byDay = slotsByDay(slots);
    expect(nextAiringDay(byDay, 0, 6)).toEqual({ index: 2, count: 1 });
    expect(nextAiringDay(byDay, 2, 6)).toEqual({ index: 4, count: 2 });
    expect(nextAiringDay(byDay, 4, 6)).toBeNull();
    // Only inside the window asked for.
    expect(nextAiringDay(byDay, 2, 3)).toBeNull();
  });
});

describe('slot state', () => {
  const now = new Date('2026-11-24T23:42:00.000Z');
  it('is watched once progress reaches the episode, else aired or not yet aired', () => {
    expect(stateOf(slotAt('2026-11-24T22:00:00.000Z'), 8, now)).toBe('seen');
    expect(stateOf(slotAt('2026-11-24T22:00:00.000Z'), 7, now)).toBe('aired');
    expect(stateOf(slotAt('2026-11-25T01:00:00.000Z'), 7, now)).toBe('soon');
  });
});

describe('ticket stock', () => {
  const id = '00000000-0000-4000-8000-000000000001';
  it('uses the cover colour when ink reads on it', () => {
    expect(stockFor({ id, coverColor: '#e4a128' })).toBe('#e4a128');
  });
  it('lightens a cover colour that is too dark until it reads', () => {
    const lightened = stockFor({ id, coverColor: '#1a2a6c' });
    expect(lightened).not.toBe('#1a2a6c');
    expect(lightened).toMatch(/^#[0-9a-f]{6}$/);
  });
  it('falls back to a stock colour, the same one every time, without a usable cover colour', () => {
    expect(stockFor({ id, coverColor: null })).toBe(stockFor({ id }));
    expect(stockFor({ id, coverColor: 'red' })).toBe(stockFor({ id }));
    expect(stockFor({ id, coverColor: '#000000' })).toMatch(/^#[0-9a-f]{6}$/);
  });
});
