import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';

const BASE_URL = (process.env.BASE_URL ?? '').replace(/\/$/, '');
const PASSWORD = process.env.AKIBA_LOAD_TEST_PASSWORD ?? '';
const MANIFEST_PATH = resolve(
  process.env.AKIBA_LOAD_MANIFEST_PATH ?? 'tests/load/.generated/seed-manifest.json',
);
const OUTPUT_DIR = resolve(process.env.OUTPUT_DIR ?? 'tests/load/.generated');
const LOGIN_DELAY_MS = Number(process.env.LOGIN_DELAY_MS ?? 6100);

if (!BASE_URL) throw new Error('Set BASE_URL to the staging API origin.');
if ([...PASSWORD].length < 12) {
  throw new Error('Set AKIBA_LOAD_TEST_PASSWORD (at least 12 characters).');
}
if (!Number.isInteger(LOGIN_DELAY_MS) || LOGIN_DELAY_MS < 0) {
  throw new Error('LOGIN_DELAY_MS must be a non-negative integer.');
}

const pause = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
const manifest = JSON.parse(await readFile(MANIFEST_PATH, 'utf8'));
if (!Array.isArray(manifest.users) || manifest.users.length !== 100) {
  throw new Error('Seed manifest must contain exactly 100 users.');
}
if (!Array.isArray(manifest.writeTitles) || manifest.writeTitles.length !== 50) {
  throw new Error('Seed manifest must contain exactly 50 write-only titles.');
}

const tokens = [];
for (let index = 0; index < manifest.users.length; index += 1) {
  const user = manifest.users[index];
  const response = await fetch(`${BASE_URL}/v1/auth/login`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      'X-Client': 'mobile/1.0',
    },
    body: JSON.stringify({ email: user.email, password: PASSWORD }),
  });

  if (!response.ok) {
    const body = (await response.text()).slice(0, 300);
    throw new Error(
      `Login failed for test account ${index + 1} (HTTP ${response.status}): ${body}`,
    );
  }

  const payload = await response.json();
  if (typeof payload.accessToken !== 'string' || payload.accessToken.length < 20) {
    throw new Error(
      `Login response for test account ${index + 1} did not contain an access token.`,
    );
  }
  tokens.push({ token: payload.accessToken });

  if (index < manifest.users.length - 1 && LOGIN_DELAY_MS > 0) {
    await pause(LOGIN_DELAY_MS);
  }
  if ((index + 1) % 10 === 0) {
    console.log(`Authenticated ${index + 1}/${manifest.users.length} test accounts.`);
  }
}

const assignments = ['token,titleId'];
for (const item of tokens) {
  for (const title of manifest.writeTitles) {
    assignments.push(`${item.token},${title.id}`);
  }
}
if (assignments.length !== 5001) {
  throw new Error(`Expected 5000 write assignments; built ${assignments.length - 1}.`);
}

await mkdir(OUTPUT_DIR, { recursive: true });
const tokenPath = resolve(OUTPUT_DIR, 'tokens.json');
const assignmentPath = resolve(OUTPUT_DIR, 'assignments.csv');
await writeFile(tokenPath, `${JSON.stringify(tokens, null, 2)}\n`, { mode: 0o600 });
await chmod(tokenPath, 0o600);
await writeFile(assignmentPath, `${assignments.join('\n')}\n`, { mode: 0o600 });
await chmod(assignmentPath, 0o600);

console.log('Load-test credentials and assignments prepared.');
console.log(`Distinct access tokens: ${tokens.length}`);
console.log(`Unique user/title assignments: ${assignments.length - 1}`);
console.log(`Token file: ${tokenPath}`);
console.log(`Assignments file: ${assignmentPath}`);
console.log('Treat both generated files as secrets. They are excluded from Git.');
