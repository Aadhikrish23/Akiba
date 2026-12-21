import { DISPLAY_NAME_MAX_LENGTH } from '@akiba/shared';
import type { DbClient } from '../db/index.js';
import type { AuthInfo } from './contract.js';

/** The address stored for a user Hina brought: Akiba never emails them, and it cannot clash with a real one. */
export const hinaEmail = (userId: string): string => `hina-${userId}@hina.invalid`;

/**
 * Inside Hina there is no Akiba sign-up: the person arrives with an identity from the host. Akiba keeps its
 * own `user` row for them (settings such as time zone and title language, and the owner that every library
 * row points at), created the first time they use the module. The row carries the host's workspace. The name
 * Hina gives is only used to fill an empty one, so a name changed in Akiba stays.
 */
export interface UserEnsurer {
  ensure(auth: Pick<AuthInfo, 'userId' | 'workspaceId' | 'displayName'>): Promise<void>;
}

/** Hina's name, fitted to Akiba's rules. Null when there is nothing to greet the person with. */
function greetingName(name: string | undefined): string | null {
  const fitted = (name ?? '')
    .trim()
    .slice(0, DISPLAY_NAME_MAX_LENGTH)
    // A cut must not leave half of an emoji behind.
    .replace(/[\uD800-\uDBFF]$/, '')
    .trim();
  return fitted === '' ? null : fitted;
}

export function createUserEnsurer(options: {
  readonly db: DbClient;
  readonly now: () => Date;
}): UserEnsurer {
  const { db, now } = options;
  // A person seen once stays known for the life of the process, so a request costs no extra query.
  const known = new Set<string>();
  return {
    async ensure({ userId, workspaceId, displayName }) {
      const name = greetingName(displayName);
      const key = `${workspaceId}:${userId}:${name ?? ''}`;
      if (known.has(key)) return;
      await db.user.createMany({
        data: [
          {
            id: userId,
            email: hinaEmail(userId),
            workspaceId,
            displayName: name,
            // Hina has already vouched for who this is.
            emailVerifiedAt: now(),
          },
        ],
        skipDuplicates: true,
      });
      // Someone who was here before Hina passed a name still has none.
      if (name !== null) {
        await db.user.updateMany({
          where: { id: userId, displayName: null },
          data: { displayName: name },
        });
      }
      known.add(key);
    },
  };
}
