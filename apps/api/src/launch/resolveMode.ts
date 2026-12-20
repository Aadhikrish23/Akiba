/**
 * Lets a standalone product decide, once at launch, whether to use the Hina installed on this computer or to start its
 * own server. Copy this file into the product: it needs no Hina code and no dependencies.
 *
 * Module code never calls this. Only the product's launcher does, before it starts a server.
 */
import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

export type Mode =
  | { mode: 'hina'; baseUrl: string }
  | { mode: 'standalone'; reason: 'not_installed' | 'module_missing' | 'unreachable' | 'not_signed_in' };

export interface ResolveOptions {
  /** The product's module id, e.g. `akiba`. Without that module installed, Hina cannot serve the product. */
  moduleId: string;
  /**
   * Whether this person has a Hina account and is signed in (Sign in with Hina; show the sign-in once if needed).
   * False, or a throw, keeps the product standalone.
   */
  signedIn: (baseUrl: string) => Promise<boolean>;
  dataDir?: string;
  timeoutMs?: number;
}

interface Info {
  hostPort: number;
  state: string;
  launcher?: { command: string; args: string[]; cwd: string };
}

const hinaDir = (env: NodeJS.ProcessEnv) => env.HINA_DATA_DIR || path.join(env.LOCALAPPDATA || path.join(env.HOME || '.', '.local', 'share'), 'Hina');

async function readInfo(dir: string): Promise<Info | null> {
  try {
    const info = JSON.parse(await readFile(path.join(dir, 'runtime.json'), 'utf8')) as Info;
    return Number.isInteger(info.hostPort) && info.hostPort > 0 && info.hostPort < 65536 ? info : null;
  } catch {
    return null;
  }
}

async function call(url: string, method: string, ms: number): Promise<boolean> {
  try {
    return (await fetch(url, { method, signal: AbortSignal.timeout(ms) })).ok;
  } catch {
    return false;
  }
}

/** Never hangs: after `timeoutMs` the product runs on its own, and should say that Hina was unavailable. */
export async function resolveMode(opts: ResolveOptions): Promise<Mode> {
  const dir = opts.dataDir ?? hinaDir(process.env);
  const timeout = opts.timeoutMs ?? 30_000;
  const end = Date.now() + timeout;
  let info = await readInfo(dir);
  if (!info) return { mode: 'standalone', reason: 'not_installed' };

  const base = () => `http://127.0.0.1:${info!.hostPort}`;
  if (!(await call(`${base()}/hina/supervisor/status`, 'GET', 2000))) {
    const launch = info.launcher;
    if (!launch) return { mode: 'standalone', reason: 'unreachable' };
    const child = spawn(launch.command, launch.args, { cwd: launch.cwd, detached: true, windowsHide: true, stdio: 'ignore', env: { ...process.env, HINA_DATA_DIR: dir } });
    child.on('error', () => {});
    child.unref();
    do {
      if (Date.now() >= end) return { mode: 'standalone', reason: 'unreachable' };
      await new Promise((r) => setTimeout(r, 300));
      info = (await readInfo(dir)) ?? info;
    } while (!(await call(`${base()}/hina/supervisor/status`, 'GET', 1000)));
  }
  if (!(await call(`${base()}/hina/supervisor/wake`, 'POST', Math.max(1000, end - Date.now())))) return { mode: 'standalone', reason: 'unreachable' };
  // The module's screen code is public static files, so this says whether the module is installed without signing in.
  if (!(await call(`${base()}/m/${encodeURIComponent(opts.moduleId)}/_web/plugin.js`, 'GET', 5000))) return { mode: 'standalone', reason: 'module_missing' };
  const signedIn = await opts.signedIn(base()).catch(() => false);
  return signedIn ? { mode: 'hina', baseUrl: base() } : { mode: 'standalone', reason: 'not_signed_in' };
}
