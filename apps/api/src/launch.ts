/**
 * Launcher (launch plan L5): decides, once, whether to open Akiba on the Hina installed on this computer or to start
 * Akiba's own server exactly as before. It runs before any server. Module code never asks whether it is inside Hina.
 *
 *   node --env-file-if-exists=.env dist/launch.js
 *
 *   - No Hina, or Hina cannot serve Akiba: the standalone server starts (`server.ts`, unchanged).
 *   - Hina is there, the person is signed in and Hina holds their library (or there is no old library to move):
 *     no server starts; Akiba opens in Hina at /app/akiba.
 *   - Hina is there but empty while an old library exists: asked once whether to move it; until it is moved,
 *     Akiba keeps using its own library. The two libraries are never merged.
 *
 * `AKIBA_USE_HINA=off` skips all of this and starts the standalone server at once. `AKIBA_OPEN_BROWSER=off` prints
 * addresses instead of opening a browser (for scripts and tests).
 */
import path from 'node:path';
import { readEnv } from './config/readEnv.js';
import {
  askOnce,
  hinaHasLibrary,
  moveInstructions,
  oldLibraryExists,
  readAnswer,
  saveAnswer,
} from './launch/firstMove.js';
import { createSignInWithHina, openInBrowser } from './launch/hinaLink.js';
import { resolveMode } from './launch/resolveMode.js';

const say = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

function launcherDir(env: Record<string, string | undefined>): string {
  if (env['AKIBA_DATA_DIR']) return path.resolve(env['AKIBA_DATA_DIR']);
  const base = env['LOCALAPPDATA'] ?? path.join(env['HOME'] ?? '.', '.local', 'share');
  return path.join(base, 'Akiba');
}

let started = false;
async function startStandalone(): Promise<void> {
  started = true;
  await import('./server.js');
}

async function main(): Promise<void> {
  const env = readEnv();
  if (env['AKIBA_USE_HINA'] === 'off') return startStandalone();

  const dataDir = launcherDir(env);
  const open =
    env['AKIBA_OPEN_BROWSER'] === 'off' ? (url: string) => say(`Open: ${url}`) : openInBrowser;
  const link = createSignInWithHina({ dataDir, log: say, openUrl: open });
  const mode = await resolveMode({
    moduleId: 'akiba',
    signedIn: (baseUrl) => link.signedIn(baseUrl),
  });

  if (mode.mode === 'standalone') {
    if (mode.reason !== 'not_installed') {
      say('Hina unavailable, using the local library.');
      say(`(${mode.reason})`);
    }
    return startStandalone();
  }

  const empty = !(await hinaHasLibrary(mode.baseUrl, link.accessToken()));
  if (empty && (await oldLibraryExists(env['DATABASE_URL']))) {
    let answer = await readAnswer(dataDir);
    if (answer === undefined) {
      if (process.stdin.isTTY) {
        answer = (await askOnce(
          'Akiba found a library on this computer and Hina has none yet. Move it into Hina? (y/N) ',
        ))
          ? 'yes'
          : 'no';
        await saveAnswer(dataDir, answer);
      } else {
        say(
          'Hina has no library yet and this computer has one. Run Akiba in a terminal once to choose.',
        );
      }
    }
    if (answer === 'yes') for (const line of moveInstructions()) say(line);
    say('Using the local library.');
    return startStandalone();
  }

  const address = `${mode.baseUrl}/app/akiba`;
  say(`Akiba is open in Hina: ${address}`);
  open(address);
}

main().catch((error: unknown) => {
  if (started) throw error;
  // A launcher fault must not keep Akiba from starting: fall back to the standalone server.
  process.stderr.write(
    `Hina launch failed (${error instanceof Error ? error.message : 'unknown error'}); starting on its own.\n`,
  );
  void startStandalone();
});
