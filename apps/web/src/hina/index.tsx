import { createApiClient as createAkibaClient } from '@akiba/api-client';
import { useMemo } from 'react';
import '../zodConfig';
// Self-hosted webfonts and the app's styles, as `main.tsx` loads them for the standalone site.
import '@fontsource-variable/big-shoulders-display/wght';
import '@fontsource/zen-kaku-gothic-new/400.css';
import '@fontsource/zen-kaku-gothic-new/500.css';
import '@fontsource/zen-kaku-gothic-new/700.css';
import '@fontsource/yomogi/400.css';
import '../index.css';
import { AppRoutes } from '../App';
import { AuthProvider } from '../auth/AuthContext';
import { ApiProvider } from '../lib/api';
import { MountProvider } from '../lib/router';

/**
 * Akiba's screens for Hina's shell (contract C31): `nav`, `routes` and `createApiClient`, and nothing imported
 * from the shell. The shell passes the module's api (`baseUrl` + a fetch that carries Hina's sign-in) and the path
 * it mounted the module at; Akiba's own pages run unchanged on top of them.
 */
interface ModuleApi {
  readonly baseUrl: string;
  readonly fetch: (path: string, init?: RequestInit) => Promise<Response>;
}
interface ModuleScreenProps {
  readonly api: ModuleApi;
  readonly basePath: string;
}

export const nav = [
  { label: 'Home', path: '/' },
  { label: 'Shelf', path: '/shelf' },
  { label: 'On air', path: '/on-air' },
];

/** The path-and-query a request needs: the shell's fetch is given paths, Akiba's client builds whole addresses. */
export function toPath(input: RequestInfo | URL, origin: string): string {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  return url.startsWith(origin) ? url.slice(origin.length) : url;
}

function Akiba({ api, basePath }: ModuleScreenProps) {
  const client = useMemo(() => {
    const origin = window.location.origin;
    return createAkibaClient({
      baseUrl: `${origin}${api.baseUrl}`,
      platform: 'web',
      clientVersion: '0.1.0',
      externalAuth: true,
      fetch: (input, init) => api.fetch(toPath(input, origin), init),
    });
  }, [api]);
  return (
    // Everything the plugin ships is scoped to this id (see vite.plugin.config.ts), so Akiba's styles stay inside it.
    <div id="akiba-root">
      <MountProvider basePath={basePath}>
        <ApiProvider client={client}>
          <AuthProvider>
            <AppRoutes />
          </AuthProvider>
        </ApiProvider>
      </MountProvider>
    </div>
  );
}

// One splat route: Akiba's own routes (Home, Shelf, On air, title pages…) are matched below it, relative to the mount.
export const routes = [{ path: '/*', Component: Akiba }];

export function createApiClient(baseUrl: string, fetcher: ModuleApi['fetch']): ModuleApi {
  return { baseUrl, fetch: fetcher };
}
