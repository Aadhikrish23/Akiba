import { screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderApp } from './test/render';

const answer = (enabled: boolean) =>
  vi.fn(
    (input: RequestInfo | URL) =>
      new Promise<Response>((resolve) => {
        void input;
        resolve(
          new Response(JSON.stringify({ enabled }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }),
        );
      }),
  );

describe('Sign in with Hina on the login page', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows the button, pointing at the API, when this Akiba is set up for it', async () => {
    const status = answer(true);
    vi.stubGlobal('fetch', status);
    renderApp();
    const link = await screen.findByRole('link', { name: 'Sign in with Hina' });
    expect(link.getAttribute('href')).toMatch(/\/v1\/auth\/hina\/start$/);
    expect(String(status.mock.calls[0]?.[0] as string)).toMatch(/\/v1\/auth\/hina\/status$/);
  });

  it('shows nothing when it is not set up, or the answer cannot be read', async () => {
    vi.stubGlobal('fetch', answer(false));
    const first = renderApp();
    await screen.findByRole('button', { name: 'Log in' });
    await waitFor(() => {
      expect(screen.queryByRole('link', { name: 'Sign in with Hina' })).toBeNull();
    });
    first.container.remove();
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('offline'))),
    );
    renderApp();
    await screen.findByRole('button', { name: 'Log in' });
    expect(screen.queryByRole('link', { name: 'Sign in with Hina' })).toBeNull();
  });

  it('says so when Hina sent the person back without signing in', async () => {
    vi.stubGlobal('fetch', answer(false));
    renderApp({ route: '/login?hina=failed' });
    expect(await screen.findByText(/Sign in with Hina did not work/)).toBeTruthy();
  });

  it('says so when the person cancelled at Hina', async () => {
    vi.stubGlobal('fetch', answer(false));
    renderApp({ route: '/login?hina=cancelled' });
    expect(await screen.findByText(/Sign in with Hina was cancelled/)).toBeTruthy();
  });
});
