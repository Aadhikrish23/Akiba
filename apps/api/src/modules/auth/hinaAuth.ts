/**
 * "Sign in with Hina" for a product that runs on its own (contract section 7). Copy this file into a product's repo
 * (it depends only on `jose`) or import it from the monorepo. Three jobs:
 *   1. send the person to Hina (authorization code + PKCE),
 *   2. swap the returned code for tokens,
 *   3. check Hina's access tokens on every request, offline, with Hina's public keys.
 * An `AuthProvider` for a standalone product is then `verifier.verify(bearerToken)`.
 */
import { createHash, randomBytes } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify } from 'jose';

export interface HinaAuthInfo {
  readonly userId: string;
  readonly workspaceId: string;
  readonly roles: readonly string[];
}

export interface HinaTokens {
  readonly accessToken: string;
  readonly refreshToken: string;
  /** Seconds until the access token expires. */
  readonly expiresIn: number;
}

const trim = (url: string) => url.replace(/\/+$/, '');

/** A fresh PKCE pair. Keep `verifier` server-side (or in the session) until the callback. */
export function createPkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(48).toString('base64url');
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') };
}

export function randomState(): string {
  return randomBytes(16).toString('base64url');
}

/** Where to send the browser. Check `state` again when it comes back. */
export function authorizeUrl(o: {
  hinaUrl: string;
  clientId: string;
  redirectUri: string;
  challenge: string;
  state: string;
}): string {
  const q = new URLSearchParams({
    response_type: 'code',
    client_id: o.clientId,
    redirect_uri: o.redirectUri,
    code_challenge: o.challenge,
    code_challenge_method: 'S256',
    state: o.state,
  });
  return `${trim(o.hinaUrl)}/hina/oauth/authorize?${q.toString()}`;
}

async function tokenRequest(hinaUrl: string, form: Record<string, string>): Promise<HinaTokens> {
  const res = await fetch(`${trim(hinaUrl)}/hina/oauth/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  });
  const body = (await res.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    error?: string;
    error_description?: string;
  };
  if (!res.ok || !body.access_token || !body.refresh_token)
    throw new Error(
      `Hina sign-in failed: ${body.error ?? res.status}${body.error_description ? ` (${body.error_description})` : ''}`,
    );
  return {
    accessToken: body.access_token,
    refreshToken: body.refresh_token,
    expiresIn: body.expires_in ?? 600,
  };
}

export function exchangeCode(o: {
  hinaUrl: string;
  clientId: string;
  redirectUri: string;
  code: string;
  verifier: string;
}): Promise<HinaTokens> {
  return tokenRequest(o.hinaUrl, {
    grant_type: 'authorization_code',
    client_id: o.clientId,
    redirect_uri: o.redirectUri,
    code: o.code,
    code_verifier: o.verifier,
  });
}

/** Refresh tokens rotate: store the new one and drop the old one. Reusing an old one signs the person out everywhere. */
export function refreshTokens(o: {
  hinaUrl: string;
  clientId: string;
  refreshToken: string;
}): Promise<HinaTokens> {
  return tokenRequest(o.hinaUrl, {
    grant_type: 'refresh_token',
    client_id: o.clientId,
    refresh_token: o.refreshToken,
  });
}

export async function revokeTokens(o: { hinaUrl: string; refreshToken: string }): Promise<void> {
  await fetch(`${trim(o.hinaUrl)}/hina/oauth/revoke`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ token: o.refreshToken }).toString(),
  });
}

/** Checks Hina access tokens without calling Hina on each request (public keys are fetched once and cached). */
export function createHinaVerifier(o: { hinaUrl: string; clockTolerance?: number }): {
  verify(token: string): Promise<HinaAuthInfo | null>;
} {
  const jwks = createRemoteJWKSet(new URL(`${trim(o.hinaUrl)}/hina/.well-known/jwks.json`));
  return {
    async verify(token) {
      try {
        const { payload } = await jwtVerify(token, jwks, {
          issuer: 'hina',
          audience: 'hina',
          algorithms: ['EdDSA'],
          clockTolerance: o.clockTolerance ?? 5,
        });
        if (typeof payload.sub !== 'string' || typeof payload.wid !== 'string') return null;
        const roles = Array.isArray(payload.roles)
          ? payload.roles.filter((r): r is string => typeof r === 'string')
          : [];
        return { userId: payload.sub, workspaceId: payload.wid, roles };
      } catch {
        return null;
      }
    },
  };
}
