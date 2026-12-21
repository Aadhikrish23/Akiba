import { timingSafeEqual } from 'node:crypto';
import { Router, type CookieOptions, type Request, type RequestHandler } from 'express';
import type { HinaSignInConfig } from '../../config/env.js';
import { Prisma, type DbClient } from '../../db/index.js';
import { notFound } from '../../lib/errors.js';
import type { Logger } from '../../lib/logger.js';
import {
  authorizeUrl,
  createHinaVerifier,
  createPkce,
  exchangeCode,
  randomState,
  revokeTokens,
} from './hinaAuth.js';
import type { RefreshTokenStore } from './refreshTokens.js';
import { noStore, setRefreshCookie } from './transport.js';

/** Holds the PKCE verifier between the click and Hina's answer (`<state>.<verifier>`), on this path only. */
const PKCE_COOKIE = { name: 'akiba_hina_pkce', path: '/v1/auth/hina', maxAgeMs: 10 * 60 * 1000 };

export interface HinaSignInOptions {
  /** Absent: the button is hidden and the other routes answer 404. */
  readonly config: HinaSignInConfig | undefined;
  readonly db: DbClient;
  readonly refreshTokens: RefreshTokenStore;
  readonly logger: Logger;
  readonly now: () => Date;
  readonly cookieSecure: boolean;
  /** Origin of the web app; the person lands back there once signed in. */
  readonly webBaseUrl: string;
  readonly ipLimiter: RequestHandler;
}

const sameText = (a: string, b: string): boolean => {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
};

function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.get('cookie') ?? '').split(';')) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return undefined;
}

/**
 * "Sign in with Hina" for standalone Akiba (guide A8): authorization code + PKCE against Hina, then an ordinary Akiba
 * session. The password login stays as it is. Hina's tokens are used once to learn who signed in and are then revoked;
 * Akiba keeps its own refresh family, so logging out and every other route work as before.
 */
export function createHinaSignInRouter(options: HinaSignInOptions): Router {
  const { config, db, refreshTokens, logger, now, cookieSecure, webBaseUrl } = options;
  const log = logger.child({ module: 'auth-hina' });
  const router = Router();
  router.use(options.ipLimiter, noStore);

  const verifier = config === undefined ? undefined : createHinaVerifier({ hinaUrl: config.url });
  const back = (outcome: 'failed' | 'cancelled'): string => `${webBaseUrl}/login?hina=${outcome}`;
  const pkceCookie = (): CookieOptions => ({
    httpOnly: true,
    secure: cookieSecure,
    sameSite: 'lax',
    path: PKCE_COOKIE.path,
  });

  router.get('/status', (_req, res) => {
    res.json({ enabled: config !== undefined });
  });

  router.get('/start', (_req, res, next) => {
    if (config === undefined) {
      next(notFound());
      return;
    }
    const pkce = createPkce();
    const state = randomState();
    res.cookie(PKCE_COOKIE.name, `${state}.${pkce.verifier}`, {
      ...pkceCookie(),
      maxAge: PKCE_COOKIE.maxAgeMs,
    });
    res.redirect(
      authorizeUrl({
        hinaUrl: config.url,
        clientId: config.clientId,
        redirectUri: config.redirectUri,
        challenge: pkce.challenge,
        state,
      }),
    );
  });

  /** The Akiba account for a Hina user: the linked one, or a new one on first sign-in. Null when it is being deleted. */
  async function accountFor(hinaUserId: string): Promise<string | null> {
    const find = () =>
      db.oAuthAccount.findUnique({
        where: { provider_providerUserId: { provider: 'hina', providerUserId: hinaUserId } },
        select: { user: { select: { id: true, deletedAt: true } } },
      });
    let linked = await find();
    if (linked === null) {
      try {
        // Hina does not hand over an email, so the account gets a placeholder address like the mirror user inside Hina.
        const user = await db.user.create({
          data: {
            email: `hina-${hinaUserId}@hina.invalid`,
            emailVerifiedAt: now(),
            oauthAccounts: { create: { provider: 'hina', providerUserId: hinaUserId } },
          },
          select: { id: true },
        });
        return user.id;
      } catch (error) {
        // Two first sign-ins at once: the other one won, use its account.
        if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
          throw error;
        }
        linked = await find();
      }
    }
    return linked === null || linked.user.deletedAt !== null ? null : linked.user.id;
  }

  router.get('/callback', async (req, res, next) => {
    if (config === undefined || verifier === undefined) {
      next(notFound());
      return;
    }
    const held = readCookie(req, PKCE_COOKIE.name);
    res.clearCookie(PKCE_COOKIE.name, pkceCookie());
    const { code, state, error } = req.query;
    if (typeof error === 'string') {
      res.redirect(back('cancelled'));
      return;
    }
    const dot = held?.indexOf('.') ?? -1;
    if (
      held === undefined ||
      dot < 1 ||
      typeof code !== 'string' ||
      typeof state !== 'string' ||
      !sameText(held.slice(0, dot), state)
    ) {
      log.info({ event: 'hina_signin_refused' }, 'sign in with Hina refused: state did not match');
      res.redirect(back('failed'));
      return;
    }
    try {
      const tokens = await exchangeCode({
        hinaUrl: config.url,
        clientId: config.clientId,
        redirectUri: config.redirectUri,
        code,
        verifier: held.slice(dot + 1),
      });
      // Only needed to learn who this is; Akiba runs its own session from here.
      void revokeTokens({ hinaUrl: config.url, refreshToken: tokens.refreshToken }).catch(
        () => undefined,
      );
      const identity = await verifier.verify(tokens.accessToken);
      const userId = identity === null ? null : await accountFor(identity.userId);
      if (userId === null) {
        res.redirect(back('failed'));
        return;
      }
      const refresh = await refreshTokens.startFamily(userId, req.get('user-agent'));
      setRefreshCookie(res, refresh.token, refresh.expiresAt, { secure: cookieSecure, now: now() });
      log.info({ event: 'login', userId, via: 'hina' }, 'login succeeded through Hina');
      res.redirect(`${webBaseUrl}/`);
    } catch (failure) {
      log.warn(
        {
          event: 'hina_signin_failed',
          error: failure instanceof Error ? failure.message : 'unknown',
        },
        'sign in with Hina failed',
      );
      res.redirect(back('failed'));
    }
  });

  return router;
}
