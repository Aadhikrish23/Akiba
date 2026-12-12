import { useCallback, useState } from 'react';
import { useAuth } from '../auth/AuthContext';
import { describeError } from '../lib/errors';
import type { PlacedSlot } from '../lib/schedule';
import { displayTitle } from '../lib/titles';

/**
 * Logging an episode from the schedule: the count changes at once, the server confirms, and on a
 * failure it goes back and says why (the same contract as the +1 everywhere else).
 */
export function useLogEpisode(
  progressOf: (slot: PlacedSlot) => number,
  setEntryProgress: (entryId: string, value: number) => void,
) {
  const { client } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [announce, setAnnounce] = useState('');

  const log = useCallback(
    async (slot: PlacedSlot) => {
      const before = progressOf(slot);
      setError(null);
      setEntryProgress(slot.entryId, before + 1);
      try {
        const result = await client.library.progress(slot.entryId, { delta: 1 });
        setEntryProgress(slot.entryId, result.data.progress);
        setAnnounce(`${displayTitle(slot.title)}: episode ${result.data.progress} logged.`);
      } catch (caught) {
        setEntryProgress(slot.entryId, before);
        setError(describeError(caught).message);
      }
    },
    [client, progressOf, setEntryProgress],
  );
  return { log, error, announce };
}
