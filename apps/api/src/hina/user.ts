import type { DbClient } from '../db/index.js';

/** The address stored for a user Hina brought: Akiba never emails them, and it cannot clash with a real one. */
export const hinaEmail = (userId: string): string => `hina-${userId}@hina.invalid`;

/**
 * Inside Hina there is no Akiba sign-up: the person arrives with an identity from the host. Akiba keeps its
 * own `user` row for them (settings such as time zone and title language, and the owner that every library
 * row points at), created the first time they use the module. The row carries the host's workspace.
 */
export interface UserEnsurer {
  ensure(auth: { readonly userId: string; readonly workspaceId: string }): Promise<void>;
}

export function createUserEnsurer(options: {
  readonly db: DbClient;
  readonly now: () => Date;
}): UserEnsurer {
  const { db, now } = options;
  // A person seen once stays known for the life of the process, so a request costs no extra query.
  const known = new Set<string>();
  return {
    async ensure({ userId, workspaceId }) {
      const key = `${workspaceId}:${userId}`;
      if (known.has(key)) return;
      await db.user.createMany({
        data: [
          {
            id: userId,
            email: hinaEmail(userId),
            workspaceId,
            // Hina has already vouched for who this is.
            emailVerifiedAt: now(),
          },
        ],
        skipDuplicates: true,
      });
      known.add(key);
    },
  };
}
