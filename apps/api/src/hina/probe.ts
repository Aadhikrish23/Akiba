import type { DbClient } from '../db/index.js';

/** The one title the conformance kit writes about; nobody else ever sees it (it is added only when the kit asks). */
export const PROBE_TITLE_ID = '00000000-0000-4000-8000-00000000a1b4';

export async function seedProbeTitle(db: DbClient): Promise<void> {
  await db.title.upsert({
    where: { id: PROBE_TITLE_ID },
    update: {},
    create: {
      id: PROBE_TITLE_ID,
      kind: 'tv',
      status: 'finished',
      titleRomaji: 'Conformance probe',
      episodesTotal: 12,
    },
  });
}
