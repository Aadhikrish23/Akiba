import { screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderApp, violations } from './test/render';

/** The pictures beside the signed-out forms: a poster wall, or an opening sequence on sign up. */

const art = (id: string) => document.querySelector(`[data-art="${id}"]`);

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('auth artwork', () => {
  it('shows the poster wall beside log in, hidden from screen readers', async () => {
    renderApp({ route: '/login' });
    await screen.findByRole('heading', { level: 1, name: 'Welcome back' });
    expect(art('wall')?.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(art('opening')).toBeNull();
    expect(screen.queryAllByRole('img')).toHaveLength(0);
    expect(await violations(document.body)).toEqual([]);
  });

  it('shows the opening sequence beside sign up', async () => {
    renderApp({ route: '/register' });
    await screen.findByRole('heading', { level: 1, name: 'Episode one' });
    expect(art('opening')).not.toBeNull();
    expect(art('wall')).toBeNull();
    expect(await violations(document.body)).toEqual([]);
  });

  it('can be paused and played again, and remembers the choice', async () => {
    const app = renderApp({ route: '/login' });
    await app.user.click(await screen.findByRole('button', { name: 'Pause animation' }));
    expect(document.querySelector('.auth-art')?.classList.contains('is-paused')).toBe(true);
    expect(window.localStorage.getItem('akiba.authMotion')).toBe('off');
    await app.user.click(screen.getByRole('button', { name: 'Play animation' }));
    await waitFor(() => {
      expect(document.querySelector('.auth-art')?.classList.contains('is-paused')).toBe(false);
    });
  });

  it('offers no pause button when the system asks for reduced motion', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('prefers-reduced-motion'),
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    }));
    renderApp({ route: '/login' });
    await screen.findByRole('heading', { level: 1, name: 'Welcome back' });
    expect(screen.queryByRole('button', { name: /animation/ })).toBeNull();
  });
});
