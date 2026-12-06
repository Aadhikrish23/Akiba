import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { Argon2idHasher } from '../modules/auth/password.js';
import { createDb, type DbTransaction } from './index.js';

const USER_COUNT = 100;
const RECORDS_PER_USER = 5;
const TOTAL_ENTRIES = USER_COUNT * RECORDS_PER_USER;
const TOTAL_TITLES = RECORDS_PER_USER * 2;
const EMAIL_PREFIX = 'akiba-load-';
const EMAIL_DOMAIN = '@example.test';
const TITLE_PREFIX = 'Akiba Load Test Fixture ';
const CONFIRMATION = 'YES_I_AM_ON_A_DISPOSABLE_TEST_DATABASE';

function required(name: string): string {
  const value = process.env[name];
  if (value === undefined || value.trim() === '') {
    throw new Error(`${name} is required`);
  }
  return value;
}

function integerEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
  return value;
}

function emailFor(index: number): string {
  return `${EMAIL_PREFIX}${String(index + 1).padStart(3, '0')}${EMAIL_DOMAIN}`;
}

function titleName(index: number): string {
  return `${TITLE_PREFIX}${String(index + 1).padStart(3, '0')}`;
}

type LoadTestTitle = {
  id: string;
  titleRomaji: string;
};

async function ensureTitles(tx: DbTransaction): Promise<LoadTestTitle[]> {
  const names = Array.from({ length: TOTAL_TITLES }, (_, index) => titleName(index));
  const existing = await tx.title.findMany({
    where: { titleRomaji: { in: names } },
    select: { id: true, titleRomaji: true },
    orderBy: { id: 'asc' },
  });

  const byName = new Map<string, { id: string; titleRomaji: string }>();
  for (const title of existing) {
    if (title.titleRomaji !== null && !byName.has(title.titleRomaji)) {
      byName.set(title.titleRomaji, { id: title.id, titleRomaji: title.titleRomaji });
    }
  }

  const missing = names.filter((name) => !byName.has(name));
  if (missing.length > 0) {
    await tx.title.createMany({
      data: missing.map((name) => ({
        kind: 'tv' as const,
        titleRomaji: name,
        titleEnglish: name,
        status: 'finished' as const,
        episodesTotal: 12,
        durationMin: 24,
        stale: true,
      })),
    });
  }

  const titles = await tx.title.findMany({
    where: { titleRomaji: { in: names } },
    select: { id: true, titleRomaji: true },
    orderBy: { id: 'asc' },
  });
  const unique = new Map<string, { id: string; titleRomaji: string }>();
  for (const title of titles) {
    if (title.titleRomaji !== null && !unique.has(title.titleRomaji)) {
      unique.set(title.titleRomaji, { id: title.id, titleRomaji: title.titleRomaji });
    }
  }

  if (unique.size !== TOTAL_TITLES) {
    throw new Error(
      `Expected ${TOTAL_TITLES} distinct load-test titles; found ${unique.size}`,
    );
  }
  return names.map((name) => {
    const title = unique.get(name);
    if (title === undefined) throw new Error(`Missing load-test title: ${name}`);
    return title;
  });
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Refusing to seed load-test data when NODE_ENV=production');
  }
  if (process.env.NODE_ENV !== 'test') {
    throw new Error('Set NODE_ENV=test before running the load-test seed');
  }
  if (required('AKIBA_LOAD_SEED_CONFIRM') !== CONFIRMATION) {
    throw new Error(
      'Set AKIBA_LOAD_SEED_CONFIRM to the exact disposable-database confirmation phrase',
    );
  }

  const databaseUrl = required('DATABASE_URL');
  const password = required('AKIBA_LOAD_TEST_PASSWORD');
  if ([...password].length < 12 || [...password].length > 128) {
    throw new Error('AKIBA_LOAD_TEST_PASSWORD must be 12 to 128 characters');
  }

  const memoryKib = integerEnv('AUTH_ARGON2_MEMORY_KIB', 19_456);
  const timeCost = integerEnv('AUTH_ARGON2_TIME_COST', 2);
  const pepper = process.env.AUTH_PASSWORD_PEPPER;
  const hasher = new Argon2idHasher({
    memoryKib,
    timeCost,
    ...(pepper === undefined || pepper === '' ? {} : { pepper }),
  });

  // Hash separately for each account so every account gets an independent random salt.
  const passwordHashes: string[] = [];
  for (let index = 0; index < USER_COUNT; index += 1) {
    passwordHashes.push(await hasher.hash(password));
  }

  const db = createDb({ databaseUrl, maxConnections: 2 });
  try {
    const manifest = await db.client.$transaction(
      async (tx) => {
        const users: { id: string; email: string }[] = [];
        for (let index = 0; index < USER_COUNT; index += 1) {
          const email = emailFor(index);
          const passwordHash = passwordHashes[index];
          if (passwordHash === undefined) throw new Error(`Missing password hash for ${email}`);
          const user = await tx.user.upsert({
            where: { email },
            create: {
              email,
              passwordHash,
              emailVerifiedAt: new Date(),
              displayName: `Akiba Load ${String(index + 1).padStart(3, '0')}`,
            },
            update: {
              passwordHash,
              emailVerifiedAt: new Date(),
              deletedAt: null,
              purgeAfter: null,
            },
            select: { id: true, email: true },
          });
          users.push(user);
        }
  
        const allTitles = await ensureTitles(tx);
        const titles = allTitles.slice(0, RECORDS_PER_USER);
        const writeTitles = allTitles.slice(RECORDS_PER_USER);
        const userIds = users.map((user) => user.id);
        const titleIds = titles.map((title) => title.id);
        const entries = users.flatMap((user) =>
          titles.map((title) => ({
            userId: user.id,
            titleId: title.id,
            status: 'planned' as const,
          })),
        );
  
        if (entries.length !== TOTAL_ENTRIES) {
          throw new Error(
            `Internal count mismatch: expected ${TOTAL_ENTRIES}, built ${entries.length}`,
          );
        }
  
        await tx.libraryEntry.createMany({ data: entries, skipDuplicates: true });
  
        const storedEntries = await tx.libraryEntry.findMany({
          where: { userId: { in: userIds }, titleId: { in: titleIds } },
          select: { userId: true, titleId: true },
        });
        const perUser = new Map<string, number>();
        for (const entry of storedEntries) {
          perUser.set(entry.userId, (perUser.get(entry.userId) ?? 0) + 1);
        }
  
        if (
          storedEntries.length !== TOTAL_ENTRIES ||
          users.some((user) => perUser.get(user.id) !== RECORDS_PER_USER)
        ) {
          throw new Error(
            `Verification failed: expected ${USER_COUNT} users × ${RECORDS_PER_USER} entries; ` +
              `found ${storedEntries.length} entries`,
          );
        }
  
        return {
          generatedAt: new Date().toISOString(),
          users: users.map((user) => ({ id: user.id, email: user.email })),
          titles: titles.map((title) => ({ id: title.id, name: title.titleRomaji })),
          writeTitles: writeTitles.map((title) => ({ id: title.id, name: title.titleRomaji })),
          expectedEntries: TOTAL_ENTRIES,
        };
  
      },
      { maxWait: 10_000, timeout: 60_000 },
    );

    const manifestPath = resolve(
      process.env.AKIBA_LOAD_MANIFEST_PATH ?? 'tests/load/.generated/seed-manifest.json',
    );
    await mkdir(dirname(manifestPath), { recursive: true });
    await writeFile(
      manifestPath,
      `${JSON.stringify(manifest, null, 2)}\n`,
      { mode: 0o600 },
    );
    await chmod(manifestPath, 0o600);

    console.log('Akiba load-test seed completed.');
    console.log(`Users: ${manifest.users.length}`);
    console.log(`Read-fixture titles: ${manifest.titles.length}`);
    console.log(`Write-fixture titles: ${manifest.writeTitles.length}`);
    console.log(`Library entries: ${manifest.expectedEntries}`);
    console.log(`Manifest: ${manifestPath}`);
    console.log('The test password is not printed. Keep it in your local environment only.');
  } finally {
    await db.close();
  }
}

main().catch((error: unknown) => {
  console.error('Akiba load-test seed failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
