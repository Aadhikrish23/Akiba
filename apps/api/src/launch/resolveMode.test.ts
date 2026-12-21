import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { resolveMode } from './resolveMode.js';

describe('resolveMode', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('still finds a Hina that needs 40 seconds for its first start', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'akiba-hina-wake-'));
    let clock = 0;
    vi.spyOn(Date, 'now').mockImplementation(() => clock);
    // A Hina that answers only once 40 seconds have passed: each early status call costs 10 of them.
    const server = createServer((req, res) => {
      if (req.url === '/hina/supervisor/status' && clock < 40_000) {
        clock += 10_000;
        res.writeHead(503).end();
        return;
      }
      res.writeHead(200).end();
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      await writeFile(
        path.join(dir, 'runtime.json'),
        JSON.stringify({
          hostPort: (server.address() as AddressInfo).port,
          state: 'asleep',
          launcher: { command: process.execPath, args: ['-e', ''], cwd: dir },
        }),
      );

      const mode = await resolveMode({
        moduleId: 'akiba',
        dataDir: dir,
        signedIn: () => Promise.resolve(true),
      });

      expect(mode).toMatchObject({ mode: 'hina' });
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });
});
