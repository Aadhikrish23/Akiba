import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { useAuth } from '../auth/AuthContext';

/**
 * Whether the assistant can be offered to this user, so the nav and the "Ask" buttons show only
 * what works:
 *  - `on`: the server has a model and the user turned the assistant on;
 *  - `off`: the server has a model but the user has not turned it on (its page offers to turn it on);
 *  - `unavailable`: no model on this server, or the status could not be read (show nothing);
 *  - `loading`: not known yet (show nothing).
 */
export type AiAccess = 'loading' | 'on' | 'off' | 'unavailable';

interface AiAccessValue {
  readonly access: AiAccess;
  /** Read the status again (after it is turned on or off). */
  readonly refresh: () => void;
}

const AiAccessContext = createContext<AiAccessValue>({
  access: 'unavailable',
  refresh: () => undefined,
});

export function AiAccessProvider({ children }: { children: ReactNode }) {
  const { client } = useAuth();
  const [access, setAccess] = useState<AiAccess>('loading');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let live = true;
    client.ai
      .status()
      .then((status) => {
        if (live) setAccess(!status.available ? 'unavailable' : status.assistant ? 'on' : 'off');
      })
      .catch(() => {
        if (live) setAccess('unavailable');
      });
    return () => {
      live = false;
    };
  }, [client, attempt]);

  const refresh = useCallback(() => {
    setAttempt((n) => n + 1);
  }, []);
  const value = useMemo(() => ({ access, refresh }), [access, refresh]);
  return <AiAccessContext.Provider value={value}>{children}</AiAccessContext.Provider>;
}

export const useAiAccess = (): AiAccessValue => useContext(AiAccessContext);
