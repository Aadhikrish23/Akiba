import type { LibraryEntry } from '@akiba/shared';
import type { ReactElement } from 'react';
import { useRoll } from '../lib/motion';
import { useEntryProgress } from '../lib/progress';
import { useCountPicker } from './EpisodePicker';
import { Finished } from './Finished';
import { Button, Notice } from './ui';

/** A 4 px bar on a track that is visible on its own (doc 08 §6: the track has contrast). */
export function ProgressMeter({
  progress,
  total,
  label,
}: {
  progress: number;
  total: number | null;
  label: string;
}) {
  const percent = total === null || total === 0 ? 0 : Math.min(100, (progress / total) * 100);
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={total ?? undefined}
      aria-valuenow={progress}
      className="bg-raised-2 h-1.5 w-full overflow-hidden"
    >
      <div className="bg-accent h-full" style={{ width: `${percent}%` }} />
    </div>
  );
}

/**
 * What follows the count: how many have aired while that is less than the total (a 12-episode
 * season with 8 aired reads "/ 8"), else the total, else "?".
 */
export const countCeiling = (track: { total: number | null; aired: number | null }): string =>
  String(
    track.aired !== null && (track.total === null || track.aired < track.total)
      ? track.aired
      : (track.total ?? '?'),
  );

/** The number after the slash is what has aired, not the season's length. */
const airedOnly = (track: { total: number | null; aired: number | null }): boolean =>
  track.aired !== null && (track.total === null || track.aired < track.total);

type Tracked = ReturnType<typeof useEntryProgress>;

/** `16 / 28` in the display face, tabular figures (doc 08 §8); the first number is editable. */
export function EpisodeCount({ track, input }: { track: Tracked; input: ReactElement }) {
  const roll = useRoll<HTMLSpanElement>(track.progress);
  return (
    <span className="font-display text-2xl font-bold tabular-nums" data-testid="episode-count">
      <span ref={roll} className="inline-block">
        {input}
      </span>
      <span className="text-mute"> / {countCeiling(track)}</span>
      {airedOnly(track) && <span className="text-mute font-body text-sm font-medium"> aired</span>}
    </span>
  );
}

/**
 * The "+1 episode" control and its inline follow-ups: error, and "Mark completed?" at the final
 * episode. Used by Home, the library list and the title page, so it behaves the same everywhere.
 */
export function PlusOne({
  entry,
  name,
  nextNote,
}: {
  entry: LibraryEntry;
  name: string;
  /** "Ep 12 airs Sun 8:00 PM", shown when the viewer is up to date with what has aired. */
  nextNote?: string | undefined;
}) {
  const track = useEntryProgress(entry);
  const edit = useCountPicker(track, name);
  return (
    <div className="grid gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <EpisodeCount track={track} input={edit.input} />
        {track.canAdvance && (
          <Button
            variant="primary"
            onClick={() => void track.plusOne()}
            aria-label={`+1 episode of ${name}`}
          >
            +1 episode
          </Button>
        )}
      </div>
      {track.caughtUp && (
        <p className="text-mute text-sm">
          Up to date with what has aired{nextNote === undefined ? '.' : ` · ${nextNote}`}
        </p>
      )}
      <ProgressMeter
        progress={track.progress}
        total={entry.effectiveTotal ?? entry.episodesAired}
        label={`Progress in ${name}`}
      />
      {track.error !== null && <Notice tone="error">{track.error}</Notice>}
      {track.finished && <Finished name={name} />}
      {track.suggest && (
        <div
          role="status"
          className="border-rule flex flex-wrap items-center gap-3 border-t pt-2 text-sm"
        >
          <span>That was the last episode. Mark completed?</span>
          <Button variant="link" onClick={() => void track.complete()}>
            Yes, mark completed
          </Button>
          <Button variant="link" onClick={track.dismissSuggestion}>
            Not yet
          </Button>
        </div>
      )}
    </div>
  );
}
