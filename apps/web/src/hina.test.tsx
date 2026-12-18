import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createApiClient, nav, routes, toPath } from './hina';
import { USER, json, problem } from './test/render';

/**
 * Akiba inside Hina's shell: mounted under `/app/akiba` on the shell's own router, talking to `/m/akiba` through
 * the shell's fetch, with Hina's sign-in instead of Akiba's.
 */
const BASE = '/app/akiba';
const Akiba = routes[0]?.Component;

function Where() {
  const location = useLocation();
  return <output data-testid="where">{`${location.pathname}${location.search}`}</output>;
}

function mount(route: string) {
  if (Akiba === undefined) throw new Error('the plugin exports no route');
  const paths: string[] = [];
  const sent: { path: string; method: string; body: unknown }[] = [];
  const api = createApiClient('/m/akiba', (path, init) => {
    paths.push(path);
    const method = init?.method ?? 'GET';
    sent.push({
      path,
      method,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    });
    if (path.endsWith('/m/akiba/me') && method === 'PATCH') {
      return Promise.resolve(json(200, { ...USER, ...(sent.at(-1)?.body as object) }));
    }
    if (path.endsWith('/m/akiba/me')) return Promise.resolve(json(200, USER));
    return Promise.resolve(problem(404, 'NOT_FOUND'));
  });
  const view = render(
    <MemoryRouter initialEntries={[route]}>
      <Where />
      <Routes>
        <Route path={`${BASE}/*`} element={<Akiba api={api} basePath={BASE} />} />
      </Routes>
    </MemoryRouter>,
  );
  return { ...view, paths, sent, user: userEvent.setup() };
}

describe('Akiba inside Hina', () => {
  it('exports the three things the shell loads', () => {
    expect(nav.map((item) => item.path)).toEqual(['/', '/shelf', '/on-air']);
    expect(routes.map((route) => route.path)).toEqual(['/*']);
  });

  it('turns the client’s whole addresses back into the paths the shell’s fetch takes', () => {
    expect(toPath('https://hina.test/m/akiba/library?x=1', 'https://hina.test')).toBe(
      '/m/akiba/library?x=1',
    );
    expect(toPath('/m/akiba/me', 'https://hina.test')).toBe('/m/akiba/me');
  });

  it('knows who is signed in from Hina, with no session restore of its own', async () => {
    const app = mount(BASE);
    expect(await screen.findByRole('link', { name: 'Shelf' })).toBeTruthy();
    await waitFor(() => {
      expect(app.paths).toContain('/m/akiba/me');
    });
    expect(app.paths.some((path) => path.includes('/auth/'))).toBe(false);
  });

  it('builds every link under the mount and shows addresses without it to the pages', async () => {
    const app = mount(BASE);
    const shelf = await screen.findByRole('link', { name: 'Shelf' });
    expect(shelf.getAttribute('href')).toBe(`${BASE}/shelf`);
    await app.user.click(shelf);
    await waitFor(() => {
      expect(screen.getByTestId('where').textContent).toBe(`${BASE}/shelf`);
    });
    // The Shelf page is the one open: the nav item is current.
    expect((await screen.findByRole('link', { name: 'Shelf' })).getAttribute('aria-current')).toBe(
      'page',
    );
  });

  it('leaves signing out, and deleting the account, to Hina', async () => {
    const app = mount(`${BASE}/settings`);
    await app.user.click(await screen.findByRole('button', { name: /Account: / }));
    expect(screen.queryByRole('button', { name: 'Log out' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Delete account' })).toBeNull();
  });

  it('does not serve Akiba’s own sign-in pages', async () => {
    mount(`${BASE}/login`);
    expect(await screen.findByRole('heading', { name: 'Page not found' })).toBeTruthy();
    const home = screen.getByRole('link', { name: 'Go to Akiba' });
    expect(home.getAttribute('href')).toBe(BASE);
  });

  it('keeps every screen inside one root element the plugin styles are scoped to', async () => {
    const app = mount(BASE);
    await screen.findByRole('link', { name: 'Shelf' });
    const root = app.container.querySelector('#akiba-root');
    expect(root).not.toBeNull();
    expect(root?.querySelector('nav')).not.toBeNull();
  });

  it('asks once for the time zone and title language, filled in from the browser', async () => {
    window.localStorage.removeItem('akiba.profile.asked');
    const app = mount(BASE);
    expect(await screen.findByText('Two quick choices for Akiba')).toBeTruthy();
    const zone = screen.getByLabelText<HTMLSelectElement>('Time zone');
    const browser = Intl.DateTimeFormat().resolvedOptions().timeZone;
    expect(zone.value).toBe(browser);
    await app.user.selectOptions(screen.getByLabelText('Show titles in'), 'english');
    await app.user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(app.sent.find((call) => call.method === 'PATCH')?.body).toEqual({
        timeZone: browser,
        titleLanguage: 'english',
      });
    });
    await waitFor(() => {
      expect(screen.queryByText('Two quick choices for Akiba')).toBeNull();
    });
    expect(window.localStorage.getItem('akiba.profile.asked')).toBe('yes');
  });

  it('does not ask again once the person has answered, and Not now is an answer', async () => {
    window.localStorage.removeItem('akiba.profile.asked');
    const first = mount(BASE);
    await first.user.click(await screen.findByRole('button', { name: 'Not now' }));
    expect(screen.queryByText('Two quick choices for Akiba')).toBeNull();
    expect(first.sent.some((call) => call.method === 'PATCH')).toBe(false);
    first.unmount();
    mount(BASE);
    await screen.findByRole('link', { name: 'Shelf' });
    expect(screen.queryByText('Two quick choices for Akiba')).toBeNull();
  });
});
