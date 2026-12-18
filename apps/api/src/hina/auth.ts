import type { ModuleContext } from './contract.js';
import type { RequestHandler } from 'express';
import type { DbClient } from '../db/index.js';
import { HttpError } from '../lib/errors.js';
import type { AuthContext } from '../middleware/auth.js';
import type { AccountAuth } from '../modules/account/index.js';
import { loadProfile } from '../modules/auth/auth.service.js';
import type { UserEnsurer } from './user.js';

/** Stands in for the session id: Hina owns sessions, Akiba has none. */
export const HINA_SESSION = 'hina';

/**
 * Who is calling, inside Hina: the host's identity (`ctx.auth.getAuth`) in the shape the rest of Akiba already
 * reads (`getAuth(res)`), with the person's own `user` row created on first use. The host provides sign-in,
 * sessions and rate limits, so none of that is added here.
 */
export function createHinaAuth(options: {
  readonly ctx: ModuleContext;
  readonly db: DbClient;
  readonly users: UserEnsurer;
}): AccountAuth {
  const { ctx, db, users } = options;
  const authenticated: RequestHandler = (req, res, next) => {
    let who;
    try {
      who = ctx.auth.getAuth(req);
    } catch (error) {
      next(error);
      return;
    }
    users
      .ensure(who)
      .then(() => {
        const auth: AuthContext = {
          userId: who.userId,
          workspaceId: who.workspaceId,
          sessionId: HINA_SESSION,
        };
        res.locals.auth = auth;
        next();
      })
      .catch(next);
  };

  return {
    authenticated: [authenticated],
    // Hina has verified the person; there is no mailbox to check.
    verifiedEmail: (_req, _res, next) => {
      next();
    },
    service: {
      getProfile: (userId) => loadProfile(db, userId),
      deleteAccount: () =>
        Promise.reject(
          new HttpError({
            status: 409,
            code: 'MANAGED_BY_HINA',
            slug: 'managed-by-hina',
            title: 'Managed in Hina',
            detail:
              'This account is managed in Hina. Delete or export it from Hina’s own settings.',
          }),
        ),
    },
  };
}
