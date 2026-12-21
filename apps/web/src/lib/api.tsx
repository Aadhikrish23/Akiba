import { createApiClient, type ApiClient } from '@akiba/api-client';
import { createContext, useContext, useEffect, useMemo, useRef, type ReactNode } from 'react';

/** The API lives next to the web app (`/v1`); in development Vite proxies it (vite.config.ts). */
export function apiBaseUrl(): string {
  return (import.meta.env['VITE_API_URL'] as string | undefined) ?? `${window.location.origin}/v1`;
}

export function createBrowserClient(): ApiClient {
  return createApiClient({
    baseUrl: apiBaseUrl(),
    platform: 'web',
    clientVersion: '0.1.0',
    // Tabs share one refresh cookie; renew one tab at a time (see ApiClientOptions.refreshLock).
    refreshLock: <T,>(operation: () => Promise<T>): Promise<T> =>
      'locks' in navigator
        ? navigator.locks.request('akiba-token-refresh', operation)
        : operation(),
  });
}

const ApiContext = createContext<ApiClient | null>(null);

/** Said on `window` after anything changes the library, so every list on screen can catch up. */
export const LIBRARY_CHANGED = 'akiba:library-changed';
const READS = new Set(['list', 'favorites', 'counts', 'taste', 'schedule', 'get']);

/** Calls the method, then tells the page the library changed once it has succeeded. */
function announcing<T extends object>(
  api: T,
  skip: ReadonlySet<string>,
  only?: ReadonlySet<string>,
): T {
  return new Proxy(api, {
    get(target, name, receiver) {
      const value: unknown = Reflect.get(target, name, receiver);
      if (typeof value !== 'function' || typeof name !== 'string') return value;
      if (skip.has(name) || (only !== undefined && !only.has(name))) return value;
      return (...args: unknown[]) => {
        const result: unknown = (value as (...a: unknown[]) => unknown).apply(target, args);
        if (result instanceof Promise)
          void result.then(
            () => window.dispatchEvent(new Event(LIBRARY_CHANGED)),
            () => undefined,
          );
        return result;
      };
    },
  });
}

/** The client, with every library write (and the assistant's confirm and undo) announced. */
export function withLibraryEvents(client: ApiClient): ApiClient {
  const library = announcing(client.library, READS);
  const ai = announcing(client.ai, new Set(), new Set(['confirmAction', 'undoAction']));
  return new Proxy(client, {
    get(target, name, receiver) {
      if (name === 'library') return library;
      if (name === 'ai') return ai;
      return Reflect.get(target, name, receiver) as unknown;
    },
  });
}

export function ApiProvider({ client, children }: { client: ApiClient; children: ReactNode }) {
  const value = useMemo(() => withLibraryEvents(client), [client]);
  return <ApiContext.Provider value={value}>{children}</ApiContext.Provider>;
}

/** Runs `onChange` whenever the library changed anywhere in this tab. */
export function useLibraryChanged(onChange: () => void): void {
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    const handle = () => {
      latest.current();
    };
    window.addEventListener(LIBRARY_CHANGED, handle);
    return () => {
      window.removeEventListener(LIBRARY_CHANGED, handle);
    };
  }, []);
}

export function useApi(): ApiClient {
  const client = useContext(ApiContext);
  if (client === null) throw new Error('useApi must be used inside <ApiProvider>');
  return client;
}
