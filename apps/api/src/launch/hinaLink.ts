/**
 * Sign in with Hina for the launcher (launch plan L5): proves this person has a Hina account before Akiba hands over
 * to Hina. The first time it opens the browser at Hina's sign-in and listens on one loopback address for the answer;
 * afterwards it renews the stored link without asking again. Only the launcher uses this, never module code.
 */
import { spawn } from 'node:child_process';
import { chmod, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import path from 'node:path';
import {
  authorizeUrl,
  createPkce,
  exchangeCode,
  randomState,
  refreshTokens,
  type HinaTokens,
} from '../modules/auth/hinaAuth.js';

/** The id and the one loopback address registered for Akiba in `hina.module.json` (`clients`). */
export const LAUNCH_CLIENT_ID = 'akiba-standalone';
export const LAUNCH_CALLBACK_PORT = 47183;
export const LAUNCH_REDIRECT_URI = `http://127.0.0.1:${LAUNCH_CALLBACK_PORT}/hina-callback`;

const WAIT_MS = 120_000;

interface Link {
  refreshToken: string;
}

const linkFile = (dataDir: string): string => path.join(dataDir, 'hina-link.json');

async function readLink(dataDir: string): Promise<Link | undefined> {
  try {
    const parsed = JSON.parse(await readFile(linkFile(dataDir), 'utf8')) as Partial<Link>;
    return typeof parsed.refreshToken === 'string'
      ? { refreshToken: parsed.refreshToken }
      : undefined;
  } catch {
    return undefined;
  }
}

async function writeLink(dataDir: string, link: Link): Promise<void> {
  await mkdir(dataDir, { recursive: true });
  const file = linkFile(dataDir);
  await writeFile(`${file}.tmp`, JSON.stringify(link), { mode: 0o600 });
  await chmod(`${file}.tmp`, 0o600).catch(() => undefined);
  await rename(`${file}.tmp`, file);
}

export interface HinaLinkOptions {
  /** Where Akiba keeps its launcher files (the stored link, the first-move answer). */
  dataDir: string;
  /** Opens a page for the person. Replaced in tests. */
  openUrl?: (url: string) => void;
  waitMs?: number;
  log?: (line: string) => void;
}

export function openInBrowser(url: string): void {
  // `start` is a cmd built-in; the empty string is the window title it would otherwise take from the quoted address.
  const child =
    process.platform === 'win32'
      ? spawn('cmd', ['/c', 'start', '', url], {
          detached: true,
          stdio: 'ignore',
          windowsHide: true,
        })
      : spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [url], {
          detached: true,
          stdio: 'ignore',
        });
  child.on('error', () => undefined);
  child.unref();
}

/** Waits for Hina to send the browser back to the loopback address, and answers the code it carries. */
function waitForCode(state: string, waitMs: number): Promise<string | undefined> {
  return new Promise((resolve) => {
    let finished = false;
    const done = (code: string | undefined): void => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      server.close();
      server.closeAllConnections();
      resolve(code);
    };
    const server = createServer((req, res) => {
      const url = new URL(req.url ?? '/', LAUNCH_REDIRECT_URI);
      if (url.pathname !== '/hina-callback') {
        res.writeHead(404).end();
        return;
      }
      const code = url.searchParams.get('code');
      const ok = url.searchParams.get('state') === state && code !== null && code !== '';
      res
        .writeHead(ok ? 200 : 400, {
          'content-type': 'text/html; charset=utf-8',
          'cache-control': 'no-store',
        })
        .end(
          `<!doctype html><meta charset="utf-8"><title>Akiba</title><p style="font:16px system-ui;margin:3rem">${
            ok
              ? 'Signed in. You can close this tab and go back to Akiba.'
              : 'Sign-in did not finish. Go back to Akiba and try again.'
          }</p>`,
        );
      done(ok ? code : undefined);
    });
    const timer = setTimeout(() => done(undefined), waitMs);
    server.on('error', () => done(undefined));
    server.listen(LAUNCH_CALLBACK_PORT, '127.0.0.1');
  });
}

/** What `resolveMode` asks as `signedIn`. A throw or `false` keeps Akiba on its own server. */
export function createSignInWithHina(options: HinaLinkOptions): {
  signedIn(baseUrl: string): Promise<boolean>;
  /** A short-lived Hina access token from the last sign-in of this run; never stored. */
  accessToken(): string | undefined;
} {
  let access: string | undefined;
  const log = options.log ?? (() => undefined);

  async function keep(tokens: HinaTokens): Promise<void> {
    access = tokens.accessToken;
    await writeLink(options.dataDir, { refreshToken: tokens.refreshToken });
  }

  return {
    accessToken: () => access,
    async signedIn(baseUrl) {
      const stored = await readLink(options.dataDir);
      if (stored !== undefined) {
        try {
          await keep(
            await refreshTokens({
              hinaUrl: baseUrl,
              clientId: LAUNCH_CLIENT_ID,
              refreshToken: stored.refreshToken,
            }),
          );
          return true;
        } catch {
          // Signed out in Hina, or the link is old: forget it and ask again below.
          await rm(linkFile(options.dataDir), { force: true });
        }
      }
      const pkce = createPkce();
      const state = randomState();
      const waiting = waitForCode(state, options.waitMs ?? WAIT_MS);
      log('Opening Hina to sign in. Finish there, then come back.');
      (options.openUrl ?? openInBrowser)(
        authorizeUrl({
          hinaUrl: baseUrl,
          clientId: LAUNCH_CLIENT_ID,
          redirectUri: LAUNCH_REDIRECT_URI,
          challenge: pkce.challenge,
          state,
        }),
      );
      const code = await waiting;
      if (code === undefined) return false;
      await keep(
        await exchangeCode({
          hinaUrl: baseUrl,
          clientId: LAUNCH_CLIENT_ID,
          redirectUri: LAUNCH_REDIRECT_URI,
          code,
          verifier: pkce.verifier,
        }),
      );
      return true;
    },
  };
}
