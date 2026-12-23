import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  assertOnlyPlatform,
  findNativePackage,
  parseOptions,
  sqlToLf,
} from '../../../../scripts/hina-native.mjs';

function pe(machine = 0x8664): Buffer {
  const file = Buffer.alloc(96);
  file.write('MZ', 0, 'latin1');
  file.writeUInt32LE(64, 0x3c);
  file.write('PE\0\0', 64, 'latin1');
  file.writeUInt16LE(machine, 68);
  return file;
}

function elf(machine = 0x3e): Buffer {
  const file = Buffer.alloc(64);
  file.write('\x7fELF', 0, 'latin1');
  file[4] = 2;
  file[5] = 1;
  file.writeUInt16LE(machine, 18);
  return file;
}

let root: string;
beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'akiba-native-'));
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

async function put(file: string, content: Buffer | string): Promise<string> {
  const full = path.join(root, file);
  await mkdir(path.dirname(full), { recursive: true });
  await writeFile(full, content);
  return full;
}

describe('parseOptions', () => {
  it('builds for this machine without --platform', () => {
    expect(parseOptions([], 'win32-x64')).toMatchObject({
      platform: 'win32-x64',
      explicit: false,
      nativeDir: undefined,
    });
  });

  it('reads both options in either form', () => {
    expect(
      parseOptions(['--platform=linux-x64', '--native-dir', 'natives'], 'win32-x64'),
    ).toMatchObject({
      platform: 'linux-x64',
      explicit: true,
      nativeDir: path.resolve('natives'),
    });
  });

  it('refuses an unknown platform and a missing value', () => {
    expect(() => parseOptions(['--platform', 'linux-arm64'])).toThrow('linux-arm64');
    expect(() => parseOptions(['--platform'])).toThrow('needs a value');
  });
});

describe('assertOnlyPlatform', () => {
  it('passes files for the platform, scripts and wasm', async () => {
    await put('a/addon.node', elf());
    await put('a/libvips.so.42.1', elf());
    await put('a/index.js', 'module.exports = 1;');
    await put('a/core.wasm', '\0asm');
    await expect(assertOnlyPlatform(root, 'linux-x64')).resolves.toBeUndefined();
  });

  it.each([
    ['a Windows library', 'addon.node', pe()],
    ['another processor', 'addon.node', elf(0xb7)],
    ['a program with no extension', 'bin/tool', pe()],
    ['a native name with no PE or ELF header', 'lib.dylib', Buffer.from('text')],
  ])('refuses %s', async (_what, name, content) => {
    await put(name, content);
    await expect(assertOnlyPlatform(root, 'linux-x64')).rejects.toThrow(path.normalize(name));
  });
});

describe('findNativePackage', () => {
  const wanted = { name: '@x/bind-linux-x64-gnu', version: '1.2.3', platform: 'linux-x64' };
  const make = async (dir: string, version: string, binary: Buffer) => {
    await put(`${dir}/package.json`, JSON.stringify({ name: wanted.name, version }));
    await put(`${dir}/bind.node`, binary);
    return path.join(root, dir);
  };

  it('takes the first candidate with the right version and binary', async () => {
    const old = await make('old', '1.0.0', elf());
    const wrong = await make('wrong', '1.2.3', pe());
    const good = await make('good', '1.2.3', elf());
    await expect(
      findNativePackage({ ...wanted, candidates: [undefined, old, wrong, good] }),
    ).resolves.toBe(good);
  });

  it('names the package and version when none fits', async () => {
    await expect(
      findNativePackage({ ...wanted, candidates: [path.join(root, 'none')] }),
    ).rejects.toThrow('@x/bind-linux-x64-gnu@1.2.3');
  });
});

describe('sqlToLf', () => {
  it('changes CRLF in .sql files only', async () => {
    const sql = await put('m/1/migration.sql', 'SELECT 1;\r\n-- é\r\n');
    const lock = await put('m/lock.toml', 'a\r\n');
    await sqlToLf(root);
    expect(await readFile(sql, 'utf8')).toBe('SELECT 1;\n-- é\n');
    expect(await readFile(lock, 'utf8')).toBe('a\r\n');
  });
});
