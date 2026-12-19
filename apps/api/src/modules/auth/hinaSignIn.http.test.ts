import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey } from 'jose';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  buildAuthTestApp,
  refreshCookieValue,
  setCookieLines,
  type AuthTestApp,
} from '../../testing/auth.js';
import { createTestDatabase, type TestDatabase } from '../../testing/database.js';

const WEB = 'https://app.akiba.test';
const REDIRECT = 'https://api.akiba.test/v1/auth/hina/callback';

/** Just enough of Hina: public keys, a token endpoint that hands out the next prepared sign-in, and revoke. */
class FakeHina {
  readonly #server: Server;
  readonly #privateKey: CryptoKey;
  readonly #publicJwk: Record<string, unknown>;
  readonly revoked: string[] = [];
  readonly exchanges: URLSearchParams[] = [];
  next: { userId: string; workspaceId: string } | 'reject' = { userId: 'h-1', workspaceId: 'w-1' };
  url = '';

  private constructor(server: Server, privateKey: CryptoKey, publicJwk: Record<string, unknown>) {
    this.#server = server;
    this.#privateKey = privateKey;
    this.#publicJwk = publicJwk;
  }

  static async start(): Promise<FakeHina> {
    const { privateKey, publicKey } = await generateKeyPair('EdDSA', { extractable: true });
    const publicJwk = { ...(await exportJWK(publicKey)), kid: 'k1', alg: 'EdDSA', use: 'sig' };
    const holder: { hina?: FakeHina } = {};
    const server = createServer((req, res) => {
      const hina = holder.hina;
      if (hina === undefined) return;
      const chunks: Buffer[] = [];
      req.on('data', (chunk: Buffer) => chunks.push(chunk));
      req.on('end', () => {
        const form = new URLSearchParams(Buffer.concat(chunks).toString());
        void hina.#answer(req.url ?? '', form).then(({ status, body }) => {
          res.writeHead(status, { 'content-type': 'application/json' });
          res.end(JSON.stringify(body));
        });
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const hina = new FakeHina(server, privateKey, publicJwk);
    hina.url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    holder.hina = hina;
    return hina;
  }

  async #answer(path: string, form: URLSearchParams): Promise<{ status: number; body: unknown }> {
    if (path === '/hina/.well-known/jwks.json')
      return { status: 200, body: { keys: [this.#publicJwk] } };
    if (path === '/hina/oauth/revoke') {
      this.revoked.push(form.get('token') ?? '');
      return { status: 200, body: {} };
    }
    if (path !== '/hina/oauth/token') return { status: 404, body: {} };
    this.exchanges.push(form);
    if (this.next === 'reject') return { status: 400, body: { error: 'invalid_grant' } };
    const accessToken = await new SignJWT({ wid: this.next.workspaceId, roles: [] })
      .setProtectedHeader({ alg: 'EdDSA', kid: 'k1' })
      .setSubject(this.next.userId)
      .setIssuer('hina')
      .setAudience('hina')
      .setIssuedAt()
      .setExpirationTime('10m')
      .sign(this.#privateKey);
    return {
      status: 200,
      body: { access_token: accessToken, refresh_token: 'hina-refresh-1', expires_in: 600 },
    };
  }

  stop(): Promise<void> {
    return new Promise((resolve) =>
      this.#server.close(() => {
        resolve();
      }),
    );
  }
}

/** The PKCE cookie the start route set, as a Cookie header value, and the state it put in the URL. */
function started(response: request.Response): { cookie: string; state: string; location: URL } {
  const line = setCookieLines(response).find((l) => l.startsWith('akiba_hina_pkce='));
  if (line === undefined) throw new Error('no PKCE cookie was set');
  return {
    cookie: line.split(';')[0] ?? '',
    state: new URL(response.headers['location'] as string).searchParams.get('state') ?? '',
    location: new URL(response.headers['location'] as string),
  };
}

describe('Sign in with Hina (standalone)', () => {
  let testDb: TestDatabase;
  let hina: FakeHina;
  let t: AuthTestApp;

  beforeAll(async () => {
    testDb = await createTestDatabase();
    hina = await FakeHina.start();
  });
  afterAll(async () => {
    await hina.stop();
    await testDb.drop();
  });
  beforeEach(async () => {
    await testDb.reset();
    hina.next = { userId: 'h-1', workspaceId: 'w-1' };
    hina.revoked.length = 0;
    hina.exchanges.length = 0;
    t = await buildAuthTestApp({
      db: testDb.db.client,
      env: {
        HINA_URL: hina.url,
        HINA_CLIENT_ID: 'akiba-web',
        HINA_REDIRECT_URI: REDIRECT,
        WEB_BASE_URL: WEB,
      },
    });
  });

  const start = () => request(t.app).get('/v1/auth/hina/start');
  const callback = (code: string, state: string, cookie: string) =>
    request(t.app).get('/v1/auth/hina/callback').query({ code, state }).set('Cookie', cookie);

  it('says whether it is set up', async () => {
    expect((await request(t.app).get('/v1/auth/hina/status')).body).toEqual({ enabled: true });
    const bare = await buildAuthTestApp({ db: testDb.db.client });
    expect((await request(bare.app).get('/v1/auth/hina/status')).body).toEqual({ enabled: false });
    expect((await request(bare.app).get('/v1/auth/hina/start')).status).toBe(404);
  });

  it('sends the browser to Hina with a PKCE challenge and a state it remembers', async () => {
    const response = await start();
    expect(response.status).toBe(302);
    const { location, cookie, state } = started(response);
    expect(location.origin + location.pathname).toBe(`${hina.url}/hina/oauth/authorize`);
    expect(location.searchParams.get('client_id')).toBe('akiba-web');
    expect(location.searchParams.get('redirect_uri')).toBe(REDIRECT);
    expect(location.searchParams.get('code_challenge_method')).toBe('S256');
    expect(location.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(cookie.startsWith(`akiba_hina_pkce=${state}.`)).toBe(true);
    expect(setCookieLines(response).join(';')).toMatch(/HttpOnly/i);
  });

  it('signs in: creates the account on first use, starts an Akiba session, revokes Hina’s refresh token', async () => {
    const first = started(await start());
    const done = await callback('code-1', first.state, first.cookie);
    expect(done.status).toBe(302);
    expect(done.headers['location']).toBe(`${WEB}/`);
    const session = refreshCookieValue(done);
    expect(session).toBeDefined();
    expect(hina.exchanges[0]?.get('code')).toBe('code-1');
    expect(hina.exchanges[0]?.get('code_verifier')).toBe(
      first.cookie.slice(first.cookie.indexOf('.') + 1),
    );
    expect(hina.revoked).toEqual(['hina-refresh-1']);
    // The ordinary refresh route accepts the new session.
    const refreshed = await request(t.app)
      .post('/v1/auth/refresh')
      .set('Cookie', `akiba_refresh=${session ?? ''}`)
      .set('Origin', WEB)
      .set('X-Client', 'web/1.0.0');
    expect(refreshed.status).toBe(200);
    const rows = await testDb.sql.query<{
      email: string;
      verified: boolean;
      password_hash: string | null;
    }>('SELECT email, email_verified_at IS NOT NULL AS verified, password_hash FROM "user"');
    expect(rows.rows).toEqual([
      { email: 'hina-h-1@hina.invalid', verified: true, password_hash: null },
    ]);
  });

  it('links the same Hina user to the same account the next time', async () => {
    for (const code of ['c1', 'c2']) {
      const s = started(await start());
      expect((await callback(code, s.state, s.cookie)).headers['location']).toBe(`${WEB}/`);
    }
    const users = await testDb.sql.query('SELECT 1 FROM "user"');
    const links = await testDb.sql.query("SELECT 1 FROM oauth_account WHERE provider = 'hina'");
    expect([users.rowCount, links.rowCount]).toEqual([1, 1]);
  });

  it('refuses a callback whose state is not the one it handed out', async () => {
    const s = started(await start());
    const done = await callback('code-1', 'someone-elses-state', s.cookie);
    expect(done.headers['location']).toBe(`${WEB}/login?hina=failed`);
    expect(refreshCookieValue(done)).toBeUndefined();
    expect(hina.exchanges).toHaveLength(0);
  });

  it('refuses a callback without the cookie from the start', async () => {
    const done = await request(t.app)
      .get('/v1/auth/hina/callback')
      .query({ code: 'c', state: 's' });
    expect(done.headers['location']).toBe(`${WEB}/login?hina=failed`);
  });

  it('reports a cancelled approval and a rejected code without a session', async () => {
    const s = started(await start());
    const cancelled = await request(t.app)
      .get('/v1/auth/hina/callback')
      .query({ error: 'access_denied', state: s.state })
      .set('Cookie', s.cookie);
    expect(cancelled.headers['location']).toBe(`${WEB}/login?hina=cancelled`);
    hina.next = 'reject';
    const again = started(await start());
    const rejected = await callback('bad', again.state, again.cookie);
    expect(rejected.headers['location']).toBe(`${WEB}/login?hina=failed`);
    expect(refreshCookieValue(rejected)).toBeUndefined();
  });

  it('does not sign in an account that is being deleted', async () => {
    const s = started(await start());
    await callback('c1', s.state, s.cookie);
    await testDb.sql.query(
      'UPDATE "user" SET deleted_at = now(), purge_after = now() + interval \'14 days\'',
    );
    const again = started(await start());
    const done = await callback('c2', again.state, again.cookie);
    expect(done.headers['location']).toBe(`${WEB}/login?hina=failed`);
  });
});
