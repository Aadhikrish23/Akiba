// Native files in the Hina package: which platform to build for, where its files come from, and a check that
// nothing built for another platform got in. Used by build-hina-package.mjs; downloads nothing.
import { existsSync } from 'node:fs';
import { open, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

const PLATFORMS = ['win32-x64', 'linux-x64'];

/** Reads --platform and --native-dir. `explicit` is false when the package is for this machine by default. */
export function parseOptions(argv, host = `${process.platform}-${process.arch}`) {
  const value = (name) => {
    const at = argv.findIndex((arg) => arg === name || arg.startsWith(`${name}=`));
    if (at === -1) return undefined;
    const given = argv[at] === name ? argv[at + 1] : argv[at].slice(name.length + 1);
    if (!given || given.startsWith('--')) throw new Error(`${name} needs a value`);
    return given;
  };
  const platform = value('--platform');
  const target = platform ?? host;
  if (!PLATFORMS.includes(target)) {
    throw new Error(`--platform must be ${PLATFORMS.join(' or ')}, not ${target}`);
  }
  const nativeDir = value('--native-dir');
  return {
    platform: target,
    host,
    explicit: platform !== undefined,
    nativeDir: nativeDir === undefined ? undefined : path.resolve(nativeDir),
  };
}

/** The platform a file header is for ('other' when it is neither of ours), or null when it is not native. */
async function headerPlatform(file) {
  const handle = await open(file, 'r');
  try {
    const read = async (position, length) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await handle.read(buffer, 0, length, position);
      return buffer.subarray(0, bytesRead);
    };
    const head = await read(0, 64);
    const magic = head.subarray(0, 4).toString('hex');
    if (magic === '7f454c46') {
      // 64-bit, little-endian, x86-64
      const x64 = head.length >= 20 && head[4] === 2 && head[5] === 1;
      return x64 && head.readUInt16LE(18) === 0x3e ? 'linux-x64' : 'other';
    }
    if (head.subarray(0, 2).toString('latin1') === 'MZ') {
      if (head.length < 64) return 'other';
      const pe = await read(head.readUInt32LE(0x3c), 6);
      const isPe = pe.length === 6 && pe.subarray(0, 4).toString('latin1') === 'PE\0\0';
      return isPe && pe.readUInt16LE(4) === 0x8664 ? 'win32-x64' : 'other';
    }
    // Mach-O, thin or universal
    return ['feedface', 'feedfacf', 'cefaedfe', 'cffaedfe', 'cafebabe'].includes(magic)
      ? 'other'
      : null;
  } finally {
    await handle.close();
  }
}

const NATIVE_NAME = /\.(node|dll|exe|dylib|so)(\.\d+)*$/i;

async function files(dir) {
  const entries = await readdir(dir, { withFileTypes: true, recursive: true });
  return entries
    .filter((entry) => !entry.isDirectory())
    .map((entry) => path.join(entry.parentPath, entry.name));
}

/** Native files under `dir`, told by header or by name. */
async function nativeFiles(dir) {
  const found = [];
  for (const file of await files(dir)) {
    const platform = await headerPlatform(file);
    if (platform !== null || NATIVE_NAME.test(file)) {
      found.push({ file, platform: platform ?? 'other' });
    }
  }
  return found;
}

export async function assertOnlyPlatform(stage, platform) {
  const foreign = (await nativeFiles(stage)).filter((native) => native.platform !== platform);
  if (foreign.length === 0) return;
  const list = foreign.map((native) => `  ${path.relative(stage, native.file)}`).join('\n');
  throw new Error(`the stage holds native files that are not for ${platform}:\n${list}`);
}

/** The first of `candidates` that is `name` at `version` and really holds a native file for `platform`. */
export async function findNativePackage({ name, version, platform, candidates }) {
  for (const dir of candidates.filter(Boolean)) {
    const manifest = path.join(dir, 'package.json');
    if (!existsSync(manifest)) continue;
    const pkg = JSON.parse(await readFile(manifest, 'utf8'));
    if (pkg.name !== name || pkg.version !== version) continue;
    if ((await nativeFiles(dir)).some((native) => native.platform === platform)) return dir;
  }
  throw new Error(
    `missing ${name}@${version} (with its ${platform} native file): ` +
      `install it, or put it in --native-dir as <dir>/${name}`,
  );
}

/** Gives staged .sql files the LF line ends git stores, whatever the checkout converted them to. */
export async function sqlToLf(dir) {
  for (const file of await files(dir)) {
    if (!file.endsWith('.sql')) continue;
    const text = await readFile(file, 'latin1');
    if (text.includes('\r\n')) await writeFile(file, text.replaceAll('\r\n', '\n'), 'latin1');
  }
}
