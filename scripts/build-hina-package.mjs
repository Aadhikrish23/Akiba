// Builds Akiba as a Hina module package (docs/module-package.md in Hina's repo).
//
//   node scripts/build-hina-package.mjs [--out dist/hina] [--pack]
//
// 1. builds the screens (apps/web, build:hina) and the Prisma client,
// 2. bundles the server and the importer into two JavaScript files, with every JavaScript dependency inside them,
// 3. stages server/, migrations, web/dist and the one native dependency (the password hasher) as real files,
// 4. with --pack, asks Hina's runtime to zip the stage into akiba-<version>.hinapkg (reads Hina's repo, never changes it).
//
// Nothing here touches the standalone build: `pnpm build` and the standalone server are unchanged.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const flag = (name) => {
  const at = process.argv.indexOf(name);
  return at === -1 ? undefined : (process.argv[at + 1] ?? true);
};
const out = path.resolve(repo, typeof flag('--out') === 'string' ? flag('--out') : 'dist/hina');
const stage = path.join(out, 'staging', 'akiba');
const hinaRepo = path.resolve(process.env.HINA_REPO ?? path.join(repo, '..', 'Hina'));

const web = createRequire(path.join(repo, 'apps', 'web', 'package.json'));
const { build } = web('vite');
const run = (file, args, cwd) => execFileSync(file, args, { cwd, stdio: 'inherit' });

await rm(stage, { recursive: true, force: true });
await mkdir(stage, { recursive: true });

// 1. screens (the plugin config scopes the CSS to #akiba-root) and the Prisma client, which must already be generated
const apiRoot = path.join(repo, 'apps', 'api');
if (!existsSync(path.join(apiRoot, 'src', 'generated', 'prisma', 'client.ts'))) {
  throw new Error('the Prisma client is not generated: run `pnpm generate` first');
}
const webRoot = path.join(repo, 'apps', 'web');
await build({
  configFile: path.join(webRoot, 'vite.plugin.config.ts'),
  root: webRoot,
  logLevel: 'warn',
});

// 2. server and importer: one bundle each, JavaScript dependencies inlined. The password hasher is native and the
// optional postgres add-on is absent, so those two stay as imports.
await build({
  configFile: false,
  root: path.join(repo, 'apps', 'api'),
  logLevel: 'warn',
  ssr: { noExternal: true },
  build: {
    ssr: true,
    target: 'node24',
    outDir: path.join(stage, 'server'),
    minify: false,
    sourcemap: false,
    rollupOptions: {
      external: ['@node-rs/argon2', 'pg-native'],
      input: {
        index: path.join(repo, 'apps', 'api', 'src', 'hina.ts'),
        import: path.join(repo, 'apps', 'api', 'src', 'hina', 'importEntry.ts'),
      },
      output: { entryFileNames: '[name].js', format: 'es' },
    },
  },
});
await writeFile(path.join(stage, 'package.json'), JSON.stringify({ type: 'module' }));

// 3. manifest pointing inside the package, migrations, screens, the native hasher as real files (no links)
const manifest = JSON.parse(await readFile(path.join(repo, 'hina.module.json'), 'utf8'));
manifest.server.entry = 'server/index.js';
manifest.import = { entry: 'server/import.js' };
await writeFile(path.join(stage, 'hina.module.json'), JSON.stringify(manifest, null, 2));
await cp(
  path.join(repo, manifest.database.migrations),
  path.join(stage, manifest.database.migrations),
  { recursive: true },
);
await cp(path.join(repo, 'web', 'dist'), path.join(stage, 'web', 'dist'), { recursive: true });

const api = createRequire(path.join(repo, 'apps', 'api', 'package.json'));
const hasher = path.dirname(api.resolve('@node-rs/argon2/package.json'));
const binding = path.dirname(
  createRequire(path.join(hasher, 'package.json')).resolve(
    '@node-rs/argon2-win32-x64-msvc/package.json',
  ),
);
for (const [from, name] of [
  [hasher, 'argon2'],
  [binding, 'argon2-win32-x64-msvc'],
]) {
  await cp(from, path.join(stage, 'node_modules', '@node-rs', name), {
    recursive: true,
    dereference: true,
  });
}
console.log(`staged ${manifest.id} ${manifest.version} in ${stage}`);

// 4. zip it with Hina's own packer
if (flag('--pack')) {
  const runtime = path.join(hinaRepo, 'apps', 'runtime');
  const packages = path.join(out, 'packages');
  await mkdir(packages, { recursive: true });
  run(
    process.execPath,
    ['--import', 'tsx', 'src/main.ts', 'module', 'pack', stage, packages],
    runtime,
  );
}
